const {test}=require('node:test');const assert=require('node:assert/strict');
const {resolveLineChannelId,resolveLineAppUrl}=require('../../api/_line-env');
const login=require('../../api/line-login');const callback=require('../../api/line-callback');
test('TEST LINE requires a separate channel and preserves HTTPS state cookie',()=>{
 const old={...process.env};try{
 process.env.ECLADO_ENV='test';delete process.env.LINE_LOGIN_CHANNEL_ID;
 assert.throws(()=>resolveLineChannelId());process.env.LINE_LOGIN_CHANNEL_ID='2010106039';assert.throws(()=>resolveLineChannelId());
 process.env.LINE_LOGIN_CHANNEL_ID='2999999999';process.env.PUBLIC_SITE_URL='https://callback.example.test';
 process.env.LINE_LOGIN_APP_URL='http://localhost:3000';
 assert.equal(resolveLineAppUrl(),'http://localhost:3000');
 const res={headers:{},setHeader(k,v){this.headers[k]=v},redirect(v){this.location=v}};
 login({method:'GET'},res);const u=new URL(res.location);
 assert.equal(u.searchParams.get('client_id'),'2999999999');assert.equal(u.searchParams.get('redirect_uri'),'https://callback.example.test/api/line-callback');
 assert.match(res.headers['Set-Cookie'],/HttpOnly; Secure; SameSite=Lax/);
 }finally{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
test('TEST LINE state failure returns locally and never queries production',async()=>{
 const old={...process.env},fetchBefore=global.fetch;try{
 Object.assign(process.env,{ECLADO_ENV:'test',LINE_LOGIN_CHANNEL_ID:'2999999999',LINE_LOGIN_APP_URL:'http://localhost:3000',PUBLIC_SITE_URL:'https://callback.example.test',SUPABASE_URL:'https://qqlgqasbmbicnmvnlqbr.supabase.co'});
 global.fetch=()=>{throw Error('No network allowed')};
 const res={setHeader(){},redirect(v){this.location=v}};
 await callback({query:{code:'code',state:'wrong'},headers:{cookie:'eclado_line_oauth_state=correct'}},res);
 assert.equal(res.location,'http://localhost:3000/login?error=invalid_state');
 }finally{global.fetch=fetchBefore;for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
for(const conflict of [false,true])test(`TEST verified LINE email ${conflict?'cannot replace another LINE binding':'reuses existing member without role/name mutation'}`,async()=>{
 const old={...process.env},fetchBefore=global.fetch,calls=[];try{
 Object.assign(process.env,{ECLADO_ENV:'test',LINE_LOGIN_CHANNEL_ID:'2999999999',LINE_LOGIN_CHANNEL_SECRET:'test-only',LINE_LOGIN_APP_URL:'http://localhost:3000',PUBLIC_SITE_URL:'https://callback.example.test',SUPABASE_URL:'https://qqlgqasbmbicnmvnlqbr.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-only'});
 global.fetch=async(url,options={})=>{
  url=String(url);calls.push({url,options});let data;
  if(url==='https://api.line.me/oauth2/v2.1/token')data={access_token:'line-test',id_token:'id-test'};
  else if(url==='https://api.line.me/v2/profile')data={userId:'U-test',displayName:'LINE Name'};
  else if(url==='https://api.line.me/oauth2/v2.1/verify'){assert.equal(new URLSearchParams(options.body).get('client_id'),'2999999999');data={sub:'U-test',email:'existing@example.test'};}
  else if(url.includes('/profiles?line_user_id='))data=[];
  else if(url.includes('/profiles?email='))data=[{id:'existing-id',email:'existing@example.test',name:'Original Name',line_user_id:conflict?'U-other':null}];
  else if(url.includes('/profiles?id=')){assert.deepEqual(JSON.parse(options.body),{line_user_id:'U-test'});data=[];}
  else if(url.includes('/auth/v1/admin/generate_link')){const body=JSON.parse(options.body);assert.equal(body.email,'existing@example.test');assert.equal(body.options.redirectTo,'http://localhost:3000/line-callback');data={action_link:'http://localhost:3000/line-callback#test'};}
  else throw Error('Unexpected request');
  if(url.includes('supabase.co'))assert.ok(url.startsWith('https://qqlgqasbmbicnmvnlqbr.supabase.co/'));
  return {ok:true,status:200,text:async()=>JSON.stringify(data)};
 };
 const res={setHeader(){},redirect(v){this.location=v}};
 await callback({query:{code:'code',state:'correct'},headers:{cookie:'eclado_line_oauth_state=correct'}},res);
 assert.equal(res.location,conflict?'http://localhost:3000/login?error=line_account_conflict':'http://localhost:3000/line-callback#test');
 assert.ok(!calls.some(x=>x.url.endsWith('/auth/v1/admin/users')));
 if(conflict)assert.ok(!calls.some(x=>x.options.method==='PATCH'));
 }finally{global.fetch=fetchBefore;for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
test('Approved shared LINE channel remains limited to localhost and TEST Supabase',()=>{
 const old={...process.env};try{
 Object.assign(process.env,{ECLADO_ENV:'test',LINE_LOGIN_CHANNEL_ID:'2010106039',LINE_TEST_USE_PRODUCTION_CHANNEL:'true',LINE_LOGIN_APP_URL:'http://localhost:3000',PUBLIC_SITE_URL:'https://cornmeal-disagree-pluck.ngrok-free.dev',SUPABASE_URL:'https://qqlgqasbmbicnmvnlqbr.supabase.co'});
 assert.equal(resolveLineChannelId(),'2010106039');
 process.env.SUPABASE_URL='https://production.example.test';assert.throws(()=>resolveLineChannelId());
 process.env.SUPABASE_URL='https://qqlgqasbmbicnmvnlqbr.supabase.co';process.env.LINE_LOGIN_APP_URL='https://ecladotaiwan.com';assert.throws(()=>resolveLineChannelId());
 }finally{for(const k of Object.keys(process.env))if(!(k in old))delete process.env[k];Object.assign(process.env,old)}
});
