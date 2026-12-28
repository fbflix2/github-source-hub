import { createClient } from "npm:@supabase/supabase-js@2.97.0";

/** Call immediately after authenticating a user and before any service-role reads,
 * payments, vendor calls or balance updates. Existing pre-cutover customers are allowed. */
export async function signupWhatsAppGuard(userId:string,cors:Record<string,string>):Promise<Response|null>{
 try{
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!key)throw new Error("missing credentials");
  const admin=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await admin.rpc("signup_whatsapp_status",{p_user:userId});
  if(error||typeof data?.allowed!=="boolean")throw new Error("status unavailable");
  if(data.allowed)return null;
  return new Response(JSON.stringify({error:"Confirme seu WhatsApp para continuar.",code:"WHATSAPP_VERIFICATION_REQUIRED"}),{
    status:403,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}
  });
 }catch{
  return new Response(JSON.stringify({error:"Não foi possível verificar o cadastro. Tente novamente.",code:"WHATSAPP_VERIFICATION_UNAVAILABLE"}),{
    status:503,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}
  });
 }
}
