// Standalone, no HTTP listener or bank credentials. Defaults disabled.
const {createCourseInvitations,invitationAuthClients}=require('./course-invitations.cjs');
async function run({env=process.env,fetchImpl=fetch,sendActivation,limit=5,action='dispatch'}={}) {
 if(!['check','dispatch'].includes(action))throw Error('Invalid worker action');
 if(env.COURSE_ACTIVATION_WORKER_ENABLED!=='true')return {status:'disabled'};
 const ref=String(env.COURSE_ACTIVATION_PROJECT_REF||'');
 if(!/^[a-z0-9]{20}$/.test(ref)||env.SUPABASE_URL!==`https://${ref}.supabase.co`)throw Error('Worker project mismatch');
 if(env.ECLADO_ENV==='test'&&ref!=='qqlgqasbmbicnmvnlqbr')throw Error('TEST project required');
 const key=env.SUPABASE_SERVICE_ROLE_KEY;
 if(!key)throw Error('Worker server key missing');
 const origin=new URL(env.COURSE_STOREFRONT_ORIGIN||'');
 if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||
 (origin.protocol!=='https:'&&!(env.ECLADO_ENV==='test'&&origin.origin==='http://localhost:3000')))throw Error('Worker origin invalid');
 if(!Number.isInteger(limit)||limit<1||limit>5)throw Error('Worker batch invalid');
 if(action==='check')return {status:'configuration_valid',networkRequests:0};
 const rpc=async(name,body)=>{
  if(!['claim_course_activation','complete_course_activation_attempt'].includes(name))throw Error('Worker RPC forbidden');
  const response=await fetchImpl(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:key,Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Worker database request failed');return response.json();
 };
 const client=createCourseInvitations({rpc,storefrontOrigin:origin.origin,sendActivation:sendActivation||invitationAuthClients({url:env.SUPABASE_URL,key,fetchImpl}).sendActivation});
 const counts={sent:0,failed:0,unknown:0};
 for(let i=0;i<limit;i++){const result=await client.dispatchActivation();if(!result)break;counts[result.state]++;}
 return {status:'complete',...counts};
}
module.exports={run};
if(require.main===module)run({action:process.argv[2]||'dispatch'}).then(result=>console.log(JSON.stringify(result))).catch(()=>{console.error('Course activation worker failed; inspect queue/server configuration.');process.exitCode=1;});
