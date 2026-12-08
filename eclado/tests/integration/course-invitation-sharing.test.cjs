const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const page = require('../../api/course-invitation.js');

const code = 'a'.repeat(32), id = '006110e8-f670-43fb-9886-b5b1410c00f4';
const course = { id, name: '敏感肌 <護理> 課程', overview: '膚況分析 & 成分搭配',
  image_path: `${id}.webp`, slug: 'sensitive-skin-care', zoom_url: 'PRIVATE_CLASS_URL' };
const template = '<html><head><title>首頁</title><!--seo-head-start--><meta property="og:title" content="首頁"><meta property="og:image" content="old.jpg"><!--seo-head-end--></head><body><div id="root"></div><script src="/assets/main.js"></script></body></html>';
function response() {
  return { headers: {}, code: 200, body: '', setHeader(k,v) { this.headers[k]=v; },
    status(code) { this.code=code;return this; }, send(body='') { this.body=body;return this; },
    end(body='') { this.body=body;return this; } };
}
async function mocked(run, { invitation = { course_id:id, inviter_name:'PRIVATE_INVITER' }, rows = [course], broken = false } = {}) {
  const previous = global.fetch, calls = [];
  global.fetch = async (url,options) => {
    calls.push({url:String(url),options});
    if(broken) throw Error('Offline');
    if(String(url).endsWith('/rpc/get_course_invitation')) {
      assert.deepEqual(JSON.parse(options.body),{p_code:code});
      return new Response(JSON.stringify(invitation));
    }
    if(String(url).endsWith('/rpc/get_published_courses')) {
      assert.deepEqual(JSON.parse(options.body),{p_id:id});
      return new Response(JSON.stringify(rows));
    }
    assert.equal(String(url),'https://ecladotaiwan.com/');
    assert.equal(options.redirect,'error');
    return new Response(template);
  };
  try { await run(calls); } finally { global.fetch=previous; }
}

test('邀請初始 HTML 使用課名、概述、封面，卡片網址保留原邀請來源',async()=>{
  await mocked(async calls=>{
    const res=response();await page({method:'GET',query:{invite:code},headers:{host:'attacker.test'}},res);
    assert.equal(res.code,200);
    assert.match(res.body,/og:title" content="敏感肌 &lt;護理&gt; 課程 \| ECLADO/);
    assert.match(res.body,/og:description" content="膚況分析 &amp; 成分搭配/);
    assert.match(res.body,new RegExp(`og:image" content="https://ecladotaiwan.com/api/course-share-image\\?id=${id}`));
    assert.match(res.body,new RegExp(`og:url" content="https://ecladotaiwan.com/course-invitation\\?invite=${code}`));
    assert.match(res.body,new RegExp(`canonical" href="https://ecladotaiwan.com/course-invitation\\?invite=${code}`));
    assert.equal((res.body.match(/property="og:title"/g)||[]).length,1);
    assert.equal((res.body.match(/property="og:image"/g)||[]).length,1);
    assert.match(res.body,/src="\/assets\/main.js"/);
    assert.doesNotMatch(res.body,/PRIVATE_CLASS_URL|PRIVATE_INVITER|attacker.test/);
    assert.equal(res.headers['X-Robots-Tag'],'noindex, nofollow, noarchive');
    assert.match(res.body,/name="robots" content="noindex,nofollow,noarchive"/);
    assert.equal(res.headers['Cache-Control'],'no-store');
    assert.equal(calls.length,3);
  });
});

test('未填概述時使用簡短報名引導，無封面沿用品牌預設圖',async()=>{
  await mocked(async()=>{
    const res=response();await page({method:'GET',query:{invite:code}},res);
    assert.match(res.body,/查看課程內容與上課資訊，透過專屬邀請連結完成報名。/);
    assert.match(res.body,/og:image" content="https:\/\/ecladotaiwan.com\/assets\/images\/hero-cover.jpg/);
  },{rows:[{...course,overview:' ',image_path:null}]});
});

test('停用邀請、不合資格邀請來源或未上架課程不洩露課程分享資訊',async()=>{
  for(const fixture of [{invitation:null},{rows:[]}]) await mocked(async calls=>{
    const res=response();await page({method:'GET',query:{invite:code}},res);
    assert.equal(res.code,404);
    assert.doesNotMatch(res.body,/敏感肌|PRIVATE_CLASS_URL|PRIVATE_INVITER|og:image/);
    assert.equal(res.headers['Cache-Control'],'no-store');
    assert.equal(calls.length,fixture.invitation===null?1:2);
  },fixture);
});

test('缺少、重複或非預期邀請參數不發出資料庫請求',async()=>{
  await mocked(async calls=>{
    for(const invite of [undefined,'../../secret',[code,code],code+'extra']) {
      const res=response();await page({method:'GET',query:{invite}},res);assert.equal(res.code,404);
    }
    assert.equal(calls.length,0);
  });
});

test('HEAD 不回傳內文，POST 不進行任何報名操作，故障回傳可重試 503',async()=>{
  await mocked(async calls=>{
    const res=response();await page({method:'HEAD',query:{invite:code}},res);assert.equal(res.code,200);assert.equal(res.body,'');
    const count=calls.length,post=response();await page({method:'POST',query:{invite:code}},post);assert.equal(post.code,405);assert.equal(calls.length,count);
  });
  await mocked(async()=>{
    const res=response();await page({method:'GET',query:{invite:code}},res);assert.equal(res.code,503);assert.equal(res.headers['Retry-After'],'60');
  },{broken:true});
});

test('邀請路由接分享 HTML，報名及付款仍由原本前台處理',()=>{
  const config=JSON.parse(readFileSync('vercel.json','utf8'));
  assert.equal(config.rewrites.find(r=>r.source==='/course-invitation').destination,'/api/course-invitation');
  assert.equal(config.functions['api/course-invitation.js'].includeFiles,'dist/index.html');
  assert.equal(config.rewrites.find(r=>r.source==='/courses/:id/register').destination,'/api/course-registration?id=:id');
});

test('未設定 TEST 的 Preview 不得連線正式庫',async()=>{
  const previous=process.env.VERCEL_ENV;process.env.VERCEL_ENV='preview';
  try { await mocked(async calls=>{
    const res=response();await page({method:'GET',query:{invite:code}},res);assert.equal(res.code,503);assert.equal(calls.length,0);
  }); } finally { if(previous===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=previous; }
});
