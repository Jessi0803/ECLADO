import {test,expect} from '@playwright/test';
import {mockEcladoApis} from './support/eclado-mocks';
const cid='10000000-0000-4000-8000-000000000001',oid='10000000-0000-4000-8000-000000000002';
const user={id:'10000000-0000-4000-8000-000000000004',email:'new@example.test',user_metadata:{name:'新學員'},app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-01-01T00:00:00Z'};
const callback='/reset-password?course_activation='+cid+'#access_token=activation-test&refresh_token=activation-refresh&token_type=bearer&expires_in=3600&type=magiclink';
async function setup(page:any){
 await mockEcladoApis(page,{authUser:user,profiles:[{id:user.id,name:'新學員',role:'consumer'}]});
 await page.addInitScript(id=>localStorage.setItem('eclado_pro_banner_'+id,'1'),user.id);
 await page.route('**/rest/v1/rpc/get_published_courses',r=>r.fulfill({json:[{id:cid,name:'啟用報名課程',starts_at:'2035-12-10T12:00:00Z',ends_at:'2035-12-10T14:00:00Z',price_twd:1200}]}));
 await page.route('**/rest/v1/rpc/get_my_course_orders',r=>r.fulfill({json:{orders:[{id:oid,course_name:'啟用報名課程',course_id:cid,status:'paid',total_twd:1200,registrations:[{id:'seat',kind:'invited_self',status:'active',name:'新學員'}]}]}}));
}
test('新會員設定密碼後保留登入並返回原課程，背景刷新保留輸入與原 DOM',async({page},testInfo)=>{
 await setup(page);let writes=0,logouts=0;
 await page.route('**/auth/v1/user',async r=>{if(r.request().method()==='PUT'){writes++;expect(r.request().postDataJSON()).toMatchObject({password:'test-password-123'});}await r.fulfill({json:user});});
 await page.route('**/auth/v1/logout',r=>{logouts++;return r.fulfill({status:204,body:''});});
 await page.goto(callback);
 await expect(page.getByRole('heading',{name:'設定會員密碼',exact:true})).toBeVisible();
 await expect(page).toHaveURL('/reset-password?course_activation='+cid);
 await page.screenshot({path:'/tmp/eclado-course-invitations-private/activation-password-'+testInfo.project.name+'.jpg',fullPage:true});
 const inputs=page.locator('form input[type="password"]');await inputs.nth(0).fill('test-password-123');await inputs.nth(1).fill('test-password-123');
 await inputs.nth(0).evaluate(el=>(window as any).__setupInput=el);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect.poll(()=>inputs.nth(0).evaluate(el=>el===(window as any).__setupInput)).toBe(true);
 await expect(inputs.nth(0)).toHaveValue('test-password-123');
 await page.reload();await expect(page.getByRole('heading',{name:'設定會員密碼',exact:true})).toBeVisible();
 await inputs.nth(0).fill('test-password-123');await inputs.nth(1).fill('test-password-123');
 await page.getByRole('button',{name:'設定密碼並返回課程',exact:true}).click();
 await expect(page).toHaveURL('/courses/'+cid+'/register');await expect(page.getByText('新學員 · 已報名')).toBeVisible();
 expect(writes).toBe(1);expect(logouts).toBe(0);
});
test('密碼不一致或儲存失敗不跳轉、不登出，保留輸入可重試',async({page})=>{
 await setup(page);let writes=0;
 await page.route('**/auth/v1/user',r=>{if(r.request().method()==='PUT'){writes++;return r.fulfill({status:422,json:{msg:'Password should be at least 8 characters',code:'weak_password'}});}return r.fulfill({json:user});});
 await page.goto(callback);const inputs=page.locator('form input[type="password"]');await inputs.nth(0).fill('test-password-123');await inputs.nth(1).fill('different-123');
 await page.getByRole('button',{name:'設定密碼並返回課程'}).click();await expect(page.getByText('兩次輸入的密碼不同，請重新確認。')).toBeVisible();expect(writes).toBe(0);
 await inputs.nth(1).fill('test-password-123');await page.getByRole('button',{name:'設定密碼並返回課程'}).click();
 await expect(page.getByText('密碼至少需要 6 個字元')).toBeVisible();await expect(inputs.nth(0)).toHaveValue('test-password-123');await expect(page).toHaveURL('/reset-password?course_activation='+cid);expect(writes).toBe(1);
});
test('未登入無法顯示新會員設定表單，不接受外站課程返回網址',async({page})=>{
 await mockEcladoApis(page);await page.goto('/reset-password?course_activation='+cid);
 await expect(page.getByText(/啟用連結已失效或尚未登入/)).toBeVisible();await expect(page.locator('form')).toHaveCount(0);
 await page.goto('/reset-password?course_activation=https://evil.example');await expect(page.getByRole('heading',{name:'重設密碼',exact:true})).toBeVisible();
});

for(const needsPassword of [true,false])test(`舊啟用信返回登入頁也依伺服器判斷密碼設定 ${needsPassword}`,async({page})=>{
 const member={...user,app_metadata:{provider:'email',course_invitation_signup:true}};
 await mockEcladoApis(page,{authUser:member,profiles:[{id:user.id,name:'新學員',role:'consumer'}]});
 await page.route('**/rest/v1/rpc/get_my_course_password_setup',r=>r.fulfill({json:needsPassword}));
 await page.goto('/login?course_activation='+cid+'#access_token=test&refresh_token=test&token_type=bearer&expires_in=3600&type=signup');
 await expect(page).toHaveURL(needsPassword?'/reset-password?course_activation='+cid:'/courses/'+cid+'/register');
 if(needsPassword)await expect(page.getByRole('button',{name:'設定密碼並返回課程'})).toBeVisible();
});
