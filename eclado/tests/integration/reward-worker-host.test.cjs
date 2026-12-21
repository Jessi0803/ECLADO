const {test}=require('node:test'),assert=require('node:assert/strict');
const {run,configuration,dailyRunKey}=require('../../scripts/reward-worker-host.cjs');
const {deliverRewardNotice}=require('../../api/_reward-notification-delivery.js');
const source={REWARD_WORKER_ENABLED:'true',REWARD_WORKER_PROJECT_REF:'aaaaaaaaaaaaaaaaaaaa',SUPABASE_URL:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock-only',RESEND_API_KEY:'mock-email',ORDER_EMAIL_FROM:'sender@example.test',REWARD_NOTIFICATION_ADMIN_EMAILS:'admin@example.test'};
test('host: default disabled and check mode make zero network requests',async()=>{
 const fetchImpl=()=>{throw Error('must not call');};
 assert.equal((await run({action:'dispatch',source:{},fetchImpl})).status,'disabled');
 assert.deepEqual(await run({action:'check',source,fetchImpl}),{status:'configuration_valid',networkRequests:0});
});
test('host: bank keys, missing providers, project mismatch and unknown actions fail closed',async()=>{
 for(const patch of [{REWARD_BANK_ENCRYPTION_KEYS:'secret'},{REWARD_BANK_ACTIVE_KEY_ID:'key'},{SUPABASE_URL:'https://other.test'},{RESEND_API_KEY:''},{REWARD_NOTIFICATION_ADMIN_EMAILS:'not-an-email'}])assert.throws(()=>configuration({...source,...patch}));
 await assert.rejects(run({action:'arbitrary',source}));
 assert.equal(configuration({...source,SINOPAC_KEY:'unrelated'}).SINOPAC_KEY,undefined);
});
test('host: dispatch uses existing bounded claim engine without arbitrary destinations',async()=>{
 let calls=0;assert.deepEqual(await run({action:'dispatch',source,fetchImpl:async(url,options)=>{calls++;assert.equal(url,source.SUPABASE_URL+'/rest/v1/rpc/claim_reward_notifications');assert.equal(JSON.parse(options.body).p_limit,5);return new Response('[]');}}),{status:'complete',action:'dispatch',checked:0,accepted:0});assert.equal(calls,1);
});
test('host: reconcile same Taiwan day reuses key, midnight changes key, manual retry retains key',async()=>{
 const first=new Date('2026-10-19T00:00:00Z'),same=new Date('2026-10-19T15:59:59Z'),next=new Date('2026-10-19T16:00:00Z');
 assert.equal(dailyRunKey(source.SUPABASE_URL,first),dailyRunKey(source.SUPABASE_URL,same));assert.notEqual(dailyRunKey(source.SUPABASE_URL,first),dailyRunKey(source.SUPABASE_URL,next));
 let body;const result=await run({action:'reconcile',source,at:first,fetchImpl:async(url,options)=>{body=JSON.parse(options.body);assert.equal(url,source.SUPABASE_URL+'/rest/v1/rpc/run_reward_reconciliation');return new Response('{"status":"complete","checked":3,"findings":0}');}});
 assert.equal(result.runKey,body.p_request_key);assert.equal(result.checked,3);
 const retry=await run({action:'reconcile',source,at:next,runKey:result.runKey,fetchImpl:async(_,options)=>{assert.equal(JSON.parse(options.body).p_request_key,result.runKey);return new Response('{"status":"complete"}');}});assert.equal(retry.runKey,result.runKey);
});
test('host: reconciliation never calls providers and configuration has no payment secrets',async()=>{
 const env=configuration({...source,QPAY_API_KEY:'secret',CRON_SECRET:'secret'});assert.equal(env.QPAY_API_KEY,undefined);assert.equal(env.CRON_SECRET,undefined);
 let calls=0;await assert.rejects(run({action:'reconcile',source,fetchImpl:async()=>{calls++;return new Response('{}',{status:500});}}),/reconciliation_request_failed/);assert.equal(calls,1);
});

test('host: scheduled dispatch opts into the course credit RPC without altering notification dispatch', async () => {
 const calls = [];
 const enabled = {...source, COURSE_SHOPPING_CREDIT_ENABLED:'true'};
 const result = await run({action:'dispatch', source:enabled, fetchImpl:async (url, options) => {
  const rpc = new URL(url).pathname.split('/').pop();
  calls.push(rpc);
  if (rpc === 'claim_reward_notifications') return new Response('[]');
  assert.equal(rpc, 'grant_finished_course_shopping_credit');
  assert.deepEqual(JSON.parse(options.body), {});
  return new Response('{"status":"complete","granted":2}');
 }});
 assert.deepEqual(calls.sort(), ['claim_reward_notifications', 'grant_finished_course_shopping_credit']);
 assert.deepEqual(result.courseCredit, {status:'complete', granted:2});
 assert.equal(result.accepted, 0);
});

test('host: shopping credit uses the approved LINE copy and branded Email', async () => {
 const lineId = '10000000-0000-4000-8000-000000000003';
 const token = '10000000-0000-4000-8000-000000000004';
 const copy = '您目前共有 NT$ 1,500 購物金，可以在下次購物時使用。祝您購物愉快！';
 const payload = {kind:'shopping_credit', template_version:1, source:'course_delegated', course_name:'半微米<課程>',
  amount:1000, available_balance:1500, expires_on:'2027-04-14'};
 const jobs = [{...payload}, {...payload, source:'shipping', amount:120, expires_on:null, order_id:'ORIGINAL-ORDER'},
  {...payload, source:'manual', expires_on:null}];
 const results = [];
 const report = await run({action:'dispatch', source:{...source, SHOPPING_CREDIT_NOTIFICATIONS_ENABLED:'true',
  LINE_CHANNEL_ACCESS_TOKEN:'mock-line'}, fetchImpl:async (url, options) => {
  const body = JSON.parse(options.body);
  if (url.endsWith('/claim_reward_notifications')) return Response.json([]);
  if (url.endsWith('/claim_shopping_credit_notification')) {
   assert.deepEqual(body, {p_line_available:true, p_email_from:'sender@example.test'});
   const next = jobs.shift();
   if (!next) return Response.json(null);
   const line = next.source === 'course_delegated';
   const id = line ? lineId : `20000000-0000-4000-8000-00000000000${jobs.length}`;
   return Response.json({id, key:id, lease_token:token, channel:line ? 'line' : 'email',
    target:line ? 'mock-line-user' : 'member@example.test', payload:next});
  }
  if (url === 'https://api.line.me/v2/bot/message/push') {
   assert.equal(options.headers['X-Line-Retry-Key'], lineId);
   assert.equal(body.to, 'mock-line-user');
   assert.ok(body.messages[0].text.startsWith('課程購物金已入帳 NT$ 1,000\n半微米<課程>'));
   assert.ok(body.messages[0].text.includes(copy));
   assert.match(body.messages[0].text, /2027\/04\/14（台灣時間，含當日）/);
   assert.match(body.messages[0].text, /查看購物金：https:\/\/ecladotaiwan\.com\/account#shopping-credit/);
   return Response.json({});
  }
  if (url === 'https://api.resend.com/emails') {
   assert.deepEqual(body.to, ['member@example.test']);
   assert.ok(body.text.includes(copy));
   assert.match(body.html, /href="https:\/\/ecladotaiwan\.com\/account#shopping-credit"[^>]*>查看購物金/);
   assert.match(body.text, /本筆購物金無使用期限/);
   if (body.subject.includes('運費')) {
    assert.equal(body.subject, 'ECLADO｜NT$ 120 運費已退回為購物金');
    assert.match(body.text, /首筆訂單（編號 ORIGINAL-ORDER）/);
   } else {
    assert.equal(body.subject, 'ECLADO｜您的 NT$ 1,000 購物金已入帳');
    assert.match(body.text, /ECLADO 已發放 NT\$ 1,000 購物金/);
   }
   return Response.json({id:'mock-message'});
  }
  assert.ok(url.endsWith('/complete_shopping_credit_notification'));
  assert.equal(body.p_token, token);
  assert.equal(body.p_result, 'accepted');
  results.push(body.p_result);
  return Response.json(true);
 }});
 assert.deepEqual(results, ['accepted','accepted','accepted']);
 assert.deepEqual(report.shoppingCreditNotifications, {checked:3, accepted:3});
});

test('host: course dispatch sends the payer a single reminder and records provider acceptance', async () => {
 const enabled = {...source, COURSE_NOTIFICATIONS_ENABLED:'true', LINE_CHANNEL_ACCESS_TOKEN:'mock-line'};
 const id = '10000000-0000-4000-8000-000000000001';
 const token = '10000000-0000-4000-8000-000000000002';
 let claimed = false;
 let sent = 0;
 const result = await run({action:'dispatch', source:enabled, fetchImpl:async (url, options) => {
  const body = JSON.parse(options.body);
  if (url === 'https://api.line.me/v2/bot/message/push') {
   assert.equal(body.to, 'teacher-line');
   assert.match(body.messages[0].text, /課前提醒.*護膚課程/);
   assert.match(body.messages[0].text, /台北時間/);
   assert.match(body.messages[0].text, /轉知您代報名的參加者/);
   assert.match(body.messages[0].text, /https:\/\/zoom.us\/j\/123/);
   assert.equal(options.headers['X-Line-Retry-Key'], id);
   sent++;
   return new Response('{}');
  }
  const rpc = new URL(url).pathname.split('/').pop();
  if (rpc === 'claim_reward_notifications') return new Response('[]');
  if (rpc === 'claim_course_notification') {
   if (claimed) return new Response('null');
   claimed = true;
   assert.deepEqual(body, {p_line_available:true, p_email_from:'sender@example.test'});
   return Response.json({id, lease_token:token, key:id, channel:'line', target:'teacher-line',
    payload:{kind:'course', name:'護膚課程', automatic:true, delegated:true,
     starts_at:'2030-11-11T02:00:00Z', ends_at:'2030-11-11T04:00:00Z', zoom_url:'https://zoom.us/j/123'}});
  }
  assert.equal(rpc, 'complete_course_notification');
  assert.deepEqual(body, {p_id:id, p_token:token, p_result:'accepted'});
  return new Response('true');
 }});
 assert.equal(sent, 1);
 assert.deepEqual(result.courseNotifications, {checked:1, accepted:1});
});

test('host: after-class notice sends one text plus four LINE images, or embeds the same images in Email', async () => {
 const id = '10000000-0000-4000-8000-000000000001';
 const token = '10000000-0000-4000-8000-000000000002';
 const storage = source.SUPABASE_URL + '/storage/v1/object';
 const paths = [1, 2, 3, 4].map(number => `${id}/${token}/20000000-0000-4000-8000-00000000000${number}.jpg`);
 const jpeg = Buffer.from('ffd8ffe0ffd9', 'hex');
 const channels = ['line', 'email'];
 const results = [];
 const report = await run({
  action: 'dispatch',
  source: { ...source, COURSE_NOTIFICATIONS_ENABLED: 'true', LINE_CHANNEL_ACCESS_TOKEN: 'mock-line' },
  fetchImpl: async (url, options) => {
   if (url.endsWith('/claim_reward_notifications')) return Response.json([]);
   if (url.endsWith('/claim_course_notification')) {
    const channel = channels.shift();
    return Response.json(channel ? {
     id, lease_token: token, channel, key: id, target: channel === 'line' ? 'teacher-line' : 'student@example.test',
     payload: { kind: 'course', name: '課程', after_class: true, message: '課後內容', image_paths: paths },
    } : null);
   }
   if (url === storage + '/sign/course-notice-images') {
    assert.equal(options.headers.apikey, source.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body).paths, paths);
    return Response.json(paths.slice().reverse().map(path => ({
     path, signedURL: `/object/sign/course-notice-images/${path}?token=mock.signed.token`, error: null,
    })));
   }
   if (url.startsWith(storage + '/course-notice-images/')) {
    assert.ok(paths.includes(url.slice((storage + '/course-notice-images/').length)));
    assert.equal(options.method, 'GET');
    return new Response(jpeg, { headers: { 'Content-Type': 'image/jpeg' } });
   }
   if (url === 'https://api.line.me/v2/bot/message/push') {
    assert.equal(options.headers.Authorization, 'Bearer mock-line');
    assert.equal(options.headers['X-Line-Retry-Key'], id);
    const body = JSON.parse(options.body);
    assert.match(body.messages[0].text, /課後內容/);
    assert.deepEqual(body.messages.slice(1), paths.map(path => {
     const url = `${storage}/sign/course-notice-images/${path}?token=mock.signed.token`;
     return { type: 'image', originalContentUrl: url, previewImageUrl: url };
    }));
    return new Response('{}', { status: 400 });
   }
   if (url === 'https://api.resend.com/emails') {
    assert.equal(options.headers['Idempotency-Key'], id);
    const body = JSON.parse(options.body);
    assert.match(body.html, /課後內容/);
    assert.equal(body.attachments.length, 4);
    body.attachments.forEach((image, index) => {
     assert.equal(image.content, jpeg.toString('base64'));
     assert.equal(image.content_id, `course-notice-${index + 1}`);
     assert.ok(body.html.includes(`src="cid:${image.content_id}"`));
    });
    return Response.json({ id: 'mock-email-id' });
   }
   assert.ok(url.endsWith('/complete_course_notification'));
   results.push(JSON.parse(options.body).p_result);
   return Response.json(true);
  },
 });
 assert.deepEqual(results, ['line_rejected', 'accepted']);
 assert.deepEqual(report.courseNotifications, { checked: 2, accepted: 1 });
});

test('delivery does not send text alone when an after-class image is missing', async () => {
 const id = '10000000-0000-4000-8000-000000000001';
 const paths = [`${id}/${id}/${id}.jpg`];
 const job = { channel: 'email', target: 'student@example.test', key: id,
  payload: { kind: 'course', name: '課程', after_class: true, message: '課後內容', image_paths: paths } };
 const result = await deliverRewardNotice(job, {
  env: source,
  fetchImpl: async url => {
   assert.ok(url.startsWith(source.SUPABASE_URL + '/storage/v1/object/course-notice-images/'));
   return new Response('{}', { status: 404 });
  },
 });
 assert.deepEqual(result, { result: 'permanent' });
});

test('host: course payment reminders require independent opt-in and keep the shared destination allowlist',async()=>{
 const calls=[];
 const result=await run({action:'dispatch',source:{...source,COURSE_PAYMENT_REMINDERS_ENABLED:'true',COURSE_STOREFRONT_ORIGIN:'https://preview.example.test'},fetchImpl:async(url)=>{
  const name=new URL(url).pathname.split('/').pop();calls.push(name);
  if(name==='claim_reward_notifications')return Response.json([]);
  assert.equal(name,'claim_course_payment_reminder');return Response.json(null);
 }});
 assert.deepEqual(calls.sort(),['claim_course_payment_reminder','claim_reward_notifications']);
 assert.deepEqual(result.coursePaymentReminders,{checked:0,accepted:0});
});

test('course follow-up sends the previewed title and body on LINE and email', async () => {
 const { courseNoticeClassDetails, courseNoticeMessage } = await import('../../api/_course-notice-content.mjs');
 const payload = { kind:'course', name:'金箔課程', after_class:true, full_message:true, delegated:true,
  title:'金箔學員專屬｜半微米課免費報名',
  message:'報名 https://example.test/half?from=gold&step=1\n優惠碼：TESTFREE',
  zoom_url:'https://zoom.us/j/123', starts_at:'2030-11-11T02:00:00Z', ends_at:'2030-11-11T04:00:00Z' };
 const preview = courseNoticeMessage(payload);
 assert.equal(preview.subject, payload.title);
 assert.equal(preview.text, `${payload.title}\n\n${payload.message}\n\n請將這則通知轉知您代報名的參加者。`);
 assert.equal(courseNoticeMessage({...payload, title:''}).subject, 'ECLADO｜課後通知｜金箔課程');
 const defaultBody = courseNoticeClassDetails({ ...payload, starts_at:'2026-12-16T12:00:00Z', ends_at:'2026-12-16T14:00:00Z' }).join('\n\n');
 assert.match(defaultBody, /2026\/12\/16.*20:00.*22:00.*台北時間/);
 for (const afterClass of [false,true]) {
  const defaultNotice = courseNoticeMessage({ ...payload, title:'', after_class:afterClass, delegated:false, message:defaultBody });
  assert.equal(defaultNotice.text, `${defaultNotice.subject}\n\n${defaultBody}`);
 }
 for (const channel of ['line', 'email']) {
  const result = await deliverRewardNotice({payload, channel, target:'student@example.test', key:'test-follow-up'}, {
   env:{...source, LINE_CHANNEL_ACCESS_TOKEN:'mock-line'}, fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body);
    if (channel === 'line') assert.equal(body.messages[0].text, preview.text);
    else {
     assert.equal(body.subject, preview.subject);
     assert.equal(body.text, preview.text);
     assert.match(body.html, /href="https:\/\/example\.test\/half\?from=gold&amp;step=1"/);
     assert.doesNotMatch(body.html, /zoom\.us/);
    }
    return Response.json({ id:'test-accepted' });
   },
  });
  assert.equal(result.result, 'accepted');
 }
 const unpaid = { ...payload, without_zoom:true,
  message:`${payload.message}\n\nZoom 會議：https://us02web.zoom.us/j/123?pwd=private` };
 assert.equal(courseNoticeMessage(unpaid).text, preview.text);
 const unpaidDelivery = await deliverRewardNotice({payload:unpaid, channel:'email', target:'student@example.test', key:'test-unpaid'}, {
  env:source, fetchImpl:async (_url, options) => {
   const email = JSON.parse(options.body);
   assert.doesNotMatch(email.text + email.html, /zoom\.us|pwd=private/);
   assert.match(email.html, /https:\/\/example\.test\/half/);
   return Response.json({ id:'test-unpaid-accepted' });
  },
 });
 assert.equal(unpaidDelivery.result, 'accepted');
});

test('host: expiration dispatch calls the bounded shopping credit RPC when enabled', async () => {
 const sourceWithExpiry = {...source, SHOPPING_CREDIT_EXPIRATION_ENABLED:'true'};
 const calls = [];
 const result = await run({action:'dispatch', source:sourceWithExpiry, fetchImpl:async (url, options) => {
  const rpc = new URL(url).pathname.split('/').pop();
  calls.push(rpc);
  if (rpc === 'claim_reward_notifications') return Response.json([]);
  assert.equal(rpc, 'expire_shopping_credit');
  assert.deepEqual(JSON.parse(options.body), {});
  return Response.json({members:1, amount:300});
 }});
 assert.deepEqual(calls.sort(), ['claim_reward_notifications', 'expire_shopping_credit']);
 assert.deepEqual(result.shoppingCreditExpiration, {members:1, amount:300});
});
