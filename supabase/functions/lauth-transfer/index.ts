import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const cors = {
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Cache-Control":"no-store",
};
function response(status:number, message:string, success=false) {
  return new Response(JSON.stringify({success,message}), {status,headers:{...cors,"Content-Type":"application/json"}});
}

serve(async req => {
  if (req.method==="OPTIONS") return new Response(null,{headers:cors});
  if (req.method!=="POST") return response(405,"Método não permitido");
  try {
    const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), anon=Deno.env.get("SUPABASE_ANON_KEY");
    if (!url || !key || !anon) return response(500,"Integração indisponível");
    const authHeader=req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return response(401,"Autenticação necessária");
    const service=authHeader===`Bearer ${key}`;
    const admin=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
    let caller:string|null=null, staff=false;
    if (!service) {
      const userClient=createClient(url,anon,{global:{headers:{Authorization:authHeader}},auth:{persistSession:false,autoRefreshToken:false}});
      const {data,error}=await userClient.auth.getUser();
      if (error || !data.user) return response(401,"Autenticação necessária");
      caller=data.user.id;
      const {data:role}=await admin.rpc("is_staff",{_user_id:caller});
      staff=role===true;
    }
    const body=await req.json();
    const itemId=String(body?.itemId??"");
    const profileId=String(body?.profileId??"").trim(), email=String(body?.email??"").trim().toLowerCase();
    if (!/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(itemId) || !profileId || profileId.length>200 ||
        email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return response(400,"Dados insuficientes");

    // Always derive authorization from persisted order and stock, NOT a
    // client-provided Lauth profile ID, a UI flag, or order delivery snapshot.
    const {data:item,error:itemErr}=await admin.from("order_items")
      .select("id,name,order_id,delivery_data,orders!inner(id,user_id,code,status,total,payment_method)")
      .eq("id",itemId).maybeSingle();
    const order=(item as any)?.orders;
    if (itemErr || !item || !order || order.status!=="completed" ||
        (!service && !staff && order.user_id!==caller))
      return response(403,"Entrega indisponível ou não autorizada");
    const {data:owner,error:ownerErr}=await admin.from("profiles").select("status,full_name,phone,lauth_email")
      .eq("user_id",order.user_id).maybeSingle();
    if (ownerErr || !owner || owner.status!=="active") return response(403,"Entrega indisponível");

    // Client path is fail-closed until the companion SQL migration is active.
    // It installs immutable stock/credential fields and canonical settlement.
    if (!service && !staff) {
      const {data:ready,error:readyErr}=await admin.rpc("asset_customer_delivery_ready");
      if (readyErr || ready!==true) return response(503,"Entrega via suporte temporariamente");
    }

    const dd=(item.delivery_data && typeof item.delivery_data==="object" && !Array.isArray(item.delivery_data))?item.delivery_data as Record<string,any>:{};
    if (dd._exchange_locked || dd._exchange_pending_payment || dd._replaced) return response(403,"Entrega indisponível");

    const {data:stocks,error:stockErr}=await admin.from("stock_items")
      .select("id,type,status,identification,data,parent_id")
      .eq("order_item_id",itemId).is("deleted_at",null).in("status",["vendido","ok","revisado"]);
    if (stockErr) return response(403,"Entrega indisponível");
    const matching=(stocks||[]).filter(s=>s.type==="perfil" &&
      [s.identification,(s.data as any)?.idPerfil].filter(Boolean).map(String).includes(profileId));
    if (matching.length!==1) return response(403,"Este perfil não pertence ao item autorizado");
    const stock=matching[0];
    if (stock.parent_id && !(stocks||[]).some(s=>s.id===stock.parent_id)) return response(403,"Entrega indisponível");
    if (dd._replaced_stock_item_ids?.includes?.(stock.id)) return response(403,"Entrega indisponível");

    // Trusted staff may fulfill an explicitly approved manual/courtesy sale;
    // the webhook and customer paths require a matching authoritative proof.
    if (!staff) {
      const {data:paid,error:payErr}=await admin.rpc("asset_order_payment_proof",{p_order_id:order.id});
      if (payErr || paid!==true) {
        // Prior to the SQL migration, preserve only already independently
        // completed gateway settlements for service callers. Customer path
        // cannot run until ready; no arbitrary client ledger can be proof.
        if (!service) return response(403,"Pagamento não confirmado");
        const {data:charges,error:chargeErr}=await admin.from("payments").select("amount")
          .eq("order_id",order.id).eq("user_id",order.user_id).eq("status","completed");
        if (chargeErr||!(charges||[]).some(p=>Number(p.amount)===Number(order.total)&&Number(p.amount)>0))
          return response(403,"Pagamento não confirmado");
      }
    }
    const {data:api,error:keyErr}=await admin.from("api_keys").select("token")
      .ilike("name","%lauth%").eq("status","active").maybeSingle();
    if (keyErr || !api?.token) return response(503,"Integração indisponível");

    // Exact identifiers only; partial text matches cannot select another profile.
    const listed=await fetch("https://api.lauth.com.br/v1/profiles/list",{headers:{Authorization:`Bearer ${api.token}`,Accept:"application/json"}});
    if (!listed.ok) return response(502,"Integração indisponível");
    const available=await listed.json();
    const candidates=(Array.isArray(available.data)?available.data:[]).filter((p:any)=>String(p.id)===profileId || String(p.info?.name??"")===profileId);
    if(candidates.length!==1) return response(409,"Perfil não identificado de forma inequívoca");

    const transfer=await fetch("https://api.lauth.com.br/v1/profiles/transfer",{
      method:"POST",headers:{Authorization:`Bearer ${api.token}`,"Content-Type":"application/json",Accept:"application/json"},
      body:JSON.stringify({profile_id:candidates[0].id,email}),
    });
    if (!transfer.ok) return response(502,"Não foi possível concluir a transferência");

    // Persist success using trusted backend; customers cannot fabricate it.
    const {data:current}=await admin.from("order_items").select("delivery_data").eq("id",itemId).maybeSingle();
    const currentData=current?.delivery_data && typeof current.delivery_data==="object"?current.delivery_data:{};
    await admin.from("order_items").update({delivery_data:{...currentData,lauthDeliveredAt:new Date().toISOString(),lauthRecipientEmail:email}}).eq("id",itemId);
    try {
      const phone=(owner.phone||"").replace(/\D/g,"");
      if (phone) {
        const firstName=(owner.full_name||"").split(" ")[0]||"cliente";
        await admin.functions.invoke("wapi-send",{body:{action:"send-text",phone,message:`Olá, ${firstName}! Sua compra (pedido ${order.code}) foi entregue diretamente no seu Lauth. Obrigado pela compra! _FBFlix_`}});
      }
    } catch { console.warn("Lauth confirmation notification failed"); }
    return response(200,"Perfil entregue",true);
  } catch { return response(500,"Não foi possível concluir a entrega"); }
});
