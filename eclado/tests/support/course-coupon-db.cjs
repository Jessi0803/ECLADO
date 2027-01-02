const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {randomUUID}=require('node:crypto');
const {guestDatabase}=require('./course-guest-db.cjs');

async function fixture(){
 const f=await guestDatabase();
 await f.db.exec('reset role; grant usage on schema auth to authenticated');
 for(const name of ['supabase-course-coupons.sql','supabase-course-coupon-enrollment.sql','supabase-course-coupon-guests.sql','supabase-course-distributor-registration.sql','supabase-course-admin-roster-paid-method.sql'])await f.db.exec(readFileSync(resolve(__dirname,'../..',name),'utf8'));
 async function coupon(course,options={}){
  await f.as(f.admin);
  const activity=await f.scalar('select save_course_discount_activity($1) value',[{name:'課程活動',course_ids:[course.id],benefit_type:'fixed_discount',discount_rate:1,discount_amount:200,...options.activity}]);
  const code=options.code||'COURSE-'+randomUUID().slice(0,8).toUpperCase();
  const id=await f.scalar('select save_course_discount_coupon($1) value',[{name:'課程優惠券',code,promotion_ids:[activity],audience_mode:'roles',audience_roles:['pro','instructor','consumer'],allow_guest:true,...options.campaign}]);
  return {id,code,activity};
 }
 async function register(member,course,code,total,extra={}){
  await f.as(member);
  return f.scalar('select create_course_registration_with_coupon($1,$2,$3,$4,$5,$6,$7) value',[
   course.id,extra.requestId||randomUUID(),extra.self??true,extra.people||[],1200,code,total]);
 }
 return {...f,coupon,register};
}


module.exports={fixture};
