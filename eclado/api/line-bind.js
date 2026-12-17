const crypto = require('node:crypto');
const { resolveSiteUrl, resolveSupabaseAnonKey, resolveSupabaseUrl } = require('./_supabase-env.js');
const { resolveLineChannelId } = require('./_line-env.js');
const { bindingReturnPath, clearBindingCookie, issueBindingCookie, readBindingCookie } = require('./_line-binding.js');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method' });
  }
  if (String(process.env.LINE_LOGIN_ENABLED || 'true').toLowerCase() !== 'true') {
    return res.status(404).json({ error: 'unavailable' });
  }
  const { action, returnPath: requestedPath } = req.body || {};
  if (action !== 'start' && action !== 'finish') return res.status(400).json({ error: 'invalid' });
  const authorization = req.headers?.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'session' });
  }

  const secret = process.env.LINE_LOGIN_CHANNEL_SECRET;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!secret || !serviceKey) return res.status(503).json({ error: 'unavailable' });

  try {
    const supabaseUrl = resolveSupabaseUrl();
    const identity = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: resolveSupabaseAnonKey(), Authorization: authorization },
    });
    if (identity.status === 401 || identity.status === 403) return res.status(401).json({ error: 'session' });
    if (!identity.ok) return res.status(503).json({ error: 'unavailable' });
    const { id: userId } = await identity.json();
    if (!userId) return res.status(401).json({ error: 'session' });

    if (action === 'start') {
      const returnPath = bindingReturnPath(requestedPath);
      if (!returnPath) return res.status(400).json({ error: 'invalid' });
      const state = `bind.${crypto.randomBytes(32).toString('base64url')}`;
      const authorizeUrl = new URL('https://access.line.me/oauth2/v2.1/authorize');
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: resolveLineChannelId(),
        redirect_uri: `${resolveSiteUrl(req)}/api/line-callback`,
        state,
        scope: 'profile',
        bot_prompt: 'aggressive',
      });
      if (/\bCriOS\//.test(req.headers['user-agent'] || '')) {
        params.set('disable_auto_login', 'true');
      }
      authorizeUrl.search = params.toString();
      res.setHeader('Set-Cookie', [issueBindingCookie('request', { userId, state, returnPath }, secret), clearBindingCookie('result')]);
      return res.status(200).json({ authorizeUrl: authorizeUrl.href });
    }

    const proof = readBindingCookie(req, 'result', secret);
    if (!proof) return res.status(400).json({ error: 'expired' });
    if (proof.userId !== userId) {
      res.setHeader('Set-Cookie', clearBindingCookie('result'));
      return res.status(403).json({ error: 'session' });
    }

    const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
    const query = new URLSearchParams({ id: `eq.${userId}`, select: 'line_user_id' });
    const url = new URL('/rest/v1/profiles', supabaseUrl);
    url.search = query.toString();
    const profileResponse = await fetch(url.href, { headers });
    if (!profileResponse.ok) return res.status(503).json({ error: 'unavailable' });
    const [profile] = await profileResponse.json();
    if (!profile) return res.status(409).json({ error: 'profile' });

    const current = profile.line_user_id;
    const finish = (status, body) => {
      res.setHeader('Set-Cookie', clearBindingCookie('result'));
      return res.status(status).json(body);
    };
    if (current === proof.lineUserId) return finish(200, { bound: true });
    if (current?.trim()) return finish(409, { error: 'conflict' });

    query.set('line_user_id', current == null ? 'is.null' : `eq.${current}`);
    url.search = query.toString();
    const updated = await fetch(url.href, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ line_user_id: proof.lineUserId }),
    });
    if (updated.status === 409 && (await updated.json()).code === '23505') {
      return finish(409, { error: 'line_in_use' });
    }
    if (!updated.ok) return res.status(503).json({ error: 'unavailable' });
    const [saved] = await updated.json();
    if (saved?.line_user_id !== proof.lineUserId) return finish(409, { error: 'changed' });
    return finish(200, { bound: true });
  } catch {
    return res.status(503).json({ error: 'unavailable' });
  }
};
