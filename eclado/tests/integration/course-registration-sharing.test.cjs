const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const page = require('../../api/course-registration.js');
const id = '006110e8-f670-43fb-9886-b5b1410c00f4';
const course = { id, name: '金緞 <護理>', overview: '膚況評估 & 搭配', image_path: `${id}.webp`, slug: 'gold-care', zoom_url: 'PRIVATE_MEETING' };
const template = '<html><head><title>首頁</title><!--seo-head-start--><meta property="og:title" content="首頁"><!--seo-head-end--></head><body><div id="root"></div><script src="/assets/main.js"></script></body></html>';
function response() {
  return { headers: {}, code: 200, body: '', setHeader(k,v) { this.headers[k]=v; },
    status(code) { this.code=code; return this; }, send(body='') { this.body=body; return this; }, end(body='') { this.body=body; return this; } };
}
async function mocked(run, rows=[course], broken=false) {
  const previous=global.fetch, calls=[];
  global.fetch=async (url, options) => {
    calls.push(String(url));
    if (broken) throw Error('offline');
    if (String(url).endsWith('/rpc/resolve_course_slug')) return Response.json(id);
    if (String(url).endsWith('/rpc/get_published_courses')) {
      assert.deepEqual(JSON.parse(options.body), {p_id:id});
      return Response.json(rows);
    }
    assert.equal(String(url), 'https://ecladotaiwan.com/');
    return new Response(template);
  };
  try { await run(calls); } finally { global.fetch=previous; }
}

test('報名入口不需登入即可分享公開課名、概述與封面，識別碼及代稱皆保留報名網址與前台', async()=>{
  await mocked(async calls=>{
    for (const key of [id,course.slug]) {
      const res=response(); await page({method:'GET',query:{id:key},headers:{host:'attacker.test',cookie:'PRIVATE_MEMBER'}},res);
      assert.equal(res.code,200);
      assert.match(res.body,/og:title" content="金緞 &lt;護理&gt;｜課程報名 \| ECLADO"/);
      assert.match(res.body,/og:description" content="膚況評估 &amp; 搭配"/);
      assert.ok(res.body.includes(`og:url" content="https://ecladotaiwan.com/courses/${key}/register"`));
      assert.ok(res.body.includes(`og:image" content="https://ecladotaiwan.com/api/course-share-image?id=${id}"`));
      assert.match(res.body,/src="\/assets\/main.js"/);
      assert.match(res.body,/name="robots" content="noindex,nofollow,noarchive"/);
      assert.equal(res.headers['X-Robots-Tag'],'noindex, nofollow, noarchive');
      assert.equal(res.headers['Cache-Control'],'no-store');
      assert.equal(res.headers.Location,undefined);
      assert.equal((res.body.match(/property="og:title"/g)||[]).length,1);
      assert.doesNotMatch(res.body,/PRIVATE_MEETING|PRIVATE_MEMBER|attacker.test/);
    }
    assert.ok(calls.every(url=>url.endsWith('/rpc/get_published_courses')||url.endsWith('/rpc/resolve_course_slug')||url==='https://ecladotaiwan.com/'));
  });
});

test('未上架或無效課程不提供內容，讀取失敗回傳可重試狀態',async()=>{
  await mocked(async()=>{
    const res=response(); await page({method:'GET',query:{id}},res);
    assert.equal(res.code,404); assert.doesNotMatch(res.body,/金緞|og:image/);
  },[]);
  await mocked(async calls=>{
    for(const key of [undefined,'../../secret',[id,id]]) {
      const res=response(); await page({method:'GET',query:{id:key}},res); assert.equal(res.code,404);
    }
    assert.equal(calls.length,0);
  });
  await mocked(async()=>{
    const res=response(); await page({method:'GET',query:{id}},res);
    assert.equal(res.code,503); assert.equal(res.headers['Retry-After'],'60');
  },[],true);
});

test('HEAD 無內文，POST 不建立報名，無封面概述時仍有安全預設',async()=>{
  await mocked(async calls=>{
    const head=response(); await page({method:'HEAD',query:{id}},head); assert.equal(head.code,200); assert.equal(head.body,'');
    const count=calls.length, post=response(); await page({method:'POST',query:{id}},post); assert.equal(post.code,405); assert.equal(calls.length,count);
    const res=response(); await page({method:'GET',query:{id}},res);
    assert.match(res.body,/查看課程內容與上課資訊，登入會員完成報名及付款。/);
    assert.match(res.body,/og:image" content="https:\/\/ecladotaiwan.com\/assets\/images\/hero-cover.jpg/);
  },[{...course,overview:null,image_path:null}]);
});

test('隔離 Preview 使用自己的程式與 TEST 公開 RPC，禁止回退到正式庫',async()=>{
  const keys=['VERCEL_ENV','SUPABASE_URL','SUPABASE_ANON_KEY','PUBLIC_SITE_URL'];
  const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]])), read=fs.readFile;
  Object.assign(process.env,{VERCEL_ENV:'preview',SUPABASE_URL:'https://test.supabase.co',SUPABASE_ANON_KEY:'test-anon',PUBLIC_SITE_URL:'https://preview.example.test'});
  fs.readFile=async(filename)=>{assert.ok(filename.endsWith('/dist/index.html')); return template;};
  try {
    await mocked(async calls=>{
      const res=response(); await page({method:'GET',query:{id}},res); assert.equal(res.code,200);
      assert.ok(res.body.includes(`https://preview.example.test/courses/${id}/register`));
      assert.equal(calls.length,1); assert.match(calls[0],/^https:\/\/test.supabase.co\/rest\/v1\/rpc\/get_published_courses$/);
    });
    delete process.env.SUPABASE_URL;
    await mocked(async calls=>{
      const res=response(); await page({method:'GET',query:{id}},res); assert.equal(res.code,503); assert.equal(calls.length,0);
    });
  } finally { fs.readFile=read; for(const k of keys) {if(previous[k]===undefined)delete process.env[k]; else process.env[k]=previous[k];} }
});

test('Vercel 報名路由優先於詳情路由並包含前台 HTML',async()=>{
  const config=JSON.parse(await fs.readFile('vercel.json','utf8'));
  const index=config.rewrites.findIndex(r=>r.source==='/courses/:id/register');
  assert.ok(index<config.rewrites.findIndex(r=>r.source==='/courses/:id'));
  assert.equal(config.rewrites[index].destination,'/api/course-registration?id=:id');
  assert.equal(config.functions['api/course-registration.js'].includeFiles,'dist/index.html');
});
