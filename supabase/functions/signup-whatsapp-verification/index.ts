import { createClient } from "npm:@supabase/supabase-js@2.97.0";
import { normalizePhone, code6, messageFor, digest, acceptedDelivery } from "./otp.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status=200) => new Response(JSON.stringify(data), {
  status, headers:{...cors, "Content-Type":"application/json","Cache-Control":"no-store"},
});
const fail = (code: string,message:string,status=400) => reply({success:false,code,message},status);
const unavailable = () => fail("UNAVAILABLE","Não foi possível confirmar este WhatsApp. Verifique o número ou fale com o suporte.",409);
const invalid = () => fail("INVALID_CODE","Código inválido ou expirado. Confira o código ou solicite outro.",400);
Deno.serve(async (req)=>{
  if(req.method==="OPTIONS") return new Response(null,{headers:cors});
  if(req.method!=="POST") return fail("METHOD","Método inválido.",405);
  try {
    const url=Deno.env.get("SUPABASE_URL"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url||!service) return fail("CONFIG","Verificação indisponível.",503);
    const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
    if(!token||token.length>8192) return fail("AUTH","Sessão necessária.",401);
    const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error}=await admin.auth.getUser(token);
    if(error||!data.user) return fail("AUTH","Sessão inválida.",401);
    const userId=data.user.id;
    const body=await req.json();
    const action=body?.action;
    if(action==="status"){
      const {data:state,error:statusErr}=await admin.rpc("signup_whatsapp_status",{p_user:userId});
      if(statusErr||typeof state?.allowed!=="boolean") return fail("UNAVAILABLE","Não foi possível verificar o cadastro.",503);
      return reply({success:true,allowed:state.allowed});
    }
    if(action!=="send"&&action!=="verify") return fail("ACTION","Ação inválida.");
    const phone=normalizePhone(body?.phone);
    if(!phone) return fail("PHONE","Informe um WhatsApp válido com DDD. Fora do Brasil, inclua + e o código do país.");
    // Separate domain for each digest; service key is never returned to the client.
    const pepper=Deno.env.get("SIGNUP_OTP_PEPPER")||service;
    if(action==="verify"){
      if(typeof body?.challenge!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.challenge)||
         typeof body?.code!=="string"||!/^\d{6}$/.test(body.code)) return invalid();
      const hash=await digest(pepper,["signup-code-v1",userId,phone,body.challenge.toLowerCase(),body.code]);
      const {data:res,error:err}=await admin.rpc("signup_whatsapp_confirm",{
        p_user:userId,p_id:body.challenge,p_phone:phone,p_hash:hash
      });
      if(err) return fail("UNAVAILABLE","Não foi possível confirmar o cadastro agora.",503);
      if(res?.status==="verified"||res?.status==="allowed") return reply({success:true,allowed:true});
      if(res?.status==="unavailable") return unavailable();
      return invalid();
    }
    // No provider messaging unless rollout is on for this specific authenticated customer.
    const {data:state,error:stateErr}=await admin.rpc("signup_whatsapp_status",{p_user:userId});
    if(stateErr||typeof state?.allowed!=="boolean") return fail("UNAVAILABLE","Não foi possível verificar o cadastro.",503);
    if(state.allowed) return reply({success:true,allowed:true});
    const wToken=Deno.env.get("WAPI_TOKEN"), instance=Deno.env.get("WAPI_INSTANCE_ID");
    if(!wToken||!instance) return fail("CONFIG","Envio temporariamente indisponível. Tente mais tarde.",503);
    const challenge=crypto.randomUUID(),code=code6();
    const hash=await digest(pepper,["signup-code-v1",userId,phone,challenge,code]);
    // Supabase platform supplies cf-connecting-ip; never trust a body-supplied IP.
    const ip=(req.headers.get("cf-connecting-ip")||"").trim();
    const ipHash=/^[0-9a-f.:]{3,64}$/i.test(ip)?await digest(pepper,["signup-ip-v1",ip]):null;
    const {data:begin,error:beginErr}=await admin.rpc("signup_whatsapp_begin",{
      p_user:userId,p_id:challenge,p_phone:phone,p_hash:hash,p_ip_hash:ipHash
    });
    if(beginErr) return fail("UNAVAILABLE","Não foi possível iniciar a confirmação agora.",503);
    if(begin?.status==="allowed") return reply({success:true,allowed:true});
    if(begin?.status==="unavailable") return unavailable();
    if(begin?.status==="rate_limited") return fail("RATE_LIMIT","Limite de envios atingido. Aguarde antes de solicitar outro código.",429);
    if(begin?.status!=="created") return fail("INVALID","Não foi possível iniciar a confirmação.");
    let sent=false;
    try {
      const ep=new URL("https://api.w-api.app/v1/message/send-text");
      ep.searchParams.set("instanceId",instance);
      // Direct transactional send: do not route verification codes through CRM history.
      const res=await fetch(ep,{method:"POST",headers:{Authorization:"Bearer "+wToken,"Content-Type":"application/json"},
        body:JSON.stringify({phone,message:messageFor(code)}),signal:AbortSignal.timeout(10000),redirect:"error"});
      sent=acceptedDelivery(res.ok,await res.json().catch(()=>null));
    } catch { /* A possibly accepted delivery is never automatically repeated. */ }
    const {data:marked,error:markErr}=await admin.rpc("signup_whatsapp_delivery",{p_user:userId,p_id:challenge,p_sent:sent});
    if(!sent||markErr||marked!==true) return fail("DELIVERY_UNCONFIRMED","Envio não confirmado. Aguarde 60 segundos antes de solicitar novamente.",502);
    return reply({success:true,challenge,expiresIn:600,resendAfter:60,phone:"+"+phone});
  } catch { return fail("UNAVAILABLE","Verificação temporariamente indisponível.",503); }
});