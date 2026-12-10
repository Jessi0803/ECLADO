import {test,expect} from '@playwright/test';
import {mockEcladoApis} from './support/eclado-mocks';
const code='e'.repeat(32),token='b'.repeat(64),cid='90000000-0000-4000-8000-000000000001',id='90000000-0000-4000-8000-000000000002';
const course={code,course_id:cid,name:'付款後成立報名測試',inviter_name:'April',starts_at:'2035-12-10T12:00:00Z',ends_at:'2035-12-10T14:00:00Z',payment_due_at:'2035-12-10T11:30:00Z',price_twd:1200};
const draft={id,course_id:cid,course_name:course.name,flow:'guest_draft',status:'pending',total_twd:1200,payment_due_at:course.payment_due_at};
async function setup(page:any) {
 await mockEcladoApis(page);await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:course}));
}
async function fill(page:any) {
 await page.getByLabel('上課姓名',{exact:true}).fill('測試學生');await page.getByLabel('Email',{exact:true}).fill('new-student@example.test');
}
for(const method of ['atm','card','apple','google'])test(`Email 付款暫存 ${method}：驗證信箱確認、付款前不顯示已報名`,async({page})=>{
 await setup(page);let creates=0;
 const price = method === 'atm' ? 40000 : course.price_twd;
 await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:{...course,price_twd:price}}));
 await page.route('**/api/courses/invitations/register',r=>{expect(r.request().postDataJSON().guestPaymentFlow).toBe('draft-v1');creates++;return r.fulfill({json:{guest:true,draft:{...draft,total_twd:price}}});});
 await page.route('**/api/courses/invitations/draft/start',r=>{
  expect(r.request().headers()['x-course-guest-token']).toMatch(/^[a-f0-9]{64}$/);expect(r.request().postDataJSON()).toEqual({draftId:id,paymentMethod:method});
  return r.fulfill({json:method==='atm'?{paymentMethod:'atm',atmAccount:'12345678901234',atmDueAt:course.payment_due_at}:{paymentMethod:method,paymentLink:'https://sandbox-bank.example.test/guest'}});
 });
 await page.route('https://sandbox-bank.example.test/guest',r=>r.fulfill({body:'Sandbox only'}));
 await page.goto('/course-invitation?invite='+code);await fill(page);
 const labels={atm:/虛擬帳號匯款/,card:/^信用卡/,apple:/Apple Pay/,google:/Google Pay/};
 await page.getByRole('button',{name:labels[method as keyof typeof labels]}).click();
 await page.getByRole('button',{name:method==='atm'?'報名並取得虛擬帳號':'報名並前往付款',exact:true}).click();expect(creates).toBe(0);
 await page.getByRole('checkbox',{name:/我已確認 Email 正確/}).check();
 await page.getByRole('button',{name:method==='atm'?'報名並取得虛擬帳號':'報名並前往付款',exact:true}).click();
 if(method==='atm'){
  await expect(page.getByRole('heading',{name:'您的課程付款申請',exact:true})).toBeVisible();
  await expect(page.getByText('付款申請已保留，完成付款後才成立課程報名。')).toBeVisible();
  await expect(page.getByText('虛擬帳號：12345678901234')).toBeVisible();
  await expect(page.getByText(/NT\$ 40,000/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 }else await expect(page).toHaveURL('https://sandbox-bank.example.test/guest');
 expect(creates).toBe(1);
});

test('重新填相同信箱只顯示續付通知，不顯示他人的原付款資訊或再次啟動銀行',async({page})=>{
 await setup(page);let payments=0;
 await page.route('**/api/courses/invitations/register',r=>r.fulfill({status:202,json:{guest:true,recovery_required:true}}));
 await page.route('**/api/courses/invitations/draft/start',r=>{payments++;return r.fulfill({status:500});});
 await page.goto('/course-invitation?invite='+code);await fill(page);await page.getByRole('checkbox',{name:/我已確認 Email 正確/}).check();
 await page.getByRole('button',{name:'報名並前往付款',exact:true}).click();
 await expect(page.getByRole('heading',{name:'找回付款資料'})).toBeVisible();await expect(page.getByRole('main').getByRole('status')).toContainText('若此信箱有本課程的付款資料');
 await expect(page.getByText(/虛擬帳號：/)).toHaveCount(0);expect(payments).toBe(0);
});

