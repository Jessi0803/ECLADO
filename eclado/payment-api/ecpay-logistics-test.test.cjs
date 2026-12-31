const { test } = require('node:test');
const assert = require('node:assert/strict');
const { base, merchant, carriers, mountEcpayLogisticsTest, sign } = require('./ecpay-logistics-test.cjs');

test('7-ELEVEN and FamilyMart send reserved sender settings to the sandbox', async t => {
  let handle;
  const app = { post(path, route) { handle = route; } };
  const key = 'test-hash-key';
  const iv = 'test-hash-iv';
  const sender = { senderName: '昭澄', senderPhone: '0900000001' };
  const accepted = [];
  let carrier = '7eleven';
  let tradeNo = 'UATSENDER01';
  let logisticsId = null;
  mountEcpayLogisticsTest(app, {
    authenticate: async () => ({ id: 'authenticated-staff' }), callbackBase: 'https://callback.example.test', key, iv,
    rpc: async (name, args) => {
      assert.equal(args.p_actor, 'authenticated-staff');
      if (name === 'cvs_reserve_ecpay_shipment_with_sender_test') {
        assert.equal(args.p_box, 1);
        return { tradeNo, store: '002816', carrier, logisticsId, fresh: !logisticsId, ...sender };
      }
      assert.equal(args.p_action, 'record');
      logisticsId = args.p_info.logisticsId;
      return { tradeNo, logisticsId, box: 1 };
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, base + '/Express/Create');
    assert.equal(options.body.get('SenderName'), sender.senderName);
    assert.equal(options.body.get('SenderCellPhone'), sender.senderPhone);
    const subtype = carrier === 'family' ? carriers.family : carriers.seven;
    assert.equal(options.body.get('LogisticsSubType'), subtype);
    accepted.push(subtype);
    const result = { MerchantID: merchant, MerchantTradeNo: tradeNo, AllPayLogisticsID: String(2000 + accepted.length),
      LogisticsSubType: subtype, CVSPaymentNo: 'TEST123', CVSValidationNo: '2345' };
    return new Response('1|' + new URLSearchParams({ ...result, CheckMacValue: sign(result, key, iv) }));
  });
  async function create() {
    const res = { set() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await handle({ body: { action: 'create', orderId: 'TEST-ORDER', box: 1, senderName: '覆寫姓名', senderPhone: '0988888888' } }, res);
    assert.equal(res.code, undefined);
    assert.ok(res.body.shipment.logisticsId);
  }
  await create();
  await create();
  carrier = 'family';
  tradeNo = 'UATSENDER02';
  logisticsId = null;
  await create();
  assert.deepEqual(accepted, [carriers.seven, carriers.family]);
});
