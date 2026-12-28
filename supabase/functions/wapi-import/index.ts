import { guardStaffMfa } from "../_shared/staff-mfa.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ok = (d: unknown) => new Response(JSON.stringify(d), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 });
const err = (m: string, s = 400) => new Response(JSON.stringify({ error: m }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: s });

function digits(s: string): string {
  return (s || "").replace(/\D/g, "");
}

Deno.serve(async (req) => {
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const WAPI_TOKEN = Deno.env.get("WAPI_TOKEN");
  const WAPI_INSTANCE_ID = Deno.env.get("WAPI_INSTANCE_ID");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if (!WAPI_TOKEN || !WAPI_INSTANCE_ID) return err("W-API credentials not configured", 500);

  let body: any = {};
  try { body = await req.json(); } catch { /* empty body allowed */ }
  const debug: boolean = !!body.debug;
  const maxChats: number = Math.min(Math.max(Number(body.maxChats) || 50, 1), 200);
  const messagesPerChat: number = Math.min(Math.max(Number(body.messagesPerChat) || 30, 1), 200);
  const onlyUnread: boolean = !!body.onlyUnread;
  const targetPhone: string | null = body.phone ? digits(String(body.phone)) : null;

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  // History imports can disclose raw provider data in diagnostics. Never trust the caller's role.
  const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return err("Sessão obrigatória", 401);
  const trustedService = !!SUPABASE_SERVICE_ROLE_KEY && token === SUPABASE_SERVICE_ROLE_KEY;
  let privileged = trustedService;
  if (!trustedService) {
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    const uid = authData?.user?.id;
    if (authError || !uid) return err("Sessão inválida", 401);
    const { data: staff, error: staffError } = await admin.rpc("is_staff", { _user_id: uid });
    if (staffError || !staff) return err("Acesso negado", 403);
    const { data: isAdmin, error: roleError } = await admin.rpc("has_role", { _user_id: uid, _role: "admin" });
    if (roleError) return err("Acesso negado", 403);
    privileged = isAdmin === true;
    if (!privileged) {
      const { data: permissions, error: permError } = await admin.from("moderator_permissions").select("allowed_paths").eq("user_id", uid).maybeSingle();
      if (permError || !permissions?.allowed_paths?.includes("/admin/whatsapp-crm")) return err("Acesso ao CRM não autorizado", 403);
      if (debug) return err("Diagnóstico reservado à administração", 403);
      if (targetPhone) {
        const caller = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: "Bearer " + token } } });
        const { data: allowed, error: accessError } = await caller.rpc("can_access_whatsapp_phone", { _phone: targetPhone });
        if (accessError || allowed !== true) return err("Conversa reservada ao responsável", 403);
      }
    }
  }
  const WAPI_BASE = "https://api.w-api.app/v1";

  // Bucket "whatsapp-media" já existe — não criar em runtime (causava contenção no Postgres)

  async function wapiGet(path: string, params: Record<string, string | number | boolean> = {}) {
    const qs = new URLSearchParams({ instanceId: WAPI_INSTANCE_ID!, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    const res = await fetch(`${WAPI_BASE}${path}?${qs.toString()}`, {
      method: "GET",
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${WAPI_TOKEN}`, "Content-Type": "application/json" },
    });
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
    return { ok: res.ok, status: res.status, data };
  }

  // The provider documents chat listing, not the legacy history route.
  // Check API availability without mutating conversations or exposing chat data.
  if (body.action === "check-connection") {
    try {
      const response = await wapiGet("/chats/fetch-chats", {page:1,perPage:1});
      const data = response.data;
      const valid = Array.isArray(data) || Array.isArray(data?.chats) || Array.isArray(data?.data) || Array.isArray(data?.data?.chats);
      if (!response.ok || data?.error || data?.success === false || !valid) {
        console.warn("W-API chat check failed", response.status);
        return err("Não foi possível consultar a lista de conversas na W-API.", 502);
      }
      return ok({success:true,mode:"connection-check",history_available:false});
    } catch {
      return err("A W-API não respondeu à verificação de conversas.",502);
    }
  }
  // Logs are available on W-API PRO, for up to 30 days.
  // Only authenticated administrators can inspect or recover a page of historical events.
  if (body.action === "history-preview" || body.action === "history-recover") {
    if (!privileged) return err("Recuperação reservada à administração",403);
    const page = Number(body.page ?? 1);
    if (!Number.isSafeInteger(page) || page<1 || page>10000) return err("Página inválida");
    const limit=10;
    const isObj=(x:any)=>x!==null && typeof x==="object" && !Array.isArray(x);
    const decode=(x:any)=>{if(typeof x!=="string")return x; if(x.length>2000000)return null;try{return JSON.parse(x);}catch{return null;}};
    function findEvent(value:any,depth=0):any {
      const x=decode(value);
      if(!isObj(x)||depth>5)return null;
      if(typeof x.event==="string" && x.messageId && isObj(x.msgContent))return x;
      for(const key of ["payload","body","requestBody","request","data","log","webhookLog","content","json","webhookData","eventData"]) {
        const result=findEvent(x[key],depth+1);if(result)return result;
      }
      return null;
    }
    function validPhone(value:any):string|null {
      if(typeof value!=="string")return null;
      const m=value.trim().match(/^\+?([1-9][0-9]{7,14})(?:@(?:s\.whatsapp\.net|c\.us))?$/i);
      return m?m[1]:null;
    }
    function messageRow(event:any):any {
      if(!event||event.instanceId!==WAPI_INSTANCE_ID||event.isGroup!==false)return null;
      const name=String(event.event).toLowerCase();
      const outgoing=name==="webhookdelivery" && (event.fromMe===true||event.fromApi===true);
      const incoming=name==="webhookreceived" && event.fromMe===false;
      if(!incoming&&!outgoing)return null;
      const chatId=typeof event.chat?.id==="string"?event.chat.id:"";
      const phone=validPhone(chatId)||(incoming && /^[0-9]+@lid$/.test(chatId)?validPhone(event.sender?.id):null);
      if(!phone||phone===validPhone(event.connectedPhone)||typeof event.messageId!=="string"||!event.messageId.trim()||event.messageId.length>200)return null;
      const moment=Number(event.moment);
      if(!Number.isFinite(moment)||moment<=0)return null;
      const ms=moment<1e12?moment*1000:moment;
      if(ms<Date.now()-30*86400000||ms>Date.now()+300000)return null;
      const content=event.msgContent;
      if(content.protocolMessage||content.senderKeyDistributionMessage||content.secretEncryptedMessage)return null;
      const kinds=["image","audio","video","document","sticker"];
      const kind=kinds.find(k=>isObj(content[k+"Message"]))||"text";
      const node=content[kind+"Message"];
      const text=kind==="text"?(content.conversation??content.extendedTextMessage?.text):node?.caption;
      if(kind==="text"&&(typeof text!=="string"||!text.trim()))return null;
      const labels:Record<string,string>={image:"Imagem",audio:"Áudio",video:"Vídeo",document:"Documento",sticker:"Figurinha"};
      const message=kind==="text"?text:((typeof text==="string"&&text.trim()?text+"\n":"")+"["+labels[kind]+" — mídia original não recuperada]");
      return {phone,chat_id:chatId,wapi_message_id:event.messageId,from_me:outgoing,body:message,message_type:kind,created_at:new Date(ms).toISOString()};
    }
    try {
      const response=await wapiGet("/webhook/fetch-webhook-logs",{page,perPage:limit});
      const data=response.data;
      if(!response.ok||data?.error===true||data?.success===false)return err("Não foi possível consultar os logs da W-API (recurso PRO). HTTP "+response.status,502);
      const list=[data,data?.logs,data?.webhookLogs,data?.data,data?.data?.logs,data?.data?.webhookLogs,data?.data?.items,data?.items,data?.results].find(Array.isArray);
      if(!list)return ok({success:true,mode:"history-preview",supported:false,page,reason:"Formato dos logs ainda não reconhecido",response_keys:Object.keys(data||{}).slice(0,15)});
      if(list.length>50)return err("A W-API não respeitou o limite da página. Nenhuma mensagem importada.",502);
      // Some list responses contain only metadata. Use the documented detail endpoint
      // exclusively for IDs returned by the provider, never caller-supplied IDs.
      let unresolved=0;
      const rows:any[]=[];
      for(let offset=0;offset<list.length;offset+=3){
        const events=await Promise.all(list.slice(offset,offset+3).map(async(item:any)=>{
          const direct=findEvent(item);
          if(direct)return direct;
          const id=item?.id??item?._id??item?.logId??item?.insertedId;
          if(typeof id!=="string"||!(/^[a-zA-Z0-9_-]{1,100}$/).test(id))return null;
          try {
            const detail=await wapiGet("/webhook/get-webhook-log",{id});
            return detail.ok?findEvent(detail.data):null;
          }catch{return null;}
        }));
        for(const ev of events){if(!ev){unresolved++;continue;}const row=messageRow(ev);if(row)rows.push(row);}
      }
      const unique=[...new Map(rows.map(row=>[row.wapi_message_id,row])).values()];
      let eligible:any[]=[];
      let existingCount=0;
      if(unique.length){
        const [convos,messages]=await Promise.all([
          admin.from("whatsapp_conversations").select("phone").in("phone",[...new Set(unique.map(x=>x.phone))]),
          admin.from("whatsapp_messages").select("wapi_message_id").in("wapi_message_id",unique.map(x=>x.wapi_message_id))
        ]);
        if(convos.error||messages.error)return err("Não foi possível verificar duplicidades e conversas existentes",500);
        const phones=new Set((convos.data||[]).map(x=>x.phone));
        const ids=new Set((messages.data||[]).map(x=>x.wapi_message_id));
        existingCount=unique.filter(x=>ids.has(x.wapi_message_id)).length;
        eligible=unique.filter(x=>phones.has(x.phone)&&!ids.has(x.wapi_message_id));
      }
      let saved={inserted:0,duplicates:0,skipped:0};
      if(body.action==="history-recover"&&eligible.length){
        const {data:result,error}=await admin.rpc("crm_wa_recover_history",{p_rows:eligible});
        if(error){console.error("History recovery RPC failed",error.code);return err("Falha ao gravar o lote histórico",500);}
        saved=result;
      }
      const totalPages=Number(data?.totalPages??data?.data?.totalPages??data?.pagination?.totalPages);
      const hasMore=Number.isSafeInteger(totalPages)&&totalPages>0?page<totalPages:list.length>=limit;
      return ok({success:true,mode:body.action,supported:true,page,has_more:hasMore,logs:list.length,recognized:unique.length,unresolved,existing:existingCount,eligible:eligible.length,media_without_file:eligible.filter(x=>x.message_type!=="text").length,other_or_unmatched:Math.max(0,list.length-unresolved-existingCount-eligible.length),...saved});
    } catch(e) {
      console.error("W-API history check failed",e instanceof Error?e.name:"unknown");
      return err("Falha ao consultar histórico. Nenhuma confirmação de recuperação foi recebida.",502);
    }
  }
  // Do not repeatedly call an unsupported endpoint or report a false import success.
  return err("A consulta direta de histórico não está disponível nesta integração. Novas mensagens chegam por webhook.",501);
});
