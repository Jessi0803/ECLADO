const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');

async function guestDatabase() {
  const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE).href),db=new PGlite();
  const admin=randomUUID(),teacher=randomUUID();
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create schema auth;create schema storage;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.member',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
    create function public.has_backoffice_permission(text) returns boolean language sql stable as $$select auth.uid()='${admin}'::uuid$$;
    create table public.backoffice_role_permissions(role text,permission text,primary key(role,permission));
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    create table auth.users(id uuid primary key,email text unique,email_confirmed_at timestamptz,encrypted_password text,
      raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}');
    create table public.profiles(id uuid primary key,name text,role text,email text,line_user_id text);
    create table public.instructor_student_bindings(id uuid primary key,student_id uuid,instructor_id uuid,ended_at timestamptz);
  `);
  const files=['supabase-shopping-credit-foundation.sql','supabase-courses-foundation.sql','supabase-course-listing-details.sql',
    'supabase-course-description-images.sql','supabase-course-registration.sql','supabase-course-payments.sql',
    'supabase-course-notifications.sql','supabase-course-income.sql','supabase-course-shopping-credit.sql',
    'supabase-course-publication-schedule.sql','supabase-course-image-jpeg-fallback.sql','supabase-course-slugs.sql',
    'supabase-course-payment-resume.sql','supabase-course-payment-reminders.sql','supabase-course-enrollment-retention.sql',
    'supabase-course-expiry-recovery.sql','supabase-course-payment-cutoff-30-minutes.sql','supabase-course-instructor-student-benefit.sql',
    'supabase-course-enrollment-indicators.sql','supabase-course-participant-full-name.sql','supabase-course-invitations.sql',
    'supabase-course-invitation-records.sql','supabase-course-activation-password.sql','supabase-course-activation-retries.sql',
    'supabase-shopping-credit-expiration.sql','supabase-course-shopping-credit-expiration.sql',
    'supabase-course-guest-payment-drafts.sql'];
  for(const name of files){try{await db.exec(readFileSync(resolve(__dirname,'../..',name),'utf8'));}catch(e){e.message=name+': '+e.message;throw e;}}
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows;
  const scalar=async(sql,args=[])=>(await query(sql,args))[0]?.value;
  const as=async id=>db.exec(`reset role;set test.member='${id||''}';set role authenticated`);
  const rpc=async(name,args={})=>{
    await db.exec('reset role;set role service_role');
    const entries=Object.entries(args),params=entries.map(([k],i)=>`${k}=>$${i+1}`).join(',');
    return scalar(`select public.${name}(${params}) as value`,entries.map(([,v])=>v));
  };
  async function member(email='member@example.test',role='consumer',confirmed=true) {
    await db.exec('reset role');const id=randomUUID();
    await query("insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values($1,$2,case when $3 then now() end,'{\"name\":\"測試會員\"}')",[id,email,confirmed]);
    await query("insert into profiles(id,name,role,email) values($1,'測試會員',$2,$3)",[id,role,email]);return id;
  }
  await db.exec('reset role');
  await query("insert into profiles(id,name,role,email) values($1,'管理員','staff','admin@example.test'),($2,'師資','instructor','teacher@example.test')",[admin,teacher]);
  async function course(minutes=180) {
    await db.exec('reset role');const id=randomUUID();
    await query("insert into courses(id,name,description,image_path,starts_at,ends_at,price_twd,published) values($1::uuid,'測試訪客課程','內容',$1::text||'.webp',now()+make_interval(mins=>$2),now()+make_interval(mins=>$2+120),1200,true)",[id,minutes]);
    await as(teacher);const invite=await scalar('select get_or_create_course_invitation($1) value',[id]);return {id,code:invite.code};
  }
  return {db,query,scalar,rpc,as,member,course,admin,teacher};
}
module.exports={guestDatabase};
