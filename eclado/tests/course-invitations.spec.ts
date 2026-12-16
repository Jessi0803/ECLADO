import {test,expect} from '@playwright/test';
import {mockEcladoApis} from './support/eclado-mocks';
const code='a'.repeat(32),cid='10000000-0000-4000-8000-000000000001',oid='10000000-0000-4000-8000-000000000002';
const invite={code,course_id:cid,name:'邀請護膚課程',inviter_name:'April',starts_at:'2035-12-10T12:00:00Z',ends_at:'2035-12-10T14:00:00Z',payment_due_at:'2035-12-10T11:30:00Z',price_twd:1200};
for(const method of ['card','atm'])test(`訪客姓名信箱報名與${method}付款，不建立登入工作階段`,async({page})=>{
 await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:invite}));
 let registrations=0;
 await page.route('**/api/courses/invitations/register',r=>{const p=r.request().postDataJSON();expect(p).toMatchObject({code,name:'王同學',email:'student@example.test'});expect(p.guestToken).toMatch(/^[a-f0-9]{64}$/);expect(p.requestId).toMatch(/^[a-f0-9-]{36}$/);registrations++;return r.fulfill({json:{guest:true,order:{id:oid,status:'pending',course_id:cid,total_twd:1200,payment_due_at:invite.payment_due_at,registrations:[]}}});});
 await page.route('**/api/courses/payment/start',r=>{expect(r.request().headers()['x-course-guest-token']).toMatch(/^[a-f0-9]{64}$/);expect(r.request().headers().authorization).toBeUndefined();return r.fulfill({json:method==='atm'?{paymentMethod:'atm',atmAccount:'12345678901234',atmDueAt:invite.payment_due_at}:{paymentMethod:'card',paymentLink:'https://sandbox-bank.example.test/pay'}});});
 await page.route('https://sandbox-bank.example.test/pay',r=>r.fulfill({body:'Sandbox payment'}));
 await page.goto('/course-invitation?invite='+code);
 await page.getByLabel('上課姓名',{exact:true}).fill('王同學');await page.getByLabel('Email',{exact:true}).fill('student@example.test');
 await page.getByRole('checkbox',{name:'我已確認 Email 正確，可收取付款通知與會員啟用信。'}).check();
 await expect(page.getByLabel('密碼',{exact:true})).toHaveCount(0);
 if(method==='atm')await page.getByRole('button',{name:/虛擬帳號匯款/}).click();
 await page.getByRole('button',{name:method==='atm'?'報名並取得虛擬帳號':'報名並前往付款',exact:true}).click();
 if(method==='card')await expect(page).toHaveURL('https://sandbox-bank.example.test/pay');else await expect(page.getByText('虛擬帳號：12345678901234')).toBeVisible();
 expect(registrations).toBe(1);
});
test('無效邀請不顯示報名表單',async({page})=>{await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:null}));await page.goto('/course-invitation?invite='+code);await expect(page.getByText('邀請連結已失效，請向邀請人索取有效連結。')).toBeVisible();await expect(page.getByLabel('Email',{exact:true})).toHaveCount(0);});
test('會員登入返回路徑保留邀請碼',async({page})=>{await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:invite}));await page.goto('/course-invitation?invite='+code);await page.getByRole('link',{name:'已有會員？登入後報名 →'}).click();await expect(page).toHaveURL('/login?next='+encodeURIComponent('/course-invitation?invite='+code));await expect(page.getByRole('button',{name:'登入',exact:true}).last()).toBeVisible();});

