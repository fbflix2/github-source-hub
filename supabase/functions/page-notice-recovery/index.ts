import { createClient } from "npm:@supabase/supabase-js@2";
const respond = (status:number,body:object)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
Deno.serve(async(req)=>{
  if(req.method!=="POST") return respond(405,{error:"method"});
  const token=req.headers.get("x-page-recovery-token");
  const log=req.headers.get("x-page-recovery-log");
  if(!token||!log||!UUID.test(token)||!UUID.test(log))return respond(401,{error:"unauthorized"});
  const api=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), wapi=Deno.env.get("WAPI_TOKEN"), instance=Deno.env.get("WAPI_INSTANCE_ID");
  if(!api||!key||!wapi||!instance)return respond(503,{error:"not configured"});
  const admin=createClient(api,key);
  const {data:claim,error}=await admin.rpc("claim_approved_page_notice_recovery",{p_log:log,p_token:token});
  if(error)return respond(500,{error:"claim error"});
  if(!claim?.phone||!claim?.message)return respond(409,{error:"no eligible approved notice"});
  let state="unknown",id:string|null=null;
  try {
    const result=await fetch("https://api.w-api.app/v1/message/send-text?instanceId="+encodeURIComponent(instance),{method:"POST",headers:{Authorization:"Bearer "+wapi,"Content-Type":"application/json"},body:JSON.stringify({phone:claim.phone,message:claim.message}),signal:AbortSignal.timeout(20000)});
    const payload=await result.json().catch(()=>null);
    const candidate=payload?.key?.id||payload?.message?.key?.id||payload?.messageId||payload?.id;
    if(typeof candidate==="string"&&candidate.length>0&&candidate.length<200)id=candidate;
    if(result.ok&&payload&&payload.error!==true&&payload.success!==false&&id)state="sent";
    else if(result.status>=400&&result.status<500||payload?.error===true||payload?.success===false)state="failed";
  } catch { /* uncertain acceptance: never resend automatically */ }
  const finish=await admin.rpc("finish_approved_page_notice_recovery",{p_log:log,p_token:token,p_status:state,p_provider_id:id});
  if(finish.error||finish.data!==true)return respond(500,{error:"finish uncertain; do not retry"});
  return respond(200,{status:state});
});