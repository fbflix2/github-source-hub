import { createClient } from "npm:@supabase/supabase-js@2";
import { verifiedAal } from "../_shared/staff-mfa.ts";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization,x-client-info,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS","Cache-Control":"no-store"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const API="https://api.openpix.com.br/api/v1";
const bounded=(url:string,init:RequestInit={})=>fetch(url,{...init,signal:AbortSignal.timeout(12000)});
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return reply({error:"Método inválido"},405);
 const url=Deno.env.get("SUPABASE_URL")!, service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, appId=Deno.env.get("OPENPIX_APP_ID");
 const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const token=req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
 if(!appId)return reply({error:"Integração da OpenPix indisponível"},503);
 try{
  const body=await req.json();
  if(!["preview","execute","check"].includes(body.mode)||typeof body.order_id!=="string"||!UUID.test(body.order_id))return reply({error:"Pedido ou modo inválido"},400);
  let adminId:string;
  const cronKey=req.headers.get("X-Refund-Cron-Key");
  if(cronKey){
   if(body.mode!=="check")return reply({error:"Agendador somente consulta devoluções existentes."},403);
   const {data,error}=await db.rpc("openpix_refund_poll_authorize",{p_secret:cronKey,p_order:body.order_id});
   if(error||!data)return reply({error:"Agendador não autorizado"},403);
   adminId=data;
  }else{
   if(!token||token===service)return reply({error:"Sessão administrativa obrigatória"},401);
   const {data:{user},error:authError}=await db.auth.getUser(token);
   if(authError||!user)return reply({error:"Sessão inválida"},401);
   const {data:isAdmin,error:roleError}=await db.rpc("has_role",{_user_id:user.id,_role:"admin"});
   if(roleError||!isAdmin||verifiedAal(token)!=="aal2")return reply({error:"Estorno exige administrador com autenticação de dois fatores."},403);
   adminId=user.id;
  }
  const context=async(reserve=false)=>{
   const {data,error}=await db.rpc("openpix_order_refund_context",{p_order:body.order_id,p_admin:adminId,p_reserve:reserve});
   if(error||!data)throw new Error(error?.message||"Pedido não conciliado");
   return data;
  };
  let c=await context();
  const providerHeaders={Authorization:appId,"Content-Type":"application/json"};
  const path=API+"/charge/"+encodeURIComponent(c.payment_id);
  const chargeRes=await bounded(path,{headers:providerHeaders});
  if(!chargeRes.ok)return reply({error:"Não foi possível consultar a cobrança original na OpenPix."},409);
  const charge=(await chargeRes.json())?.charge;
  if(!charge||charge.correlationID!==c.payment_id||![charge.identifier,charge.transactionID].includes(c.charge_id)||Number(charge.value)!==Number(c.amount_cents)||!["COMPLETED","REFUNDED"].includes(charge.status))return reply({error:"Identidade, situação ou valor da cobrança diverge. Nenhuma devolução foi executada."},409);
  const list=async()=>{
   const r=await bounded(path+"/refund",{headers:providerHeaders});if(!r.ok)throw new Error("Não foi possível consultar devoluções anteriores");
   const x=await r.json();if(!Array.isArray(x.refunds))throw new Error("Resposta de devoluções não reconhecida");return x.refunds;
  };
  let refunds=await list();
  let own=refunds.find((r:any)=>r.correlationID===c.correlation_id);
  const other=refunds.filter((r:any)=>r.correlationID!==c.correlation_id&&!["FAILED","CANCELLED","ERROR"].includes(String(r.status)));
  // A manually performed, full provider refund can reconcile a previously
  // reserved order; never POST again when ANY previous refund exists.
  const external=(c.status!=="not_started"&&!own&&other.length===1&&
    Number(other[0].value)===Number(c.amount_cents)&&typeof other[0].correlationID==="string"&&
    ["IN_PROCESSING","CONFIRMED"].includes(other[0].status))?other[0]:null;
  if(external)own=external;
  if(other.length&&!external)return reply({error:"Já existe outra devolução na OpenPix para esta cobrança. Não será repetida.",previous_refunds:other.length},409);
  if(own&&Number(own.value)!==Number(c.amount_cents))return reply({error:"Valor da devolução anterior diverge. Concilie antes de continuar."},409);
  const checked=async(seen:boolean,correlation?:string,http?:number)=>{
    if(c.status!=="not_started")await db.rpc("openpix_order_refund_provider_check",{p_order:c.order_id,p_seen:seen,p_correlation:correlation||null,p_http:http||null});
  };
  await checked(!!own,own?.correlationID);
  const snapshot=()=>({success:true,code:c.code,amount_cents:c.amount_cents,status:c.status,notice_status:c.notice_status,receipt_ready:!!c.receipt_path,provider_seen:!!own,checked_at:new Date().toISOString(),provider_http_status:c.provider_http_status||null});
  if(body.mode==="preview")return reply(snapshot());
  if(body.mode==="execute"){
   if(body.expected_amount_cents!==c.amount_cents||body.confirm_code!==c.code)return reply({error:"Confirme o código e o valor do pedido."},409);
   // Every repeat request becomes a read-only consultation.
   if(c.status!=="not_started")return reply(snapshot());
   if(own||other.length)return reply({error:"Já existe uma devolução registrada na OpenPix; não repita."},409);
   c=await context(true);
   if(!c.newly_reserved)return reply(snapshot());
   try{
    const r=await bounded(path+"/refund",{method:"POST",headers:providerHeaders,body:JSON.stringify({correlationID:c.correlation_id,value:c.amount_cents,comment:"Estorno do pedido "+c.code})});
    const x=await r.json().catch(()=>null);
    if(r.ok&&x?.refund?.correlationID===c.correlation_id&&Number(x.refund.value)===Number(c.amount_cents)){
      own=x.refund;await checked(true,own.correlationID,r.status);
    }else{
      await checked(false,undefined,r.status);
      await db.rpc("openpix_order_refund_result",{p_order:c.order_id,p_correlation:c.correlation_id,p_status:"unknown"});
      return reply({...snapshot(),status:"unknown",provider_http_status:r.status,warning:"A OpenPix não confirmou a solicitação. Apenas consulte; não repita."});
    }
   }catch{await db.rpc("openpix_order_refund_result",{p_order:c.order_id,p_correlation:c.correlation_id,p_status:"unknown"});return reply({...snapshot(),status:"unknown"});}
  }
  if(c.status==="not_started")return reply(snapshot());
  if(!own)return reply(snapshot());
  if(own.status==="IN_PROCESSING"){
   await new Promise(r=>setTimeout(r,1800));
   try{const refreshed=await list();own=refreshed.find((r:any)=>r.correlationID===own.correlationID)||own;}catch{}
  }
  await checked(true,own.correlationID);
  if(Number(own.value)!==Number(c.amount_cents))return reply({error:"Valor de devolução não conciliado."},409);
  const confirmed=own.status==="CONFIRMED"&&typeof own.endToEndId==="string"&&own.endToEndId.length>=15;
  const status=confirmed?"confirmed":own.status==="IN_PROCESSING"?"processing":["FAILED","CANCELLED","ERROR"].includes(own.status)?"failed":"unknown";
  const {error:resultError}=await db.rpc("openpix_order_refund_result",{p_order:c.order_id,p_correlation:c.correlation_id,p_status:status,p_end_to_end:confirmed?own.endToEndId:null});
  if(resultError)return reply({error:"Resposta da OpenPix recebida, mas conciliação local pendente. Não repita a devolução."},500);
  if(!confirmed)return reply({...snapshot(),status,provider_seen:true});
  // Send only the provider-issued receipt, never a generated substitute.
  let receiptReady=!!c.receipt_path, noticeStatus=c.notice_status, receiptPath=c.receipt_path;
  if(!receiptReady){
   try{
    const pdf=await bounded(API+"/receipt/pix-refund/"+encodeURIComponent(own.endToEndId),{headers:{Authorization:appId}});
    if(pdf.ok){
     const bytes=new Uint8Array(await pdf.arrayBuffer());
     if(bytes.length>5&&bytes.length<=5242880&&new TextDecoder().decode(bytes.slice(0,5))==="%PDF-"){
      receiptPath=c.order_id+"/"+c.correlation_id+".pdf";
      const {error}=await db.storage.from("fbflix-refund-receipts").upload(receiptPath,bytes,{contentType:"application/pdf",upsert:true});receiptReady=!error;
     }
    }
   }catch{}
  }
  let receiptUrl:string|null=null;
  if(receiptReady&&receiptPath){
   const {data:signed}=await db.storage.from("fbflix-refund-receipts").createSignedUrl(receiptPath,86400);
   receiptUrl=signed?.signedUrl||null;
   if(receiptUrl&&noticeStatus==="pending"){
    const {data:claimed}=await db.rpc("openpix_refund_notice_claim",{p_order:c.order_id,p_receipt:receiptPath});
    if(claimed){
     noticeStatus="unknown";let providerId:string|null=null;
     try{
      const phone=String(c.phone||"").replace(/\D/g,"");
      if(!/^[0-9]{10,15}$/.test(phone))noticeStatus="skipped";
      else{
       const name=String(c.client_name||"").trim().split(/\s+/)[0]||"cliente";
       const amount=(Number(c.amount_cents)/100).toFixed(2).replace(".",",");
       const message="Olá, "+name+"! A OpenPix confirmou a devolução de R$ "+amount+" referente ao pedido "+c.code+" para o pagador original.\n\nComprovante oficial (link válido por 24 horas): "+receiptUrl+"\n\nEquipe FBFLIX";
       const wa=await bounded(url+"/functions/v1/wapi-send",{method:"POST",headers:{Authorization:"Bearer "+service,"Content-Type":"application/json"},body:JSON.stringify({action:"send-text",phone:c.phone,user_id:c.user_id,event_key:"openpix_refund_confirmed",metadata:{order_id:c.order_id,refund_correlation_id:c.correlation_id},message})});
       const result=await wa.json().catch(()=>null);
       if(wa.ok&&result?.success===true){noticeStatus="sent";providerId=result.messageId||null;}else if(wa.status>=400&&wa.status<500)noticeStatus="failed";
      }
     }catch{}
     await db.rpc("openpix_refund_notice_finish",{p_order:c.order_id,p_notice_status:noticeStatus,p_provider_id:providerId});
    }
   }
  }
  return reply({success:true,status:"confirmed",code:c.code,amount_cents:c.amount_cents,receipt_ready:receiptReady,receipt_url:cronKey?null:receiptUrl,notice_status:noticeStatus,provider_seen:true,checked_at:new Date().toISOString()});
 }catch(e){return reply({error:e instanceof Error?e.message:"Não foi possível concluir a operação"},409);}
});
