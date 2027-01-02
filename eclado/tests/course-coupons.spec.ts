import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockEcladoApis } from './support/eclado-mocks';

const cid='cc000000-0000-4000-8000-000000000001',aid='cc000000-0000-4000-8000-000000000002',qid='cc000000-0000-4000-8000-000000000003';
const code='c'.repeat(32),orderId='cc000000-0000-4000-8000-000000000004';
const course={id:cid,course_id:cid,code,name:'護膚實作課程',description:'課程介紹',inviter_name:'April',price_twd:1200,
 starts_at:'2035-12-16T12:00:00Z',ends_at:'2035-12-16T14:00:00Z',payment_due_at:'2035-12-16T11:30:00Z',published:true};
const user={id:'coupon-test-user',email:'teacher@example.test',user_metadata:{name:'師資'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
const quote=(net=1000,original=1200)=>({original_twd:original,discount_twd:original-net,total_twd:net,coupon:{id:qid,name:'課程專屬優惠',code:'COURSE'},adjustments:[{activity_id:aid,name:'課程折抵',discount_twd:original-net}]});
async function image(page:any,testInfo:any,name:string){
 if(process.env.COURSE_COUPON_SCREENSHOTS!=='true')return;
 await mkdir('/tmp/eclado-course-coupon-ui',{recursive:true});
 await page.screenshot({path:`/tmp/eclado-course-coupon-ui/${testInfo.project.name}-${name}.png`,fullPage:true});
}

for(const free of [false,true])test(`邀請學生優惠碼：${free?'全額折抵直接報名不進銀行':'部分折抵與回饋顯示折後金額'}`,async({page},testInfo)=>{
 await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:course}));
 const pricing=quote(free?0:1000);let bank=0,registered=0;
 await page.route('**/api/courses/invitations/quote',r=>{expect(r.request().postDataJSON()).toMatchObject({code,couponCode:'COURSE',email:'student@example.test'});return r.fulfill({json:{quote:pricing}});});
 await page.route('**/api/courses/invitations/register',r=>{
  expect(r.request().postDataJSON()).toMatchObject({couponCode:'COURSE',expectedTotal:pricing.total_twd,name:'學生甲',email:'student@example.test'});registered++;
  return r.fulfill({json:{guest:true,draft:{id:orderId,course_id:cid,...pricing,status:free?'free':'pending',full_discount:free,total_twd:pricing.total_twd,payment_due_at:course.payment_due_at}}});
 });
 await page.route('**/api/courses/invitations/draft/start',r=>{bank++;return r.fulfill({json:{paymentMethod:'card',paymentLink:'https://bank.example.test/pay'}});});
 await page.route('https://bank.example.test/pay',r=>r.fulfill({body:'Isolated bank page'}));
 await page.goto('/course-invitation?invite='+code);
 await page.getByLabel('上課姓名',{exact:true}).fill('學生甲');await page.getByLabel('Email',{exact:true}).fill('student@example.test');
 await page.getByLabel('優惠碼（選填）',{exact:true}).fill('course');await page.getByRole('button',{name:'套用',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'課程專屬優惠'})).toBeVisible();
 await expect(page.getByText(free?'本次全額折抵，無購物金回饋。':'預計回饋 NT$ 1,000 購物金，課程結束後發放至報名會員本人帳戶。',{exact:true})).toBeVisible();
 await image(page,testInfo,free?'guest-full-before':'guest-partial');
 await page.getByRole('checkbox',{name:/我已確認 Email 正確/}).check();
 await page.getByRole('button',{name:free?'確認報名':'報名並前往付款',exact:true}).click();
 if(free){
  await expect(page.getByText('全額折抵 · NT$ 0',{exact:true})).toBeVisible();
  await expect(page.getByText(/報名已完成，請至報名信箱查收會員啟用信/)).toBeVisible();
  await expect(page.getByRole('button',{name:'繼續付款',exact:true})).toHaveCount(0);
  expect(bank).toBe(0);await image(page,testInfo,'guest-full-complete');
 }else{await expect(page).toHaveURL('https://bank.example.test/pay');expect(bank).toBe(1);}
 expect(registered).toBe(1);
});