for(const published of [true,false])test(`續付信需主動點擊才兌換；${published?'一般邀請':'已停用邀請仍可查看已收款結果'}`,async({page})=>{
 await setup(page);let exchanges=0;
 if(!published)await page.route('**/rest/v1/rpc/get_course_invitation',r=>r.fulfill({json:null}));
 await page.route('**/api/courses/invitations/resume/exchange',r=>{exchanges++;expect(r.request().postDataJSON()).toEqual({token});return r.fulfill({json:{kind:'draft',target:draft,course,code,guestToken:'c'.repeat(64)}});});
 await page.route('**/api/courses/invitations/draft/status',r=>{expect(r.request().headers()['x-course-guest-token']).toBe('c'.repeat(64));return r.fulfill({json:{draft:{...draft,status:'paid'}}});});
 await page.goto('/course-invitation?invite='+code+'#resume='+token);
 await expect(page.getByRole('button',{name:'開啟付款資料',exact:true})).toBeVisible();expect(exchanges).toBe(0);
 await page.getByRole('button',{name:'開啟付款資料',exact:true}).click();
 await expect(page).toHaveURL('/course-invitation?invite='+code);await expect(page.getByText(/付款已完成，請至報名信箱查收/)).toBeVisible();
 expect(exchanges).toBe(1);await expect(page.getByRole('button',{name:'繼續付款',exact:true})).toHaveCount(0);
});

for(const recovery of [false,true])test(`同頁${recovery?'找回付款':'報名表單'}開啟信件時顯示續付入口並原地恢復原紀錄`,async({page})=>{
 await setup(page);let exchanges=0;
 await page.route('**/api/courses/invitations/resume/exchange',r=>{exchanges++;return r.fulfill({json:{kind:'draft',target:{...draft,status:'paid'},course,code,guestToken:'c'.repeat(64)}});});
 await page.route('**/api/courses/invitations/draft/status',r=>r.fulfill({json:{draft:{...draft,status:'paid'}}}));
 await page.goto('/course-invitation?invite='+code);
 await expect(page.getByLabel('上課姓名',{exact:true})).toBeVisible();
 if(recovery){await page.getByRole('button',{name:'找回付款資料 →',exact:true}).click();await expect(page.getByRole('heading',{name:'找回付款資料'})).toBeVisible();}
 await page.goto('/course-invitation?invite='+code+'#resume='+token);
 await expect(page.getByRole('button',{name:'開啟付款資料',exact:true})).toBeVisible();expect(exchanges).toBe(0);
 await expect(page.getByRole('heading',{name:'找回付款資料'})).toHaveCount(0);
 await page.getByRole('button',{name:'開啟付款資料',exact:true}).click();
 await expect(page).toHaveURL('/course-invitation?invite='+code);
 await expect(page.getByText('已付款 · NT$ 1,200')).toBeVisible();
 await expect(page.getByLabel('上課姓名',{exact:true})).toHaveCount(0);expect(exchanges).toBe(1);
});

