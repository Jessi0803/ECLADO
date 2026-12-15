const assert = require('node:assert/strict');
const { test } = require('node:test');
const handler = require('../../api/review-storefront-payments.js');

function response() {
  return { statusCode:200, body:null, status(code) { this.statusCode=code; return this; },
    json(body) { this.body=body; return this; } };
}

test('payment followup schedule checks authorization and forwards only to its configured worker', async t => {
  const variables = ['CRON_SECRET','ORDER_CLEANUP_KEY','STOREFRONT_REVIEW_PAYMENT_ORIGIN'];
  const original = Object.fromEntries(variables.map(key=>[key,process.env[key]]));
  t.after(() => {
    for (const key of variables) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key]=original[key];
    }
  });
  process.env.CRON_SECRET='test-cron';
  process.env.ORDER_CLEANUP_KEY='test-worker';
  delete process.env.STOREFRONT_REVIEW_PAYMENT_ORIGIN;
  const requests=[];
  t.mock.method(global,'fetch',async (url,options) => {
    requests.push({ url:url.href,method:options.method,key:options.headers['X-Cleanup-Key'],redirect:options.redirect });
    return Response.json({ checked:2,refunds:1,notices:1,errors:0 });
  });

  const denied=await handler({ method:'GET',headers:{ authorization:'Bearer other' } },response());
  assert.equal(denied.statusCode,401);
  const req={ method:'GET',headers:{ authorization:'Bearer test-cron' } };
  assert.deepEqual((await handler(req,response())).body,{ skipped:true });
  assert.deepEqual(requests,[]);

  process.env.STOREFRONT_REVIEW_PAYMENT_ORIGIN='https://preview-pay.example.test';
  const result=await handler(req,response());
  assert.deepEqual(result.body,{ checked:2,refunds:1,notices:1,errors:0 });
  assert.deepEqual(requests,[{ url:'https://preview-pay.example.test/api/orders/review-payment-followups',
    method:'POST',key:'test-worker',redirect:'error' }]);
});
