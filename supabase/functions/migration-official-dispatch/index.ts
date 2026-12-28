import { guardStaffMfa } from "../_shared/staff-mfa.ts";
import { createClient } from "npm:@supabase/supabase-js@2.97.0";
const headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
function migrationMessage(fullName:unknown){
 const first=typeof fullName==="string"?fullName.trim().normalize("NFC").split(/\s+/)[0].toLocaleLowerCase("pt-BR"):"";
 const valid=/^\p{L}[\p{L}'’-]{1,29}$/u.test(first)&&!["cliente","usuário","usuario","teste","admin","null","undefined","sem","não","nao","suporte","contato","nome"].includes(first);
 const greeting=valid?"Olá, "+first.replace(/(^|[-'’])\p{L}/gu,s=>s.toLocaleUpperCase("pt-BR"))+"!":"Olá!";
 return `${greeting} Tudo bem?

Ainda está anunciando no Facebook Ads?

Aqui é o Fabrício, da FBFLIX. Estou passando para avisar que finalizamos a atualização da nossa plataforma!

Estamos entrando em contato com nossos clientes para ajudá-los a acessar a nova versão da FBFLIX.

Vi que você ainda não reativou sua conta. Quer que a Yasmin, da nossa equipe de suporte, te ajude a reativar? É bem rapidinho!`;
}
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
Deno.serve(async(req)=>{
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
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
 const ready=await admin.rpc("migration_dispatch_scheduler_check",{p_secret:null});
 const verified=support.connected;
 if(action==="verify"||action==="probe")return reply({provider:"wapi",verified,scheduler_configured:!ready.error&&ready.data===true});
 if(!verified){
   if(action==="tick")await admin.from("migration_dispatch_control").update({enabled:false,updated_at:new Date().toISOString()}).eq("singleton",true);
   return reply({error:"Não foi possível confirmar a conexão da W-API."},409);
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
   const {data:recipient,error:recipientError}=await admin.from("migration_dispatch_jobs").select("user_id").eq("id",job.id).single();
   if(recipientError||!recipient)throw new Error("Destinatário indisponível");
   const {data:profile,error:profileError}=await admin.from("profiles").select("full_name").eq("user_id",recipient.user_id).single();
   if(profileError)throw new Error("Perfil indisponível");
   const bodyText=migrationMessage(profile?.full_name);
   const check=await admin.rpc("migration_dispatch_recheck",{p_id:job.id});
   if(check.error||check.data!==true){await finish("skipped",null,"no_longer_eligible");return reply({processed:false});}
   const r=await fetch("https://api.w-api.app/v1/message/send-text?"+new URLSearchParams({instanceId:Deno.env.get("WAPI_INSTANCE_ID")!}),{
     method:"POST",headers:{Authorization:"Bearer "+Deno.env.get("WAPI_TOKEN"),"Content-Type":"application/json"},
     body:JSON.stringify({phone:job.phone,message:bodyText}),signal:AbortSignal.timeout(15000),redirect:"error"
   });
   let result:any;try{result=await r.json();}catch{await finish("unknown",null,"invalid_provider_response");return reply({processed:false},502);}
   const id=result?.key?.id || result?.message?.key?.id || result?.messageId || result?.id;
   if(r.ok&&!result?.error&&result?.success!==false&&typeof id==="string"&&id.length>0){await finish("accepted",id);return reply({processed:true});}
   await finish(r.status>=500||r.ok?"unknown":"failed",null,"wapi_http_"+r.status);
   return reply({processed:false},502);
 }catch{
   try{await finish("unknown",null,"unconfirmed_result");}catch{}
   return reply({error:"Resultado não confirmado. Reenvio automático bloqueado."},502);
 }
});
