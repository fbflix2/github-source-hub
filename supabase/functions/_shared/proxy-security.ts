// All provider-level operations require an authenticated admin or a trusted service caller.
// Never infer privileges from token size, body flags, or user-supplied account identifiers.
export function proxyError(message: string, status: number, cors: Record<string,string>): Response {
 return new Response(JSON.stringify({error:message}), {status,headers:{...cors,"Content-Type":"application/json"}});
}
export function serviceAuthorized(req: Request): boolean {
 const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1]?.trim();
 const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();
 return !!key && !!token && token === key;
}
async function constantTimeEqual(a: string,b: string): Promise<boolean> {
 if (!a || !b || a.length!==64 || b.length!==64) return false;
 const enc = new TextEncoder();
 const [ad,bd] = await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(a)),crypto.subtle.digest("SHA-256",enc.encode(b))]);
 let diff = 0;
 const av=new Uint8Array(ad),bv=new Uint8Array(bd);
 for(let i=0;i<av.length;i++) diff|=av[i]^bv[i];
 return diff===0;
}
export async function internalProxyAuthorized(req: Request,admin:any): Promise<boolean> {
 if (serviceAuthorized(req)) return true;
 const presented=req.headers.get("x-proxy-internal-secret");
 if(!presented || !/^[a-f0-9]{64}$/.test(presented)) return false;
 const {data,error}=await admin.from("proxy_security_secret").select("secret").eq("singleton",true).maybeSingle();
 return !error && !!data?.secret && await constantTimeEqual(presented,data.secret);
}
export async function activeProxyUser(admin:any,userId:string): Promise<boolean> {
 if(!userId) return false;
 const {data,error}=await admin.from("profiles").select("status").eq("user_id",userId).maybeSingle();
 return !error && data?.status === "active";
}
export async function adminProxyAuthorized(req: Request,admin:any): Promise<boolean> {
 if(await internalProxyAuthorized(req,admin)) return true;
 const token=req.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1]?.trim();
 if(!token) return false;
 const {data:{user},error}=await admin.auth.getUser(token);
 if(error||!user?.id||!(await activeProxyUser(admin,user.id))) return false;
 const {data:allowed,error:roleErr}=await admin.rpc("has_role",{_user_id:user.id,_role:"admin"});
 return !roleErr && allowed===true;
}
export async function proxyIsAdmin(admin:any,userId?:string): Promise<boolean> {
 if(!userId) return false;
 const {data,error}=await admin.rpc("has_role",{_user_id:userId,_role:"admin"});
 return !error && data===true;
}
export function eligibleProxySubscription(sub:any): boolean {
 return !!sub && ["active","expiring"].includes(sub.status)
  && sub.raw_data?.security_hold!==true && sub.raw_data?.security_hold!=="true"
  && (!sub.end_date || new Date(sub.end_date).getTime()>Date.now());
}
export function proxyHeld(sub:any): boolean {
 return sub?.raw_data?.security_hold===true || sub?.raw_data?.security_hold==="true";
}
export async function paidProxyOrder(admin:any,orderId:string): Promise<boolean> {
 const {data,error}=await admin.rpc("proxy_order_has_payment",{p_order:orderId});
 if(error) throw new Error("Não foi possível verificar pagamento");
 return data===true;
}
export async function paidProxyClaim(admin:any,args:{userId:string,orderId:string,productId:string,quantity:number,kind:string,itemId?:string}) {
 const {data,error}=await admin.rpc("proxy_claim_paid_allocation",{p_user:args.userId,p_order:args.orderId,p_product:args.productId,p_qty:args.quantity,p_kind:args.kind,p_item:args.itemId||null});
 if(error) throw new Error(error.message || "Alocação não autorizada");
 return data;
}
export async function completeProxyClaim(admin:any,orderId:string,scopeId:string,kind:string) {
 const {error}=await admin.from("proxy_allocation_claims").update({completed_at:new Date().toISOString()})
 .eq("order_id",orderId).eq("scope_id",scopeId).eq("kind",kind);
 if(error) throw new Error("Assinatura registrada, mas confirmação de entrega pendente; contate o suporte.");
}
export async function assertProxyProductOrder(admin:any,p:{userId:string,orderId:string,productId?:string,quantity?:number,kind:string}) {
 const {data:o,error}=await admin.from("orders").select("id,user_id,total,status,payment_method").eq("id",p.orderId).maybeSingle();
 if(error || !o || o.user_id!==p.userId || !["pending","processing","completed","paid","pending_fulfillment","delivered"].includes(o.status) || !(Number(o.total)>0)) throw new Error("Pedido inválido");
 const {data:items,error:itemError}=await admin.from("order_items").select("product_id,quantity,products:product_id(id,external_id,icon_type,tags)").eq("order_id",o.id);
 const own=(items||[]).filter((i:any)=>p.productId?i.product_id===p.productId:true);
 if(itemError||!own.length||!items?.length) throw new Error("Produto não localizado no pedido");
 // Direct checkout must be a single proxy product; mixed orders use the generic checkout receipt + allocation route.
 const itemProductId=own[0].product_id;
 const itemProduct=own[0].products;
 if(items.some((i:any)=>i.product_id!==itemProductId)||!itemProduct || itemProduct.icon_type!=="proxy") throw new Error("Use o checkout do carrinho para múltiplos produtos");
 const qty=own.reduce((a:number,i:any)=>a+Number(i.quantity||0),0);
 if(!Number.isInteger(qty)||qty<=0||qty>100||p.quantity===undefined||Number(p.quantity)!==qty) throw new Error("Quantidade não corresponde ao pedido");
 const rotating=(itemProduct.tags||[]).some((t:string)=>String(t).toLowerCase()==="rotativo");
 if((p.kind==="proxybr")!==!!itemProduct.external_id || (p.kind==="rotating")!==rotating) throw new Error("Tipo de proxy incompatível");
 return {order:o,product:itemProduct,quantity:qty};
}
export async function ensureProxyPurchasePaid(admin:any,p:{userId:string,orderId:string,requireExistingPayment?:boolean}) {
 if(await paidProxyOrder(admin,p.orderId)) return;
 if(p.requireExistingPayment) throw new Error("Pagamento ainda não confirmado");
 const {data:o,error}=await admin.from("orders").select("payment_method").eq("id",p.orderId).maybeSingle();
 if(error||!o||o.payment_method!=="saldo") throw new Error("Pedido não é compra com saldo");
 const {data:wallet,error:walletErr}=await admin.rpc("finance_debit_wallet_order",{p_user:p.userId,p_order:p.orderId});
 if(walletErr||!wallet) throw new Error(walletErr?.message||"Pagamento em saldo não autorizado");
 if(!await paidProxyOrder(admin,p.orderId)) throw new Error("Pagamento ainda não confirmado");
}
export async function reserveProxyRenewal(admin:any,p:{userId:string,subscriptionId:string,observedEnd:string|null,proxyIndex:number,amount:number}) {
 const {data,error}=await admin.rpc("finance_reserve_proxy_renewal",{p_user:p.userId,p_subscription:p.subscriptionId,p_observed_end:p.observedEnd||null,p_proxy_index:p.proxyIndex,p_amount:p.amount});
 if(error||!data?.order_id) throw new Error(error?.message||"Renovação não autorizada");
 return data.order_id as string;
}
export async function completeProxyRenewal(admin:any,orderId:string) {
 const {error}=await admin.from("orders").update({status:"completed",updated_at:new Date().toISOString()}).eq("id",orderId).eq("status","pending_fulfillment");
 if(error) throw new Error("Renovação registrada; confirmação financeira pendente");
}
