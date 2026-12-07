// Local-only adapter for the same LINE handlers used by the deployed app.
const http = require('node:http');
const { resolveLineChannelId } = require('../api/_line-env.js');
if (process.env.ECLADO_ENV !== 'test' || process.env.SUPABASE_URL !== 'https://qqlgqasbmbicnmvnlqbr.supabase.co') throw Error('TEST Supabase required');
if (process.env.LINE_LOGIN_APP_URL !== 'http://localhost:3000') throw Error('Local app origin required');
if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.LINE_LOGIN_CHANNEL_SECRET) throw Error('TEST server credentials missing');
if (!String(process.env.PUBLIC_SITE_URL).startsWith('https://')) throw Error('HTTPS callback origin required');
resolveLineChannelId();
const handlers = { '/api/line-login': require('../api/line-login.js'), '/api/line-callback': require('../api/line-callback.js') };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') { res.writeHead(200, {'Content-Type':'application/json'}); return res.end('{"environment":"test","lineLogin":true}'); }
  if (req.method !== 'GET' || !handlers[url.pathname]) { res.writeHead(404); return res.end(); }
  req.query = Object.fromEntries(url.searchParams);
  res.status = status => { res.statusCode = status; return res; };
  res.send = text => res.end(text);
  res.redirect = location => { res.writeHead(302, {Location: location,'Cache-Control':'no-store'}); res.end(); };
  try { await handlers[url.pathname](req, res); }
  catch { if (!res.headersSent) res.writeHead(503); res.end('測試登入暫時無法使用，請稍後再試。'); }
}).listen(4296, '127.0.0.1', () => console.log('Local LINE Login adapter: TEST only, port 4296.'));
