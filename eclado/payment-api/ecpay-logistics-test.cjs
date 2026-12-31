const { createHash, timingSafeEqual } = require('node:crypto');

const base = 'https://logistics-stage.ecpay.com.tw';
const merchant = '2000933';
const carriers = { seven: 'UNIMARTC2C', family: 'FAMIC2C' };
const unavailable = '綠界物流暫時無法確認，請重試查詢原物流單。';

function sign(fields, key, iv) {
  const payload = Object.keys(fields).filter(k => k !== 'CheckMacValue')
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en'))
    .map(k => k + '=' + fields[k]).join('&');
  const encoded = encodeURIComponent('HashKey=' + key + '&' + payload + '&HashIV=' + iv)
    .replace(/%20/g, '+').replace(/~/g, '%7E').toLowerCase();
  return createHash('md5').update(encoded).digest('hex').toUpperCase();
}

function readResponse(text, fields, key, iv) {
  const match = /^1\|/.exec(text);
  if (/^0\|/.test(text)) return null;
  const rest = match ? text.slice(match[0].length) : text;
  const values = Object.fromEntries(new URLSearchParams(rest));
  const expected = sign(values, key, iv);
  if (!/^[A-F0-9]{32}$/.test(values.CheckMacValue || '')
      || !timingSafeEqual(Buffer.from(values.CheckMacValue), Buffer.from(expected))
      || values.MerchantID !== merchant || values.MerchantTradeNo !== fields.MerchantTradeNo
      || !/^\d{1,20}$/.test(values.AllPayLogisticsID || '')) throw new Error('Unconfirmed ECPay response');
  return values;
}

function mountEcpayLogisticsTest(app, { rpc, authenticate, callbackBase, key, iv }) {
  const attach = fields => ({ ...fields, CheckMacValue: sign(fields, key, iv) });
  async function request(path, fields) {
    const response = await fetch(base + path, {
      method: 'POST', body: new URLSearchParams(attach(fields)), redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('ECPay unavailable');
    return readResponse(await response.text(), fields, key, iv);
  }

  app.post('/api/cvs-pickup/ecpay-shipment', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { orderId, action, box } = req.body || {};
    if (typeof orderId !== 'string' || !orderId || orderId.length > 128 || !['view', 'create', 'print'].includes(action)
      || (action !== 'view' && (!Number.isInteger(box) || box < 1 || box > 99))) {
      return res.status(400).json({ error: '出貨單資料格式有誤。' });
    }
    let actor;
    try { actor = (await authenticate(req)).id; }
    catch { return res.status(401).json({ error: '請先登入測試後台。' }); }
    const update = (operation, info = null) => rpc('cvs_ecpay_shipment', {
      p_actor: actor, p_order_id: orderId, p_action: operation, p_box: action === 'view' ? null : box, p_info: info,
    });
    try {
      if (!key || !iv) return res.status(503).json({ error: '尚未設定綠界測試資料。' });
      const order = action === 'create'
        ? await rpc('cvs_reserve_ecpay_shipment_with_sender_test', { p_actor: actor, p_order_id: orderId, p_box: box })
        : await update(action);
      if (action === 'view') return res.json(order);
      const subtype = order.carrier === 'family' ? carriers.family : carriers.seven;
      if (action === 'print') {
        const fields = { MerchantID: merchant, AllPayLogisticsID: order.logisticsId, CVSPaymentNo: order.paymentNo,
          ...(order.carrier === 'family' ? {} : { CVSValidationNo: order.validationNo }) };
        return res.json({ action: base + (order.carrier === 'family' ? '/Express/PrintFAMIC2COrderInfo' : '/Express/PrintUniMartC2COrderInfo'),
          fields: attach(fields) });
      }
      if (order.logisticsId) return res.json({ shipment: order });
      const common = { MerchantID: merchant, MerchantTradeNo: order.tradeNo };
      const reply = order.fresh
        ? await request('/Express/Create', {
          ...common, MerchantTradeDate: new Intl.DateTimeFormat('sv-SE', {
            timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
          }).format(new Date()).replaceAll('-', '/'),
          LogisticsType: 'CVS', LogisticsSubType: subtype, GoodsAmount: '100', GoodsName: '環境測試商品',
          IsCollection: 'N', SenderName: order.senderName, SenderCellPhone: order.senderPhone,
          ReceiverName: '測試收件', ReceiverCellPhone: '0900000000',
          ReceiverStoreID: order.store, ServerReplyURL: callbackBase + '/ecpay-status',
        })
        : await request('/Helper/QueryLogisticsTradeInfo/V5', { ...common, TimeStamp: Math.floor(Date.now() / 1000) });
      if (!reply) return res.status(409).json({ error: order.fresh ? '綠界未接受本次建單。再次操作會查詢同一筆物流單。' : unavailable });
      if (![subtype, 'CVS_' + subtype].includes(reply.LogisticsSubType || reply.LogisticsType)
          || !/^[A-Za-z0-9]{1,15}$/.test(reply.CVSPaymentNo || '')
          || (order.carrier === '7eleven' && !/^\d{1,10}$/.test(reply.CVSValidationNo || ''))) throw new Error('Invalid ECPay shipment');
      const shipment = await update('record', { tradeNo: order.tradeNo, logisticsId: reply.AllPayLogisticsID,
        paymentNo: reply.CVSPaymentNo, validationNo: reply.CVSValidationNo || '' });
      return res.json({ shipment });
    } catch (error) {
      if (error.rpcCode === '42501') return res.status(403).json({ error: '沒有訂單操作權限。' });
      const businessError = error.rpcCode === '22023' ? error.rpcMessage : null;
      return res.status(businessError ? 409 : 503).json({ error: businessError || unavailable });
    }
  });
}

module.exports = { base, merchant, carriers, mountEcpayLogisticsTest, sign };
