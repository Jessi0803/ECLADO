const crypto = require('crypto');
const { resolveSiteUrl, resolveSupabaseUrl } = require('./_supabase-env.js');

const { resolveLineChannelId, resolveLineAppUrl } = require('./_line-env.js');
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
  const expectedState = getCookie(req, LINE_STATE_COOKIE);
  res.setHeader(
    'Set-Cookie',
    `${LINE_STATE_COOKIE}=; Path=/api/line-callback; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
  );

  if (!safeEqual(state, expectedState)) {
    console.warn('[LINE callback] invalid OAuth state');
    return res.redirect(`${appUrl}/login?error=invalid_state`);
  }

  if (lineError || !code) {
    return res.redirect(`${appUrl}/login?error=line_denied`);
  }

  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  const loginSecret = process.env.LINE_LOGIN_CHANNEL_SECRET;

  if (!serviceKey || !loginSecret) {
    console.error('[LINE callback] missing env vars');
    return res.redirect(`${appUrl}/login?error=config`);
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
    if (!access_token) return res.redirect(`${appUrl}/login?error=token_failed`);

    // 2. Get LINE profile (userId + displayName)
    const profileRes = await fetch('https://api.line.me/v2/profile', {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    const lineProfile = await expectOk(profileRes, 'line_profile');

    const { userId: lineUserId, displayName } = lineProfile;
    if (!lineUserId) return res.redirect(`${appUrl}/login?error=profile_failed`);
    const lineEmail = await getLineEmail(id_token, lineUserId);

    // 3. Find existing profile by line_user_id
    const existing = await expectOk(await sb(
      `/rest/v1/profiles?line_user_id=eq.${lineUserId}&select=id,email,name`
    ), 'profiles_lookup');

    let email, userId;

    if (existing.length > 0) {
      ({ id: userId, email } = existing[0]);
      // Members can edit their name on the account page, so only fill it when empty.
      if (!String(existing[0].name || '').trim()) {
        await expectOk(await sb(`/rest/v1/profiles?id=eq.${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: displayName }),
        }), 'profiles_update');
      }
    } else {
      const existingByEmail = lineEmail ? await expectOk(await sb(
        `/rest/v1/profiles?email=eq.${encodeURIComponent(lineEmail)}&select=id,email,name,line_user_id`
      ), 'profiles_email_lookup') : [];

      if (existingByEmail.length > 0) {
        if (existingByEmail[0].line_user_id && existingByEmail[0].line_user_id !== lineUserId) {
          return res.redirect(`${appUrl}/login?error=line_account_conflict`);
        }
        ({ id: userId, email } = existingByEmail[0]);
        email = email || lineEmail;
        await expectOk(await sb(`/rest/v1/profiles?id=eq.${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            line_user_id: lineUserId,
            ...(String(existingByEmail[0].name || '').trim() ? {} : { name: displayName }),
          }),
        }), 'profiles_link_line');
      } else {
        // 4. New user — create Supabase auth user
        email = lineEmail || `line.${lineUserId}@ecladotaiwan.com`;
        const created = await expectOk(await sb('/auth/v1/admin/users', {
          method: 'POST',
          body: JSON.stringify({ email, email_confirm: true, user_metadata: { full_name: displayName } }),
        }), 'auth_create_user');

        userId = created.id;
        if (!userId) return res.redirect(`${appUrl}/login?error=create_failed`);

        // 5. Create profile row
        await expectOk(await sb('/rest/v1/profiles', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify({ id: userId, email, name: displayName, line_user_id: lineUserId, role: 'consumer' }),
        }), 'profiles_insert');
      }
    }

    // 6. Generate magic link → auto-login
    const linkData = await expectOk(await sb('/auth/v1/admin/generate_link', {
      method: 'POST',
      body: JSON.stringify({
        type: 'magiclink',
        email,
        options: { redirectTo: lineAuthRedirectUri },
      }),
    }), 'auth_generate_link');

    const actionLink = linkData.action_link || linkData.properties?.action_link;
    if (!actionLink) return res.redirect(`${appUrl}/login?error=link_failed`);

    return res.redirect(actionLink);
  } catch (err) {
    console.error('[LINE callback error]', err);
    return res.redirect(`${appUrl}/login?error=server_error`);
  }
};