test('修改 Email 清除舊報價，未重新套用不得送出；移除優惠恢復原價',async({page})=>{
 await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:course}));
 await page.route('**/api/courses/invitations/quote',r=>r.fulfill({json:{quote:quote()}}));
 let registered=0;await page.route('**/api/courses/invitations/register',r=>{registered++;return r.fulfill({status:500});});
 await page.goto('/course-invitation?invite='+code);await page.getByLabel('上課姓名',{exact:true}).fill('學生甲');await page.getByLabel('Email',{exact:true}).fill('student@example.test');
 await page.getByLabel('優惠碼（選填）').fill('COURSE');await page.getByRole('button',{name:'套用',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'已套用'})).toBeVisible();
 await page.getByLabel('Email',{exact:true}).fill('another@example.test');
 await page.getByRole('checkbox',{name:/我已確認 Email 正確/}).check();
 await page.getByRole('button',{name:'報名並前往付款'}).click();
 await expect(page.getByRole('alert')).toContainText('請先套用優惠碼');expect(registered).toBe(0);
 await page.getByLabel('優惠碼（選填）').fill('COURSE');await page.getByRole('button',{name:'套用',exact:true}).click();
 await page.getByRole('button',{name:'移除',exact:true}).click();
 await expect(page.getByLabel('優惠碼（選填）')).toHaveValue('');await expect(page.locator('.course-registration-total strong')).toHaveText('NT$ 1,200');
});

test('師資增加名額時忽略遲到的舊報價，已輸入姓名與免費選項不消失',async({page})=>{
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'師資',role:'instructor'}]});
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[course]}));
 await page.route('**/rest/v1/rpc/get_my_course_orders',r=>r.fulfill({json:{orders:[]}}));
 await page.route('**/rest/v1/rpc/get_my_course_students',r=>r.fulfill({json:[]}));
 let finish:()=>void=()=>{};let requested=false;
 await page.route('**/rest/v1/rpc/quote_course_coupon',async r=>{requested=true;await new Promise<void>(done=>{finish=done;});return r.fulfill({json:quote()});});
 await page.goto('/courses/'+cid+'/register');await page.getByRole('checkbox',{name:'我本人也要報名（免費）'}).check();
 await page.getByRole('button',{name:'新增參加者'}).click();await page.getByRole('group',{name:'參加者 1'}).getByLabel('上課姓名').fill('保留學生甲');
 await page.getByLabel('優惠碼（選填）').fill('COURSE');await page.getByRole('button',{name:'套用',exact:true}).click();
 await expect.poll(()=>requested).toBe(true);
 await page.getByRole('button',{name:'新增參加者'}).click();await page.getByRole('group',{name:'參加者 2'}).getByLabel('上課姓名').fill('保留學生乙');
 finish();await expect(page.locator('.course-registration-total strong')).toHaveText('NT$ 2,400');
 await expect(page.getByRole('status').filter({hasText:'已套用'})).toHaveCount(0);
 await expect(page.getByRole('checkbox',{name:'我本人也要報名（免費）'})).toBeChecked();
 await expect(page.getByRole('group',{name:'參加者 1'}).getByLabel('上課姓名')).toHaveValue('保留學生甲');
});

