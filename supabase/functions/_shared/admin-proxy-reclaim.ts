// Administrative reclamation; no provider, payment, or refund calls.
import {proxyError,proxyHeld} from "./proxy-security.ts";
// Keep the audit and inventory identifier but never return previously
// issued credentials through the customer's old subscription after reclamation.
function redactProxyCredentials(value:any):any {
  if(Array.isArray(value)) return value.map(redactProxyCredentials);
  if(!value || typeof value!=="object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key])=>!["username","password","proxy_username","proxy_password","code","proxy_code","connection_string"].includes(key.toLowerCase()))
    .map(([key,item])=>[key,redactProxyCredentials(item)]));
}
export async function adminProxyReclaim(args: {
  action:string; params:Record<string,any>; supabaseAdmin:any; verifiedUserJwt:boolean;
  callerAdmin:boolean; user:{id:string}|null; corsHeaders:Record<string,string>;
}):Promise<Response> {
  const {action,params,supabaseAdmin,verifiedUserJwt,callerAdmin,user,corsHeaders}=args;
  if (!verifiedUserJwt || !callerAdmin || !user?.id) return proxyError("Acesso restrito ao administrador",403,corsHeaders);
  const {subscription_id, target_user_id} = params;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (typeof subscription_id !== "string" || !uuid.test(subscription_id) ||
      typeof target_user_id !== "string" || !uuid.test(target_user_id)) {
    return proxyError("Assinatura ou cliente inválido",400,corsHeaders);
  }
  const {data: reclaim, error: readError} = await supabaseAdmin.from("subscriptions")
    .select("id,user_id,name,type,status,raw_data,updated_at,auto_renew,included_in_ct_client_id")
    .eq("id",subscription_id).eq("user_id",target_user_id).maybeSingle();
  if (readError) return proxyError("Não foi possível conferir a assinatura",503,corsHeaders);
  if (!reclaim) return proxyError("Assinatura não localizada para esse cliente",404,corsHeaders);
  const raw = (reclaim.raw_data || {}) as Record<string,any>;
  if (reclaim.status === "cancelled" && raw.admin_reclaimed === true && proxyHeld(reclaim)) {
    return new Response(JSON.stringify({success:true,eligible:false,status:"cancelled",stock_status:"awaiting_provider_revocation"}),{headers:{...corsHeaders,"Content-Type":"application/json","Cache-Control":"no-store"}});
  }
  // A single static allocation only; never cancel an entire multi-proxy
  // purchase, a bundled CT allocation, or shared rotating credentials.
  const proxyCount = Array.isArray(raw.proxies?.data) ? raw.proxies.data.length : 0;
  const nestedCount = Array.isArray(raw.subscription?.proxies?.data) ? raw.subscription.proxies.data.length : 0;
  const hasIdentifier = !!(raw.fbflix_proxy_id || raw.webshare_proxy_id || raw.proxyfbflix_proxy_id || raw.proxy_address || raw.ip);
  if (!["proxyfbflix","webshare"].includes(reclaim.type) || !["active","expiring"].includes(reclaim.status)
    || proxyHeld(reclaim) || proxyCount > 1 || nestedCount > 1 || reclaim.included_in_ct_client_id || !hasIdentifier) {
    return proxyError("Somente proxies estáticos individuais, ativos e sem vínculo de contingência são elegíveis",409,corsHeaders);
  }
  if (action === "admin-cancel-proxy-preview") {
    return new Response(JSON.stringify({eligible:true,stock_status:"awaiting_provider_revocation"}),{headers:{...corsHeaders,"Content-Type":"application/json","Cache-Control":"no-store"}});
  }
  if (params.confirm !== true) return proxyError("Confirme o cancelamento",400,corsHeaders);
  const now = new Date().toISOString();
  const updatedRaw = {...redactProxyCredentials(raw), security_hold:true, admin_reclaimed:true,
    admin_reclaimed_at:now, admin_reclaimed_by:user.id,
    security_hold_reason:"admin_reclaimed_awaiting_provider_revocation"};
  // Exact row + optimistic version check; concurrent renewal/exchange cannot
  // silently overwrite or reclaim a different proxy. Trigger guards reuse.
  let update = supabaseAdmin.from("subscriptions").update({
    status:"cancelled",auto_renew:false,notifications_enabled:false,
    cancelled_at:now,updated_at:now,raw_data:updatedRaw,
  }).eq("id",reclaim.id).eq("user_id",target_user_id).eq("status",reclaim.status);
  update = reclaim.updated_at ? update.eq("updated_at",reclaim.updated_at) : update.is("updated_at",null);
  const {data: cancelled,error: cancelError} = await update.select("id").maybeSingle();
  if (cancelError || !cancelled) return proxyError("Cancelamento não aplicado; consulte a assinatura novamente",409,corsHeaders);
  console.log("[proxy-admin-reclaim] subscription="+reclaim.id+" actor="+user.id);
  return new Response(JSON.stringify({success:true,status:"cancelled",stock_status:"awaiting_provider_revocation"}),{headers:{...corsHeaders,"Content-Type":"application/json","Cache-Control":"no-store"}});
}
