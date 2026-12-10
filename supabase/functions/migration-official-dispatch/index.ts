import { createClient } from "npm:@supabase/supabase-js@2.97.0";
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
const bodyText="Olá! Aqui é a equipe FBFLIX. Atualizamos nossa plataforma e queremos ajudar você a retomar o acesso. Podemos orientar você na reativação da sua conta? Acesse: https://fbflix.com.br/auth";
const templateName=()=>Deno.env.get("MIGRATION_META_TEMPLATE_NAME")||"";
const token=()=>Deno.env.get("MIGRATION_META_ACCESS_TOKEN")||"";
const phoneId=()=>Deno.env.get("MIGRATION_META_PHONE_NUMBER_ID")||"";
const waba=()=>Deno.env.get("MIGRATION_META_WABA_ID")||"";
const base="https://graph.facebook.com/v27.0/";
type SupportCheck={configured:boolean;reachable:boolean;connected:boolean;phone:string|null};
const digits=(v:unknown):string|null=>{
 if(typeof v!=="string")return null;
 const n=v.replace(/[^0-9]/g,"");
 return /^[1-9][0-9]{9,14}$/.test(n)?n:null;
};
async function checkCurrentSupport():Promise<SupportCheck>{
 const t=Deno.env.get("WAPI_TOKEN"),i=Deno.env.get("WAPI_INSTANCE_ID");
 if(!t||!i)return {configured:false,reachable:false,connected:false,phone:null};
 try{
 const r=await fetch("https://api.w-api.app/v1/instance/status-instance?"+new URLSearchParams({instanceId:i}),{headers:{Authorization:"Bearer "+t},signal:AbortSignal.timeout(8000),redirect:"error"});
 if(!r.ok)return {configured:true,reachable:false,connected:false,phone:null};
 const v=await r.json();
 const connected=v?.connected===true||v?.data?.connected===true;
 // Only accept explicit phone fields from the account status response, never a customer number.
 const phone=digits(v?.phoneNumber??v?.phone??v?.data?.phoneNumber??v?.data?.phone);
 return {configured:true,reachable:true,connected,phone:connected?phone:null};
 }catch{return {configured:true,reachable:false,connected:false,phone:null};}
}
const hint=(phone:string|null)=>phone?"••••"+phone.slice(-4):null;
async function verify(support:SupportCheck){
 if(!token()||!/^\d+$/.test(waba())||!/^\d+$/.test(phoneId())||!(/^[a-z0-9_]+$/).test(templateName()))return {verified:false,same_number:false,sender_hint:null};
 async function get(path:string,params:Record<string,string>){
 const r=await fetch(base+path+"?"+new URLSearchParams(params),{headers:{Authorization:"Bearer "+token()},signal:AbortSignal.timeout(8000),redirect:"error"});
 if(!r.ok)throw new Error("provider_check");return await r.json();
 }
 const [phones,templates]=await Promise.all([get(waba()+"/phone_numbers",{fields:"id,display_phone_number",limit:"100"}),get(waba()+"/message_templates",{name:templateName(),fields:"name,status,language,category,components",limit:"100"})]);
 const sender=Array.isArray(phones?.data)?phones.data.find((p:any)=>p.id===phoneId()):null;
 const senderPhone=digits(sender?.display_phone_number);
 const expected=digits(Deno.env.get("MIGRATION_SUPPORT_PHONE"));
 const currentPhone=support.phone||expected;
 const same_number=!!senderPhone&&!!currentPhone&&senderPhone===currentPhone&&(!expected||expected===currentPhone);
 const approved=Array.isArray(templates?.data)&&templates.data.some((t:any)=>t.name===templateName()&&t.status==="APPROVED"&&t.language==="pt_BR"&&t.category==="UTILITY"&&Array.isArray(t.components)&&t.components.length===1&&t.components[0]?.type==="BODY"&&t.components[0]?.text===bodyText);
 return {verified:!!sender&&same_number&&approved,same_number,sender_hint:hint(senderPhone)};
}
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers});
 if(req.method!=="POST")return reply({error:"Método inválido"},405);
 const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
 let body:any;try{body=await req.json();}catch{return reply({error:"JSON inválido"},400);}
 const action=body?.action;
 if(action==="tick"||action==="probe"){
   const provided=req.headers.get("x-migration-cron-secret")||"";
   if(provided.length<32)return reply({error:"Acesso negado"},403);
   const auth=await admin.rpc("migration_dispatch_scheduler_check",{p_secret:provided});
   if(auth.error||auth.data!==true)return reply({error:"Acesso negado"},403);
 }else{
   const bearer=req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
   if(!bearer)return reply({error:"Sessão obrigatória"},401);
   const {data,error}=await admin.auth.getUser(bearer);
   if(error||!data.user)return reply({error:"Sessão inválida"},401);
   const role=await admin.rpc("has_role",{_user_id:data.user.id,_role:"admin"});
   if(role.error||role.data!==true)return reply({error:"Acesso negado"},403);
   if(action!=="verify"&&action!=="start")return reply({error:"Ação inválida"},400);
 }
 const support=await checkCurrentSupport();
 let validation:{verified:boolean;same_number:boolean;sender_hint:string|null}={verified:false,same_number:false,sender_hint:null};try{validation=await verify(support);}catch{}
 const {verified,same_number,sender_hint}=validation;
 if(action==="verify"||action==="probe"){
   const ready=await admin.rpc("migration_dispatch_scheduler_check",{p_secret:null});
   return reply({verified,template:templateName(),scheduler_configured:!ready.error&&ready.data===true,expected_body:bodyText,channel_configured:!!(token()&&waba()&&phoneId()&&templateName()),support_configured:support.configured,support_reachable:support.reachable,support_connected:support.connected,support_phone_hint:hint(support.phone||digits(Deno.env.get("MIGRATION_SUPPORT_PHONE"))),same_number,sender_hint});
 }
 if(!verified){
   if(action==="tick")await admin.from("migration_dispatch_control").update({enabled:false,updated_at:new Date().toISOString()}).eq("singleton",true);
   return reply({error:"Mesmo número comercial e modelo aprovado não confirmados"},409);
 }
 if(action==="start"){
   const {data,error}=await admin.rpc("migration_dispatch_start_verified");
   if(error||data!==true)return reply({error:"Fila elegível vazia ou segredo do agendador não configurado"},409);
   return reply({enabled:true});
 }
 const {data:job,error:claimError}=await admin.rpc("migration_dispatch_claim");
 if(claimError)return reply({error:"Falha ao reservar envio"},500);
 if(!job)return reply({processed:false});
 async function finish(status:string,providerId:string|null=null,code:string|null=null){
   const r=await admin.rpc("migration_dispatch_finish",{p_id:job.id,p_status:status,p_provider_id:providerId,p_error:code});
   if(r.error||r.data!==true)throw new Error("Falha ao persistir resultado");
 }
 try{
   const check=await admin.rpc("migration_dispatch_recheck",{p_id:job.id});
   if(check.error||check.data!==true){await finish("skipped",null,"no_longer_eligible");return reply({processed:false});}
   const r=await fetch(base+phoneId()+"/messages",{method:"POST",headers:{Authorization:"Bearer "+token(),"Content-Type":"application/json"},body:JSON.stringify({messaging_product:"whatsapp",to:job.phone,type:"template",template:{name:templateName(),language:{code:"pt_BR"}}}),signal:AbortSignal.timeout(15000),redirect:"error"});
   let result:any;try{result=await r.json();}catch{await finish("unknown",null,"invalid_provider_response");return reply({processed:false},502);}
   const id=result?.messages?.[0]?.id;
   if(r.ok&&typeof id==="string"&&id.length>0){await finish("accepted",id);return reply({processed:true});}
   await finish(r.status>=500||r.ok?"unknown":"failed",null,"meta_http_"+r.status);
   return reply({processed:false},502);
 }catch{
   try{await finish("unknown",null,"unconfirmed_result");}catch{}
   return reply({error:"Resultado não confirmado. Reenvio automático bloqueado."},502);
 }
});