test('後台維持先建課程活動再綁優惠券的操作，商品設定保持獨立',async({page},testInfo)=>{
 const activities:any[]=[],coupons:any[]=[];
 await mockEcladoApis(page,{signInUser:user,adminAccess:true,backofficeAccess:{role:'admin',permissions:['promotions.manage','courses.manage','orders.read']}});
 await page.route('**/rest/v1/rpc/get_admin_course_discounts',r=>r.fulfill({json:{activities,coupons,courses:[course]}}));
 await page.route('**/rest/v1/rpc/save_course_discount_activity',r=>{const p=r.request().postDataJSON().p_payload;expect(p).toMatchObject({name:'課程九折活動',benefit_type:'percentage_discount',discount_rate:0.9,course_ids:[cid]});activities.push({...p,id:aid,activation_type:'coupon_only',domain:'course'});return r.fulfill({json:aid});});
 await page.route('**/rest/v1/rpc/save_course_discount_coupon',r=>{const p=r.request().postDataJSON().p_payload;expect(p).toMatchObject({name:'課程分享券',code:'CLASS10',promotion_ids:[aid]});coupons.push({...p,id:qid,domain:'course'});return r.fulfill({json:qid});});
 await page.goto('/admin');await page.locator('input[type=email]').fill(user.email);await page.locator('input[type=password]').fill('local-password');await page.getByRole('button',{name:'進入後台'}).click();
 if((page.viewportSize()?.width||0)<=900)await page.getByRole('button',{name:'開啟選單'}).click();
 await page.locator('.app-sidebar button:not(.sidebar-star)').filter({hasText:/^活動管理$/}).click();
 await page.getByRole('button',{name:'+ 新增優惠活動'}).click();await page.getByLabel('用途',{exact:true}).selectOption('course');
 await page.getByLabel('活動名稱',{exact:true}).fill('課程九折活動');await page.getByRole('checkbox',{name:'護膚實作課程',exact:true}).check();
 await image(page,testInfo,'admin-activity');await page.getByRole('button',{name:'建立活動',exact:true}).click();
 await expect(page.getByRole('group',{name:'課程九折活動',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'優惠券方案',exact:true}).click();await page.getByRole('button',{name:'+ 新增優惠券'}).click();
 await page.getByLabel('用途',{exact:true}).selectOption('course');await page.getByLabel('優惠券名稱 *',{exact:true}).fill('課程分享券');await page.getByLabel('優惠碼 *',{exact:true}).fill('CLASS10');
 await page.getByRole('checkbox',{name:/課程九折活動/}).check();await expect(page.getByText('與自動活動疊加',{exact:true})).toHaveCount(0);
 await image(page,testInfo,'admin-coupon');await page.getByRole('button',{name:'建立優惠券',exact:true}).click();
 await expect(page.getByText(/課程專用優惠券/)).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('會員全額折抵直接成立報名，不呼叫銀行付款',async({page},testInfo)=>{
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'美容師',role:'pro'}]});
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[course]}));
 await page.route('**/rest/v1/rpc/get_my_course_orders',r=>r.fulfill({json:{orders:[]}}));
 await page.route('**/rest/v1/rpc/quote_course_coupon',r=>r.fulfill({json:quote(0)}));
 let registered=0,bank=0;
 await page.route('**/rest/v1/rpc/create_course_registration_with_coupon',r=>{
  expect(r.request().postDataJSON()).toMatchObject({p_self:true,p_coupon_code:'COURSE',p_expected_total:0,p_expected_price:1200});registered++;
  return r.fulfill({json:{id:orderId,course_id:cid,course_name:course.name,status:'free',full_discount:true,total_twd:0,discount_twd:1200,original_twd:1200,coupon:quote(0).coupon,registrations:[{id:'member-seat',name:'美容師',kind:'pro_self',status:'active'}]}});
 });
 await page.route('**/api/courses/payment/start',r=>{bank++;return r.fulfill({status:500});});
 await page.goto('/courses/'+cid+'/register');await page.getByLabel('優惠碼（選填）').fill('COURSE');await page.getByRole('button',{name:'套用',exact:true}).click();
 await expect(page.getByText('本次全額折抵，無購物金回饋。',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'確認報名',exact:true}).click();
 await expect(page.getByText('您的報名已成立，本次使用優惠碼全額折抵。',{exact:true})).toBeVisible();expect(registered).toBe(1);expect(bank).toBe(0);
 await image(page,testInfo,'member-full-complete');
});

