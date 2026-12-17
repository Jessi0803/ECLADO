const crypto = require('crypto');
const { resolveSiteUrl, resolveSupabaseUrl } = require('./_supabase-env.js');

const { resolveLineChannelId, resolveLineAppUrl } = require('./_line-env.js');
const { bindingRedirect, clearBindingCookie, issueBindingCookie, readBindingCookie } = require('./_line-binding.js');
const LINE_STATE_COOKIE = 'eclado_line_oauth_state';

function getCookie(req, name) {
  const header = String(req.headers?.cookie || '');
  const prefix = `${name}=`;
  const pair = header.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
  return pair ? decodeURIComponent(pair.slice(prefix.length)) : '';
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  if (String(process.env.LINE_LOGIN_ENABLED || 'true').toLowerCase() !== 'true') {
    return res.status(404).send('Not Found');
  }
  let channelId, appUrl;
  try { channelId = resolveLineChannelId(); appUrl = resolveLineAppUrl(req); } catch { return res.status(503).send('LINE 測試登入尚未設定完成'); }
  const siteUrl = resolveSiteUrl(req);
  const supabaseUrl = resolveSupabaseUrl();
  const lineRedirectUri = `${siteUrl}/api/line-callback`;
  const lineAuthRedirectUri = `${appUrl}/line-callback`;
  const { code, state, error: lineError } = req.query || {};
  const loginSecret = process.env.LINE_LOGIN_CHANNEL_SECRET;
  const isBinding = typeof state === 'string' && state.startsWith('bind.');
  const binding = isBinding ? readBindingCookie(req, 'request', loginSecret) : null;

  if (isBinding) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!safeEqual(state, binding?.state)) return res.redirect(bindingRedirect(appUrl, null, 'expired'));
    res.setHeader('Set-Cookie', clearBindingCookie('request'));
  } else {
    const expectedState = getCookie(req, LINE_STATE_COOKIE);
    res.setHeader(
      'Set-Cookie',
      `${LINE_STATE_COOKIE}=; Path=/api/line-callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    );

    if (!safeEqual(state, expectedState)) {
      console.warn('[LINE callback] invalid OAuth state');
      return res.redirect(`${appUrl}/login?error=invalid_state`);
    }
  }

  if (lineError || !code) {
    return res.redirect(binding ? bindingRedirect(appUrl, binding, 'cancelled') : `${appUrl}/login?error=line_denied`);
  }

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  if (!serviceKey || !loginSecret) {
    console.error('[LINE callback] missing env vars');
    return res.redirect(binding ? bindingRedirect(appUrl, binding, 'unavailable') : `${appUrl}/login?error=config`);
  }

  const sb = (path, opts = {}) =>
    fetch(`${supabaseUrl}${path}`, {
      ...opts,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
    });

  async function readJson(response) {
    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (err) {
      return { raw: text };
    }
  }

  async function expectOk(response, step) {
    const data = await readJson(response);
    if (!response.ok) {
      console.error(`[LINE callback] ${step} failed`, response.status, data);
      throw new Error(step);
    }
    return data;
  }

  async function getLineEmail(idToken, lineUserId) {
    if (!idToken) return '';
    try {
      const verifyRes = await fetch('https://api.line.me/oauth2/v2.1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          id_token: idToken,
          client_id: channelId,
        }),
      });
      const data = await readJson(verifyRes);
      if (!verifyRes.ok) {
        console.warn('[LINE callback] id_token verify failed', verifyRes.status, data);
        return '';
      }
      if (data?.sub !== lineUserId) return '';
      return (data?.email || '').trim().toLowerCase();
    } catch (err) {
      console.warn('[LINE callback] id_token verify error', err);
      return '';
    }
  }

  try {
    // 1. Exchange code → LINE access token
    const tokenRes = await fetch('https://api.line.me/oauth2/v2.1/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: lineRedirectUri,
        client_id: channelId,
        client_secret: loginSecret,
      }),
    });
    const tokenData = await expectOk(tokenRes, 'line_token');
    const { access_token, id_token } = tokenData || {};
    if (!access_token) return res.redirect(binding ? bindingRedirect(appUrl, binding, 'unavailable') : `${appUrl}/login?error=token_failed`);

    // 2. Get LINE profile (userId + displayName)
    const profileRes = await fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    const lineProfile = await expectOk(profileRes, 'line_profile');

    const { userId: lineUserId, displayName } = lineProfile;
    if (!lineUserId) return res.redirect(binding ? bindingRedirect(appUrl, binding, 'unavailable') : `${appUrl}/login?error=profile_failed`);
    if (binding) {
      res.setHeader('Set-Cookie', [
        clearBindingCookie('request'),
        issueBindingCookie('result', { userId: binding.userId, lineUserId }, loginSecret),
      ]);
      return res.redirect(bindingRedirect(appUrl, binding, 'pending'));
    }
    const lineEmail = await getLineEmail(id_token, lineUserId);

    // 3. Find existing profile by line_user_id
    const lineId = encodeURIComponent(lineUserId);
    const existing = await expectOk(await sb(
      `/rest/v1/profiles?line_user_id=eq.${lineId}&select=id,name,line_user_id`
    ), 'profiles_lookup');

    let profile = existing[0];
    if (!profile && lineEmail) {
      [profile] = await expectOk(await sb(
        `/rest/v1/profiles?email=eq.${encodeURIComponent(lineEmail)}&select=id,name,line_user_id`
      ), 'profiles_email_lookup');
    }

    let email, userId;
    const needsLink = profile != null && profile.line_user_id == null;
    if (profile) {
      if (!needsLink && profile.line_user_id !== lineUserId) {
        return res.redirect(`${appUrl}/login?error=line_account_conflict`);
      }
      userId = profile.id;
      const authData = await expectOk(await sb(`/auth/v1/admin/users/${encodeURIComponent(userId)}`), 'auth_user_lookup');
      const authUser = authData?.user ?? authData;
      email = String(authUser?.email || '').trim();
      if (!userId || authUser?.id !== userId || !email
          || (needsLink && (!authUser.email_confirmed_at || email.toLowerCase() !== lineEmail))) {
        return res.redirect(`${appUrl}/login?error=line_account_conflict`);
      }
    } else {
      email = lineEmail || `line.${lineUserId}@ecladotaiwan.com`;
      const created = await expectOk(await sb('/auth/v1/admin/users', {
        method: 'POST',
        body: JSON.stringify({ email, email_confirm: true, user_metadata: { full_name: displayName } }),
      }), 'auth_create_user');
      userId = created.id;
      if (!userId) return res.redirect(`${appUrl}/login?error=create_failed`);

      await expectOk(await sb('/rest/v1/profiles', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify({ id: userId, email, name: displayName, line_user_id: lineUserId, role: 'consumer' }),
      }), 'profiles_insert');
    }

    // Auth generates links by email. Check the resulting account before redirecting.
    const linkData = await expectOk(await sb('/auth/v1/admin/generate_link', {
      method: 'POST',
      body: JSON.stringify({
        type: 'magiclink',
        email,
        options: { redirectTo: lineAuthRedirectUri },
      }),
    }), 'auth_generate_link');

    const actionLink = linkData?.action_link || linkData?.properties?.action_link;
    const linkUserId = linkData?.user?.id ?? linkData?.id;
    if (!actionLink || linkUserId !== userId) return res.redirect(`${appUrl}/login?error=link_failed`);

    const profilePath = `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`;
    if (needsLink) {
      const linked = await expectOk(await sb(`${profilePath}&line_user_id=is.null&select=id`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify({ line_user_id: lineUserId }),
      }), 'profiles_link_line');
      if (linked?.[0]?.id !== userId) return res.redirect(`${appUrl}/login?error=line_account_conflict`);
    }
    if (profile && !String(profile.name || '').trim()) {
      const previousName = profile.name == null ? 'is.null' : `eq.${encodeURIComponent(profile.name)}`;
      await expectOk(await sb(`${profilePath}&line_user_id=eq.${lineId}&name=${previousName}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: displayName }),
      }), 'profiles_update');
    }

    return res.redirect(actionLink);
  } catch (err) {
    console.error('[LINE callback error]', err);
    return res.redirect(binding ? bindingRedirect(appUrl, binding, 'unavailable') : `${appUrl}/login?error=server_error`);
  }
};
