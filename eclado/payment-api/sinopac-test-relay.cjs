const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const http = require('node:http');

const bankUrl = 'https://apisbx.sinopac.com/funBIZ-Sbx/QPay.WebAPI/api';
const relayPath = '/eclado-test-sinopac';
const testSupabase = 'https://qqlgqasbmbicnmvnlqbr.supabase.co';
const allowedServices = new Set(['OrderCreate', 'OrderQuery', 'OrderPayQuery']);
const maxBytes = 128 * 1024;
const requestLifetime = 30_000;

function getKey(value) {
  if (!/^[0-9a-f]{64}$/i.test(value || '')) throw new Error('Invalid TEST bank relay key');
  return Buffer.from(value, 'hex');
}

function seal(key, context, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(bytes => bytes.toString('base64url')).join('.');
}

function open(key, context, envelope) {
  const parts = envelope.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error('Invalid TEST bank relay message');
  const [iv, tag, ciphertext] = parts.map(value => Buffer.from(value, 'base64url'));
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid TEST bank relay message');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
}

async function limitedText(stream) {
  let size = 0;
  const chunks = [];
  if (!stream) return '';
  for await (const value of stream) {
    const bytes = Buffer.from(value);
    size += bytes.length;
    if (size > maxBytes) throw new Error('TEST bank relay message is too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function bankRequestAllowed(path, body, xKey) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !/^[A-Za-z0-9_-]{1,32}$/.test(body.ShopNo || '')
    || typeof xKey !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(xKey)) return false;
  if (path === 'Nonce') return Object.keys(body).length === 1;
  return path === 'Order' && allowedServices.has(body.APIService) && body.Version === '1.0.0'
    && typeof body.Nonce === 'string' && !!body.Nonce
    && typeof body.Message === 'string' && /^[0-9a-f]+$/i.test(body.Message)
    && typeof body.Sign === 'string' && /^[0-9a-f]+$/i.test(body.Sign);
}

function configureTestBankRelay(env, baseUrl) {
  if (env.ECLADO_ENV !== 'test' || (!env.CVS_TEST_SINOPAC_RELAY_URL && !env.CVS_TEST_SINOPAC_RELAY_KEY)) return null;
  if (env.VERCEL_ENV !== 'preview' || env.VERCEL_GIT_COMMIT_REF !== 'codex/cvs-pickup-uat'
    || env.CVS_PICKUP_TEST_ENABLED !== 'true' || env.SUPABASE_URL !== testSupabase || baseUrl !== bankUrl) {
    throw new Error('Bank relay requires the isolated CVS TEST preview');
  }
  const url = new URL(env.CVS_TEST_SINOPAC_RELAY_URL);
  if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.ngrok-free\.(app|dev)$/.test(url.hostname)
    || url.port || url.pathname !== relayPath || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid TEST bank relay URL');
  }
  const key = getKey(env.CVS_TEST_SINOPAC_RELAY_KEY);
  return async (path, body, xKey) => {
    if (!bankRequestAllowed(path, body, xKey)) throw new Error('Unsupported TEST bank relay request');
    const requestId = randomBytes(16).toString('hex');
    const envelope = seal(key, 'eclado:test-bank:request', { requestId, issuedAt: Date.now(), path, body, xKey });
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: envelope,
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('TEST bank relay connection failed');
    const result = open(key, 'eclado:test-bank:response:' + requestId, await limitedText(response.body));
    if (!Number.isInteger(result.status) || result.status < 100 || result.status > 599 || typeof result.body !== 'string') {
      throw new Error('Invalid TEST bank relay response');
    }
    return { ok: result.status >= 200 && result.status < 300, status: result.status, text: async () => result.body };
  };
}

function createRelayServer(keyValue, requestBank = fetch) {
  const key = getKey(keyValue);
  const seen = new Map();
  function reply(response, status, body = '') {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(body);
  }
  return http.createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== relayPath) return reply(response, 404);
    let data;
    try {
      data = open(key, 'eclado:test-bank:request', await limitedText(request));
    } catch {
      return reply(response, 403);
    }
    const now = Date.now();
    for (const [id, issuedAt] of seen) {
      if (now - issuedAt > requestLifetime) seen.delete(id);
    }
    if (!data || !/^[0-9a-f]{32}$/.test(data.requestId || '') || !Number.isSafeInteger(data.issuedAt)
      || data.issuedAt < now - requestLifetime || data.issuedAt > now + 5000 || seen.has(data.requestId)
      || !bankRequestAllowed(data.path, data.body, data.xKey)) return reply(response, 403);
    seen.set(data.requestId, data.issuedAt);
    try {
      const upstream = await requestBank(bankUrl + '/' + data.path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-KeyID': data.xKey },
        body: JSON.stringify(data.body), signal: AbortSignal.timeout(11500), redirect: 'error',
      });
      const body = await limitedText(upstream.body);
      return reply(response, 200, seal(key, 'eclado:test-bank:response:' + data.requestId, { status: upstream.status, body }));
    } catch {
      return reply(response, 502);
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.CVS_TEST_SINOPAC_RELAY_PORT || 43984);
  createRelayServer(process.env.CVS_TEST_SINOPAC_RELAY_KEY).listen(port, '127.0.0.1');
}

module.exports = { configureTestBankRelay, createRelayServer };
