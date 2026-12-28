import { guardStaffMfa } from "../_shared/staff-mfa.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const headers = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json","Cache-Control":"no-store"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers});
Deno.serve(async(req)=>{
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
  if(req.method==="OPTIONS")return new Response(null,{headers});
  if(req.method!=="POST")return reply({error:"Método inválido"},405);
  const bearer=req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if(!bearer)return reply({error:"Sessão obrigatória"},401);
  const admin=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const {data:auth,error:authError}=await admin.auth.getUser(bearer);
  if(authError||!auth?.user?.id)return reply({error:"Sessão inválida"},401);
  const {data:allowed,error:roleError}=await admin.rpc("has_role",{_user_id:auth.user.id,_role:"admin"});
  if(roleError||allowed!==true)return reply({error:"Acesso reservado à administração"},403);
  const token=Deno.env.get("MIGRATION_META_ACCESS_TOKEN"),waba=Deno.env.get("MIGRATION_META_WABA_ID"),phone=Deno.env.get("MIGRATION_META_PHONE_NUMBER_ID"),template=Deno.env.get("MIGRATION_META_TEMPLATE_NAME");
  const config={token:!!token,waba:!!waba,phone:!!phone,template:!!template};
  if(!token||!waba||!phone||!template)return reply({configured:false,verified:false,config,reason:"Configuração oficial incompleta",dispatch_enabled:false});
  if(!/^\d+$/.test(waba)||!/^\d+$/.test(phone)||!(/^[a-z0-9_]+$/).test(template))return reply({configured:true,verified:false,reason:"Identificadores inválidos",dispatch_enabled:false});
  async function get(path:string,params:Record<string,string>){
    const res=await fetch("https://graph.facebook.com/v27.0/"+path+"?"+new URLSearchParams(params),{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(10000),redirect:"error"});
    if(!res.ok)throw new Error("Meta HTTP "+res.status);
    const data=await res.json();if(data?.error)throw new Error("Meta retornou erro");return data;
  }
  try{
    const [numbers,templates]=await Promise.all([
      get(waba+"/phone_numbers",{fields:"id",limit:"100"}),
      get(waba+"/message_templates",{name:template,fields:"name,status,language,category",limit:"100"})
    ]);
    const phoneVerified=Array.isArray(numbers?.data)&&numbers.data.some((x:any)=>x.id===phone);
    const approved=Array.isArray(templates?.data)&&templates.data.some((x:any)=>x.name===template&&x.status==="APPROVED"&&x.language==="pt_BR"&&x.category==="MARKETING");
    return reply({configured:true,verified:phoneVerified&&approved,phone_verified:phoneVerified,template_approved:approved,template_name:template,dispatch_enabled:false,reason:phoneVerified&&approved?"Número e modelo verificados; envio permanece desativado":"Número ou modelo aprovado pt_BR não localizado"});
  }catch{return reply({configured:true,verified:false,dispatch_enabled:false,reason:"Não foi possível confirmar a configuração na Meta; verifique permissões e credenciais"},502);}
});