for(const type of ['magiclink','signup'])test(`付款啟用信 ${type} 登入後返回課程且保留原會員`,async({page})=>{
 const user={id:'10000000-0000-4000-8000-000000000004',email:'existing@example.test',user_metadata:{name:'原會員'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'原會員',role:'consumer'}]});
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[{...invite,id:cid}]}));
 await page.route('**/rest/v1/rpc/get_my_course_orders',r=>r.fulfill({json:{orders:[{id:oid,course_name:invite.name,course_id:cid,status:'paid',total_twd:1200,registrations:[{id:'seat',kind:'invited_self',status:'active',name:'原會員'}]}]}}));
 await page.goto('/login?course_activation='+cid+'#access_token=activation-test&refresh_token=activation-refresh&token_type=bearer&expires_in=3600&type='+type);
 await expect(page).toHaveURL('/courses/'+cid+'/register');await expect(page.getByText('原會員 · 已報名')).toBeVisible();
 await expect(page.getByRole('button',{name:'前往付款',exact:true})).toHaveCount(0);
});
for(const already of [false,true])test(`已登入的一般會員 ${already?'已報名不重複付款':'沿用原帳號報名'}`,async({page})=>{
 const user={id:'10000000-0000-4000-8000-000000000005',email:'existing@example.test',user_metadata:{name:'原會員'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'原會員',role:'consumer'}]});
 await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:invite}));
 await page.route('**/rest/v1/rpc/get_my_course_orders',r=>r.fulfill({json:{orders:already?[{id:oid,registrations:[{kind:'invited_self',status:'pending'}]}]:[]}}));
 await page.route('**/api/courses/invitations/register',r=>{const data=r.request().postDataJSON();expect(data.email).toBeUndefined();expect(r.request().headers().authorization).toMatch(/^Bearer /);return r.fulfill({json:{guest:false,order:{id:oid,status:'pending',total_twd:1200,registrations:[],payment_due_at:invite.payment_due_at}}});});
 await page.route('**/api/courses/payment/start',r=>r.fulfill({json:{paymentLink:'https://sandbox-bank.example.test/pay'}}));await page.route('https://sandbox-bank.example.test/pay',r=>r.fulfill({body:'Sandbox'}));
 await page.addInitScript(id=>localStorage.setItem('eclado_pro_banner_'+id,'1'),user.id);
 await page.goto('/course-invitation?invite='+code);
 if(already){await expect(page.getByText('您已報名此課程',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'報名並前往付款'})).toHaveCount(0);}
 else{await expect(page.getByLabel('上課姓名',{exact:true})).toHaveValue('原會員');await expect(page.getByLabel('Email',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'報名並前往付款',exact:true}).click();await expect(page).toHaveURL('https://sandbox-bank.example.test/pay');}
});

for(const role of ['instructor','staff','distributor'])test(`${role} 可取得專屬連結並展開本人邀請紀錄`,async({page})=>{
 const user={id:'inviter-test',email:'inviter@example.test',user_metadata:{name:'邀請人'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'邀請人',role}]});
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[{...invite,id:cid,description:'課程介紹'}]}));
 await page.route('**/rest/v1/rpc/get_or_create_course_invitation',r=>{
  expect(r.request().postDataJSON()).toEqual({p_course_id:cid});
  return r.fulfill({json:{code,course_id:cid}});
 });
 let calls=0;
 await page.route('**/rest/v1/rpc/get_my_course_invitation_records',r=>{
  expect(r.request().postDataJSON()).toEqual({p_course_id:cid,p_offset:0});calls++;
  return r.fulfill({json:{rows:[{name:'邀請學生',registered_at:'2026-12-07T03:00:00Z',payment_status:'paid'}],total:1}});
 });
 await page.goto('/courses/'+cid);
 await page.getByRole('button',{name:'取得專屬報名連結',exact:true}).click();
 await expect(page.getByLabel('專屬報名連結')).toHaveValue(new URL('/course-invitation?invite='+code,page.url()).href);
 await page.getByRole('button',{name:'查看邀請報名紀錄',exact:true}).click();
 const records=page.getByRole('region',{name:'我的邀請報名紀錄'});
 await expect(records.getByText('邀請學生',{exact:true})).toBeVisible();
 await expect(records.getByText('付款狀態：已付款',{exact:true})).toBeVisible();
 await expect(records.getByText(/2026\/12\/7 11:00:00/)).toBeVisible();
 await expect(records.getByRole('button',{name:/取消|修改|編輯/})).toHaveCount(0);
 await expect(records.getByText(/@/)).toHaveCount(0);
 await page.getByRole('button',{name:'查看邀請報名紀錄（1 人）',exact:true}).click();
 await expect(records).toHaveCount(0);expect(calls).toBe(1);
});

test('邀請紀錄可顯示空名單並在錯誤後重試',async({page})=>{
 const user={id:'inviter-test',email:'inviter@example.test',user_metadata:{name:'邀請人'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'邀請人',role:'staff'}]});
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[{...invite,id:cid,description:'課程介紹'}]}));
 let count=0;await page.route('**/rest/v1/rpc/get_my_course_invitation_records',r=>++count===1?r.fulfill({status:503,json:{message:'Unavailable'}}):r.fulfill({json:{rows:[],total:0}}));
 await page.goto('/courses/'+cid);await page.getByRole('button',{name:'查看邀請報名紀錄',exact:true}).click();
 const records=page.getByRole('region',{name:'我的邀請報名紀錄'});await expect(records.getByRole('alert')).toBeVisible();
 await records.getByRole('button',{name:'重新整理',exact:true}).click();await expect(records.getByText('目前尚無邀請報名紀錄。')).toBeVisible();
});