test('後台付款狀態顯示入帳方式，並保留全額折抵與免費權益',async({page},testInfo)=>{
 await mockEcladoApis(page,{signInUser:user,adminAccess:true,backofficeAccess:{role:'admin',permissions:['courses.manage','orders.read']}});
 const rows=[{id:'coupon',name:'折抵學生',kind:'invited_self',status:'active',payer_name:'折抵學生',order_id:orderId,order_total_twd:0,payment_status:'free',full_discount:true,original_twd:1200,discount_twd:1200,coupon:quote(0).coupon,net_amount_twd:0},
  {id:'teacher',name:'師資本人',kind:'instructor_self',status:'active',payer_name:'師資本人',order_id:'teacher-order',order_total_twd:0,payment_status:'free'},
  {id:'benefit',name:'師資學生',kind:'delegated',benefit_free:true,status:'active',payer_name:'師資本人',order_id:'teacher-order',order_total_twd:0,payment_status:'free'},
  {id:'distributor',name:'經銷商本人',kind:'instructor_self',payer_role:'distributor',status:'active',payer_name:'經銷商本人',order_id:'distributor-order',order_total_twd:0,payment_status:'free'},
  {id:'legacy',name:'舊付款紀錄',kind:'pro_self',status:'active',payer_name:'舊付款紀錄',order_id:'legacy-order',order_total_twd:1200,payment_status:'paid'},
  {id:'pending',name:'尚待付款',kind:'pro_self',status:'pending',payer_name:'尚待付款',order_id:'pending-order',order_total_twd:1200,payment_status:'pending'},
  ...[['atm','虛擬帳號匯款'],['card','信用卡'],['apple','Apple Pay'],['google','Google Pay']].map(([method,label])=>({
    id:method,name:`${label}學員`,kind:'pro_self',status:'active',payer_name:`${label}學員`,
    order_id:`${method}-order`,order_total_twd:1200,payment_status:'paid',paid_payment_method:method,
  }))];
 await page.route('**/rest/v1/rpc/get_admin_courses',r=>r.fulfill({json:[{...course,version:1}]}));
 await page.route('**/rest/v1/rpc/get_admin_course_roster',r=>r.fulfill({json:{registrations:rows,cases:[]}}));
 await page.route('**/rest/v1/rpc/get_admin_course_income',r=>r.fulfill({json:{paid_orders:0,paid_twd:0,review_twd:0,refund_twd:0,net_twd:0}}));
 await page.goto('/admin');await page.locator('input[type=email]').fill(user.email);await page.locator('input[type=password]').fill('local-password');await page.getByRole('button',{name:'進入後台'}).click();
 if((page.viewportSize()?.width||0)<=900)await page.getByRole('button',{name:'開啟選單'}).click();
 await page.locator('.app-sidebar button:not(.sidebar-star)').filter({hasText:/^課程管理$/}).click();
 await page.getByRole('button',{name:'查看 護膚實作課程 報名名單'}).click();
 const paymentStatus=(name:string)=>page.getByRole('row')
  .filter({has:page.locator('[data-label="參加者"] strong').filter({hasText:name})})
  .locator('[data-label="付款狀態"]');
 await expect(paymentStatus('折抵學生')).toHaveText('全額折抵');
 await expect(paymentStatus('師資本人')).toHaveText('師資免費報名');
 await expect(paymentStatus('經銷商本人')).toHaveText('經銷商免費報名');
 await expect(paymentStatus('舊付款紀錄')).toHaveText('已付款');
 await expect(paymentStatus('尚待付款')).toHaveText('待付款');
 for(const label of ['虛擬帳號匯款','信用卡','Apple Pay','Google Pay']){
  const badge=paymentStatus(`${label}學員`).locator('.procurement-status');
  await expect(badge).toHaveText(`${label}已付款`);
  await expect(badge).toHaveClass(/status-received/);
  expect(await badge.evaluate(element=>element.getBoundingClientRect().right<=element.parentElement!.getBoundingClientRect().right)).toBe(true);
 }
 await expect(page.getByRole('row',{name:/折抵學生/})).toContainText('此名額實付 NT$ 0');
 await image(page,testInfo,'admin-roster');
 await page.getByLabel('付款狀態篩選').selectOption('coupon_full');await expect(page.getByRole('row',{name:/師資本人/})).toHaveCount(0);
 await page.getByLabel('付款狀態篩選').selectOption('free');await expect(page.getByRole('row',{name:/折抵學生/})).toHaveCount(0);
 await expect(page.getByRole('row',{name:/師資學生/})).toContainText('師資權益免費報名');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