test('無效續付信可重新索取；已付款處理中不再顯示付款按鈕',async({page})=>{
 await setup(page);await page.route('**/api/courses/invitations/resume/exchange',r=>r.fulfill({status:410,json:{error:'續付連結已使用或到期，請重新索取。'}}));
 await page.route('**/api/courses/invitations/resume/request',r=>r.fulfill({status:202,json:{recovery_required:true}}));
 await page.goto('/course-invitation?invite='+code+'#resume='+token);await page.getByRole('button',{name:'開啟付款資料'}).click();
 await expect(page.getByRole('alert')).toContainText('已使用或到期');await page.getByLabel('Email',{exact:true}).fill('new-student@example.test');
 await page.getByRole('button',{name:'寄送續付連結'}).click();await expect(page.getByRole('main').getByRole('status')).toContainText('我們會寄送續付連結');
 await page.addInitScript(({code,id,course})=>sessionStorage.setItem('eclado_course_invitation_'+code,JSON.stringify({owner:'guest',kind:'draft',orderId:id,token:'b'.repeat(64),course})),{code,id,course});
 await page.route('**/api/courses/invitations/draft/status',r=>r.fulfill({json:{draft:{...draft,status:'processing'}}}));
 await page.goto('/course-invitation?invite='+code);await expect(page.getByText('已付款，報名處理中 · NT$ 1,200')).toBeVisible();
 await expect(page.getByRole('button',{name:'繼續付款',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'查詢報名進度'})).toBeVisible();
});

test('原分頁的付款存取到期後直接提供信箱續付入口',async({page})=>{
 await setup(page);
 await page.addInitScript(({code,id,course})=>sessionStorage.setItem('eclado_course_invitation_'+code,JSON.stringify({owner:'guest',kind:'draft',orderId:id,token:'b'.repeat(64),course})),{code,id,course});
 await page.route('**/api/courses/invitations/draft/status',r=>r.fulfill({status:401,json:{error:'付款存取已到期，請透過 Email 索取續付連結。'}}));
 await page.goto('/course-invitation?invite='+code);
 await expect(page.getByRole('heading',{name:'找回付款資料'})).toBeVisible();
 await expect(page.getByRole('button',{name:'寄送續付連結'})).toBeVisible();
 await expect(page.getByRole('button',{name:'繼續付款',exact:true})).toHaveCount(0);
});

test('課程後台顯示已收款異常，重試與人工結果不變更金額；背景刷新保留編輯文字',async({page})=>{
 const user={id:'guest-payment-admin',email:'admin@example.test',user_metadata:{name:'管理員'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
 await mockEcladoApis(page,{signInUser:user,adminAccess:true,backofficeAccess:{role:'admin',permissions:['orders.read','courses.manage']}});
 const issue={id:'issue-one',draft_id:id,course_id:cid,course_name:course.name,name:'收款後待處理學生',email:'student@example.test',amount_twd:1200,paid_at:'2026-12-07T04:00:00Z',reason:'fulfillment_failed',fulfillment_state:'failed',attempts:5};
 await page.route('**/rest/v1/rpc/get_admin_courses',r=>r.fulfill({json:[{...course,id:cid,published:true,version:1}]}));
 await page.route('**/rest/v1/rpc/get_admin_course_guest_payment_issues',r=>r.fulfill({json:[issue]}));
 let retries=0;await page.route('**/rest/v1/rpc/retry_course_guest_fulfillment',r=>{expect(r.request().postDataJSON()).toEqual({p_id:id});retries++;return r.fulfill({json:true});});
 await page.goto('/admin');await page.locator('input[type=email]').fill(user.email);await page.locator('input[type=password]').fill('test-password');await page.getByRole('button',{name:'進入後台'}).click();
 if((page.viewportSize()?.width||0)<=900)await page.getByRole('button',{name:'開啟選單'}).click();
 await page.locator('.app-sidebar button:not(.sidebar-star)').filter({hasText:/^課程管理$/}).click();
 const panel=page.getByRole('region',{name:'已收款待處理'});await expect(panel.getByText('收款後待處理學生 · student@example.test')).toBeVisible();
 await panel.getByRole('button',{name:'重新處理報名'}).click();await expect.poll(()=>retries).toBe(1);
 await panel.getByRole('button',{name:'記錄人工確認結果'}).click();await panel.getByLabel('人工確認結果').fill('已核對銀行，等待完成報名');
 const refreshed=page.waitForRequest('**/rest/v1/rpc/get_admin_course_guest_payment_issues');await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await refreshed;
 await expect(panel.getByLabel('人工確認結果')).toHaveValue('已核對銀行，等待完成報名');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
