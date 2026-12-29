const testDatabase = 'https://qqlgqasbmbicnmvnlqbr.supabase.co';
const prescoOrigins = new Set(['https://emap.unipcsc.com.tw', 'https://emap.presco.com.tw']);
const maxFormBytes = 4096;

function reply(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

async function readCallbackForm(request: Request): Promise<URLSearchParams> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing form body');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new URLSearchParams(body + decoder.decode());
      size += value.byteLength;
      if (size > maxFormBytes) throw new Error('Oversized form body');
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function handlePrescoCallback(request: Request, database: string, serviceKey: string): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const matched = /\/cvs-presco-callback\/(ecpay\/)?([a-f0-9]{64})$/.exec(pathname);
  const ecpay = Boolean(matched?.[1]);
  const token = matched?.[2];
  if (request.method !== 'POST' || !token) return reply(404, '找不到選店回傳端點。');
  const origin = request.headers.get('Origin') || '';
  if (ecpay ? origin !== 'https://logistics-stage.ecpay.com.tw' : !prescoOrigins.has(origin)) {
    return reply(403, '無法確認門市資料來源。');
  }
  const contentType = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded') return reply(415, '無法讀取門市資料。');
  if (database !== testDatabase || !serviceKey) return reply(503, '選店測試服務尚未就緒。');

  const invalidStore = '門市資料不完整，請回結帳頁重新選店。';
  let form: URLSearchParams;
  try {
    form = await readCallbackForm(request);
  } catch {
    return reply(400, invalidStore);
  }
  const field = (key: string) => form.getAll(key).length === 1 ? form.get(key)!.trim() : '';
  const subtype = field('LogisticsSubType');
  if (ecpay && (field('MerchantID') !== '2000933' || !['FAMIC2C', 'UNIMARTC2C'].includes(subtype))) {
    return reply(400, invalidStore);
  }
  const carrier = ecpay && subtype === 'FAMIC2C' ? 'family' : '7eleven';
  const [code, name, address] = (ecpay ? ['CVSStoreID', 'CVSStoreName', 'CVSAddress']
    : ['storeid', 'storename', 'storeaddress']).map(field);
  if (!/^[0-9]{6}$/.test(code) || !name || name.length > 100 || !address || address.length > 250
      || [name, address].some(value => /[\x00-\x1f\x7f\uFFFD]/.test(value))) return reply(400, invalidStore);

  try {
    const result = await fetch(`${database}/rest/v1/rpc/cvs_map_selection`, {
      method: 'POST',
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_action: 'callback', p_token: null, p_callback: token, p_owner: null, p_store: { code, name, address, provider: ecpay ? 'ecpay' : 'presco', carrier } }),
      signal: AbortSignal.timeout(8000),
    });
    if (result.ok) {
      return await result.json() === null ? reply(410, '本次選店已完成或逾時，請回結帳分頁。')
        : reply(200, '門市已選擇。請關閉此分頁，回到原本的結帳分頁。');
    }
  } catch { /* Keep callback and database credentials out of logs. */ }
  return reply(503, '暫時無法保存門市，請回結帳頁重新選店。');
}

if (import.meta.main) {
  const database = (Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  Deno.serve(request => handlePrescoCallback(request, database, key));
}
