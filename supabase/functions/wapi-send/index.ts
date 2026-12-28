import { guardStaffMfa } from "../_shared/staff-mfa.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

declare const EdgeRuntime: { waitUntil: (p: Promise<unknown>) => void };

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function ok(data: unknown) {
  return new Response(JSON.stringify(data), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status: 200,
  });
}

function err(msg: string, status = 400) {
  return new Response(JSON.stringify({ error: msg }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    status,
  });
}

// Normalizes phone: strips non-digits, only adds BR country code (55) if the
// stored number looks like a Brazilian local number (10-11 digits without country code).
// International numbers (starting with +1, +44, etc.) are kept as-is after stripping.
function normalizePhone(raw: string): string {
  let digits = raw.replace(/\D/g, "");
  // If the original string starts with "+" it's already international — keep digits as-is
  if (raw.trim().startsWith("+")) return digits;
  // Brazilian numbers without country code are 10 or 11 digits
  if (!digits.startsWith("55") && digits.length <= 11) digits = "55" + digits;
  return digits;
}

async function safeJson(res: Response): Promise<{ ok: boolean; status: number; data: any; raw?: string }> {
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: res.status, data: null, raw: text.slice(0, 500) };
  }
}

Deno.serve(async (req) => {
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const WAPI_TOKEN = Deno.env.get("WAPI_TOKEN");
  const WAPI_INSTANCE_ID = Deno.env.get("WAPI_INSTANCE_ID");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  if (!WAPI_TOKEN || !WAPI_INSTANCE_ID) {
    return err("W-API credentials not configured", 500);
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const WAPI_BASE = `https://api.w-api.app/v1`;

   async function wapiRequest(endpoint: string, payload: any, method = "POST") {
     let url = `${WAPI_BASE}${endpoint}`;
     const params = new URLSearchParams();
     params.append("instanceId", WAPI_INSTANCE_ID!);
 
     if (method === "GET" && payload) {
       for (const [key, value] of Object.entries(payload)) {
         params.append(key, String(value));
       }
     }
 
     url += `?${params.toString()}`;
 
     const options: RequestInit = {
       method,
       headers: {
         "Content-Type": "application/json",
         Authorization: `Bearer ${WAPI_TOKEN}`,
       },
     };
 
     if (method !== "GET" && payload) {
       options.body = JSON.stringify(payload);
     }
 
     const res = await fetch(url, options);
     const result = await safeJson(res);
     console.log(`W-API ${method} [${result.status}]: ${JSON.stringify(result.data || result.raw?.slice(0, 200))}`);
     return { ...result, url };
   }
 
  async function wapiSendText(phone: string, message: string, simulate = true, replyId?: string) {
    if (simulate) {
      await wapiSendPresence(phone, "composing");
      await new Promise(r => setTimeout(r, 1000 + Math.random() * 1000));
    }
    return wapiRequest("/message/send-text", { phone, message, ...(replyId ? {messageId:replyId} : {}) });
  }

  async function wapiSendImage(phone: string, imageUrl: string, caption?: string) {
    return wapiRequest("/message/send-image", { phone, image: imageUrl, caption: caption || "" });
  }

  async function wapiSendAudio(phone: string, audioUrl: string, ptt = true, simulate = true, replyId?: string) {
    if (simulate) {
      await wapiSendPresence(phone, "recording");
      await new Promise(r => setTimeout(r, 3000 + Math.random() * 2000));
    }
    return wapiRequest("/message/send-audio", { phone, audio: audioUrl, ptt, ...(replyId ? {messageId:replyId} : {}) });
  }

  async function wapiSendVideo(phone: string, videoUrl: string, caption?: string) {
    return wapiRequest("/message/send-video", { phone, video: videoUrl, caption: caption || "" });
  }

  async function wapiSendPresence(phone: string, presence: "composing" | "recording" | "available") {
    // Common W-API endpoint for presence simulation
    return wapiRequest("/message/send-presence", { phone, presence }).catch(e => {
      console.error("Presence update failed:", e);
      return { ok: false };
    });
  }

  async function wapiSendButton(phone: string, message: string, buttons: Array<{ id: string; text: string }>, title?: string, footer?: string) {
    // W-API removed native button support. Send as formatted text with button labels instead.
    const buttonLabels = buttons.map((b, i) => `▶ ${b.text}`).join("\n");
    const fullMessage = `${title ? `*${title}*\n\n` : ""}${message}${footer ? `\n\n_${footer}_` : ""}\n\n${buttonLabels}`;
    return wapiSendText(phone, fullMessage);
  }

  async function wapiCheckStatus() {
    const url = `${WAPI_BASE}/instance/status-instance?instanceId=${WAPI_INSTANCE_ID}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${WAPI_TOKEN}`, "Content-Type": "application/json" },
    });
    return { ...(await safeJson(res)), url };
  }

  function getMessageId(result: any) {
    // W-API returns different structures depending on the endpoint
    // Try WhatsApp native key first (used in webhook status callbacks)
    const d = result.data;
    const waId = d?.key?.id || d?.message?.key?.id || d?.messageId || d?.id || null;
    if (d) console.log("W-API response keys:", JSON.stringify({ keys: Object.keys(d), keyId: d?.key?.id, id: d?.id, messageId: d?.messageId }).slice(0, 300));
    return waId;
  }

  async function processSingleMessage(log: any) {
    try {
      let result;
      const meta = log.metadata || {};
      if (log.message_type === "image" && log.image_url) {
        result = await wapiSendImage(log.phone, log.image_url, log.message_sent);
      } else if (log.message_type === "audio" && log.audio_url) {
        result = await wapiSendAudio(log.phone, log.audio_url);
      } else if (log.message_type === "button" && meta.buttons?.length) {
        result = await wapiSendButton(log.phone, log.message_sent, meta.buttons, meta.title, meta.footer);
      } else {
        result = await wapiSendText(log.phone, log.message_sent);
      }

      await admin.from("whatsapp_logs").update({
        status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        updated_at: new Date().toISOString()
      }).eq("id", log.id);
      
      return result.ok;
    } catch (e) {
      console.error(`Send failed for log ${log.id}: ${e}`);
      await admin.from("whatsapp_logs").update({
        status: "failed",
        error_message: String(e),
        updated_at: new Date().toISOString()
      }).eq("id", log.id);
      return false;
    }
  }

  // Envio em background (usado por send-expiring-alerts via EdgeRuntime.waitUntil)
  async function sendMessagesInBackground(queue: Array<{ phone: string; message: string; logData: any }>) {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      try {
        const result = await wapiSendText(item.phone, item.message);
        await admin.from("whatsapp_logs").insert({
          template_id: item.logData?.template_id || null,
          user_id: item.logData?.user_id || null,
          phone: item.phone,
          message_sent: item.message,
          status: result.ok ? "sent" : "failed",
          wapi_message_id: getMessageId(result),
          error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
          event_key: item.logData?.event_key || null,
          metadata: item.logData?.metadata || {},
          message_type: "text",
        });
        console.log(`[bg-send] ${result.ok ? "sent" : "failed"} -> ${item.phone}`);
      } catch (e) {
        console.error(`[bg-send] exception for ${item.phone}: ${e}`);
        await admin.from("whatsapp_logs").insert({
          template_id: item.logData?.template_id || null,
          user_id: item.logData?.user_id || null,
          phone: item.phone,
          message_sent: item.message,
          status: "failed",
          error_message: String(e),
          event_key: item.logData?.event_key || null,
          metadata: item.logData?.metadata || {},
          message_type: "text",
        });
      }
      // Jitter entre mensagens (5-15s) para comportamento natural
      if (i < queue.length - 1) {
        await new Promise((r) => setTimeout(r, 5000 + Math.random() * 10000));
      }
    }
  }

   try {
     const body = await req.json();
     const { action } = body;


     // Page delivery confirmation produces only the fixed transactional notice.
     // The operator cannot select an arbitrary recipient, message or order.
     if (action === "confirm-page-delivery") {
       const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
       if (!token) return err("Sessão obrigatória",401);
       const {data:auth,error:authError}=await admin.auth.getUser(token);
       const uid=auth?.user?.id;
       if (authError||!uid) return err("Sessão inválida",401);
       const {data:staff,error:staffError}=await admin.rpc("is_staff",{_user_id:uid});
       if(staffError||!staff) return err("Acesso negado",403);
       if(typeof body.request_id!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id)
          ||typeof body.page_name!=="string"||body.page_name.trim().length<1||body.page_name.length>200) return err("Solicitação inválida",400);
       const {data:claim,error:claimError}=await admin.rpc("confirm_page_and_claim_notice",{p_request:body.request_id,p_operator:uid,p_page_name:body.page_name});
       if(claimError||!claim?.confirmed) return err(claimError?.message||"Não foi possível confirmar a página",409);
       if(!claim.claimed) return ok({success:true,confirmed:true,notice_status:claim.notice_status});
       let noticeStatus="unknown", providerId:string|null=null;
       try {
         const result=await wapiSendText(claim.phone,claim.message,false);
         providerId=getMessageId(result);
         if(result.ok&&result.data?.error!==true&&result.data?.success!==false) noticeStatus="sent";
         else if(result.status>=400&&result.status<500||result.data?.error===true||result.data?.success===false) noticeStatus="failed";
       } catch { /* Provider may have accepted a timed-out request. No automatic retry. */ }
       const {error:finishError}=await admin.rpc("finish_page_delivery_notice",{p_request:body.request_id,p_status:noticeStatus,p_provider_id:providerId});
       if(noticeStatus==="sent") {
         const {error:threadError}=await admin.from("whatsapp_messages").insert({
           phone:claim.phone,wapi_message_id:providerId,direction:"out",from_me:true,body:claim.message,message_type:"text",status:"sent"
         });
         if(threadError&&threadError.code!=="23505") console.error("Page delivery CRM audit failed:",threadError.code);
       }
       return ok({success:true,confirmed:true,notice_status:finishError?"unknown":noticeStatus});
     }

     // Safe BM transactional notice: recipient, message and audit are derived server-side.
     if (action === "safe-bm-notice") {
       const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
       if (!token) return err("Sessão obrigatória", 401);
       const { data: authData, error: authError } = await admin.auth.getUser(token);
       const uid = authData?.user?.id;
       if (authError || !uid) return err("Sessão inválida", 401);
       const [{ data: staff, error: staffError }, { data: isAdmin, error: roleError }] = await Promise.all([
         admin.rpc("is_staff", { _user_id: uid }), admin.rpc("has_role", { _user_id: uid, _role: "admin" }),
       ]);
       if (staffError || roleError || !staff) return err("Acesso negado", 403);
       if (!isAdmin) {
         const { data: permission, error: permissionError } = await admin.from("moderator_permissions").select("allowed_paths").eq("user_id", uid).maybeSingle();
         if (permissionError || !permission?.allowed_paths?.includes("/admin/safe-bm")) return err("Acesso ao Safe BM não autorizado", 403);
       }
       const kind = body.notice_type;
       if (!["expired", "restricted"].includes(kind) || !["preview", "send"].includes(body.mode) || typeof body.vault_id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.vault_id)) return err("Solicitação inválida", 400);
       const { data: vault, error: vaultError } = await admin.from("safe_bm_vaults").select("id,user_id,bm_name,status,billing_status,protection_start,last_billing_at,next_billing_at").eq("id", body.vault_id).maybeSingle();
       if (vaultError || !vault) return err("BM não encontrada", 404);
       const { data: client, error: clientError } = await admin.from("profiles").select("full_name,phone,reseller_id").eq("user_id", vault.user_id).maybeSingle();
       if (clientError || !client) return err("Cadastro do cliente não localizado", 404);
       if (client.reseller_id) return err("Cliente vinculado a revendedor. Envio direto não autorizado.", 403);
       const rawPhone = (client.phone || "").trim();
       const phone = normalizePhone(rawPhone);
       if (!rawPhone || !/^[1-9]\d{9,14}$/.test(phone)) return err("Cliente sem número de WhatsApp válido", 422);
       const anchor = new Date(vault.last_billing_at || vault.protection_start);
       if (!Number.isFinite(anchor.getTime())) return err("Período de proteção inválido", 422);
       const next = new Date(anchor);
       const day = next.getUTCDate();
       next.setUTCDate(1);
       next.setUTCMonth(next.getUTCMonth() + 1);
       const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
       next.setUTCDate(Math.min(day, lastDay));
       const stored = vault.next_billing_at ? Date.parse(vault.next_billing_at) : 0;
       const expiry = new Date(Math.max(next.getTime(), Number.isFinite(stored) ? stored : 0));
       const expiryText = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day:"2-digit",month:"2-digit",year:"numeric" }).format(expiry);
       if (kind === "expired" && expiry.getTime() > Date.now()) return err("A assinatura ainda não está vencida. Atualize os dados e confira o período.", 409);
       const name = (client.full_name || "").trim().split(/\s+/)[0] || "cliente";
       const bm = vault.bm_name || "sua BM";
       const message = kind === "expired"
         ? `Olá, ${name}! Aqui é a equipe Safe BM da FBFLIX.\n\nO período de proteção registrado para a BM *${bm}* venceu em *${expiryText}*.\n\nPodemos reativar o Safe BM para a sua BM?`
         : `Olá, ${name}!\nIdentificamos uma restrição/desativação na BM *${bm}*, conforme a verificação da nossa equipe. Essa situação é diferente do vencimento da assinatura Safe BM. Orientamos consultar o status na Meta e entrar em contato com nosso suporte para orientações sobre os próximos passos.\n\nEquipe Safe BM | FBFLIX`;
       if (body.mode === "preview") return ok({ success: true, message, phone, client_name: client.full_name || "Cliente", bm_name: bm, expiry: expiryText });
       if (kind === "restricted" && body.confirmed_restriction !== true) return err("Confirme que a restrição foi verificada", 400);
       if (body.expected_message !== message || body.expected_phone !== phone) return err("Dados alterados. Abra a prévia novamente antes de enviar.", 409);
       if (typeof body.request_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.request_id)) return err("Identificador de envio inválido", 400);
       // Reserve the CRM conversation and audit row atomically before contacting WhatsApp.
       const { data: operatorDepartmentId, error: reservationError } = await admin.rpc("safebm_reserve_crm_notice", {
         p_vault: vault.id, p_operator: uid, p_phone: phone, p_kind: kind, p_request: body.request_id, p_message: message
       });
       if (reservationError || !operatorDepartmentId) {
         const conflict = reservationError?.code === "23505" || reservationError?.code === "P0001" || reservationError?.code === "42501";
         return err(reservationError?.code === "23505" ? "Este envio já foi solicitado" : conflict ? reservationError?.message || "Atendimento indisponível" : "Não foi possível atribuir a conversa no CRM", conflict ? 409 : 500);
       }
       try {
         const result = await wapiSendText(phone, message);
         const sent = result.ok && result.data?.error !== true && result.data?.success !== false;
         const messageId = getMessageId(result);
         const { error: updateError } = await admin.from("whatsapp_logs").update({status:sent?"sent":"failed",wapi_message_id:messageId,error_message:sent?null:"Falha no provedor WhatsApp"}).eq("id",body.request_id);
         if (!sent) return err("O provedor não confirmou o envio. Consulte o histórico antes de tentar novamente.",502);
         const { error: threadError } = await admin.from("whatsapp_messages").insert({phone,wapi_message_id:messageId,direction:"out",from_me:true,body:message,message_type:"text",status:"sent",sender_user_id:uid,sender_department_id:operatorDepartmentId});
         return ok({success:true,messageId,warning:updateError||threadError?"Enviado, mas houve falha ao atualizar o histórico.":null});
       } catch (e) {
         // An interrupted network request may have reached the provider. Do not mark it safe to retry.
         return err("Envio sem confirmação. Consulte o histórico do WhatsApp antes de reenviar.",502);
       }
     }


     if (action === "crm-edit-message") {
       const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
       if (!token) return err("Sessão obrigatória", 401);
       const {data: auth, error: authError} = await admin.auth.getUser(token);
       const uid = auth?.user?.id;
       if (authError || !uid) return err("Sessão inválida", 401);
       const [{data:staff,error:staffError},{data:isAdmin,error:adminError}] = await Promise.all([
         admin.rpc("is_staff",{_user_id:uid}),admin.rpc("has_role",{_user_id:uid,_role:"admin"})
       ]);
       if (staffError || adminError || !staff) return err("Acesso negado",403);
       if (!isAdmin) {
         const {data:perm,error:permError}=await admin.from("moderator_permissions").select("allowed_paths").eq("user_id",uid).maybeSingle();
         if (permError || !perm?.allowed_paths?.includes("/admin/whatsapp-crm")) return err("Acesso ao CRM não autorizado",403);
       }
       if (typeof body.message_id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.message_id) || typeof body.text !== "string" || typeof body.expected_body !== "string" || !body.text.trim() || body.text.length>4096) return err("Mensagem inválida");
       const {data:msg,error:msgError}=await admin.from("whatsapp_messages").select("id,phone,body,from_me,direction,message_type,wapi_message_id,created_at,sender_user_id,status").eq("id",body.message_id).maybeSingle();
       if (msgError || !msg || !msg.from_me || msg.direction!=="out" || msg.message_type!=="text" || !msg.wapi_message_id || !["sent","delivered","read"].includes(msg.status)) return err("Mensagem de texto enviada não encontrada",404);
       if (Date.now()-Date.parse(msg.created_at)>=15*60*1000 || !Number.isFinite(Date.parse(msg.created_at))) return err("O prazo de 15 minutos para edição terminou",409);
       if (!isAdmin) {
         const [{data:c,error:ce},{data:p,error:pe}]=await Promise.all([
           admin.from("whatsapp_conversations").select("assigned_to,department_id,crm_transfer_pending").eq("phone",msg.phone).maybeSingle(),
           admin.from("profiles").select("department_id").eq("user_id",uid).maybeSingle()
         ]);
         if (ce || pe || !p?.department_id || c?.assigned_to!==uid || c?.department_id!==p.department_id || c?.crm_transfer_pending || msg.sender_user_id!==uid) return err("Somente o autor responsável pela conversa pode editar a mensagem",403);
         const {data:d,error:de}=await admin.from("departments").select("id").eq("id",p.department_id).eq("active",true).maybeSingle();
         if (de || !d) return err("Departamento indisponível",403);
       }
       const {data:conv,error:convError}=await admin.from("whatsapp_conversations").select("client_user_id").eq("phone",msg.phone).maybeSingle();
       if (convError) return err("Não foi possível validar o cliente",500);
       if (conv?.client_user_id) {
         const {data:client,error:clientError}=await admin.from("profiles").select("reseller_id").eq("user_id",conv.client_user_id).maybeSingle();
         if (clientError || !client || client.reseller_id) return err("Edição não autorizada para este cliente",403);
       }
       if (msg.body!==body.expected_body) return err("Mensagem alterada. Atualize o CRM antes de editar.",409);
       const newText=body.text.trim();
       if (newText===msg.body) return err("Nenhuma alteração informada",409);
       const result=await wapiRequest("/message/edit-message",{phone:msg.phone,text:newText,messageId:msg.wapi_message_id});
       if (!result.ok || result.data?.error || result.data?.success===false) return err("WhatsApp não confirmou a edição. Confira o prazo e a disponibilidade da mensagem.",502);
       const {error:saveError}=await admin.rpc("crm_wa_record_edit",{p_id:msg.id,p_operator:uid,p_previous:msg.body,p_new:newText});
       if (saveError) return err("O provedor confirmou a edição, mas o histórico local não foi atualizado. Não repita sem conferir o WhatsApp.",500);
       return ok({success:true});
     }

     // Protect user-controlled send routes even when the caller omits crm_manual.
     // Scheduled queue and alert routes retain their existing internal integration.
     const directActions = ["send-text", "send-image", "send-audio", "send-video", "send-button"];
     const administrativeActions = ["send-template", "trigger-flow", "send-bulk", "fetch-contacts", "check-phone", "campaign-stats", "check-status"];
     const explicitCRM = body.event_key === "crm_manual" || !!body.sender_user_id || !!body.sender_department_id;
     const direct = directActions.includes(action);
     if (explicitCRM || direct || administrativeActions.includes(action)) {
       const token = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
       if (!token) return err("Operador não autenticado", 401);
       const trustedService = !!SUPABASE_SERVICE_ROLE_KEY && token === SUPABASE_SERVICE_ROLE_KEY;
       if (trustedService && explicitCRM) return err("Envio CRM exige sessão de operador", 403);
       if (!trustedService) {
         const { data: authData, error: authError } = await admin.auth.getUser(token);
         const uid = authData?.user?.id;
         if (authError || !uid) return err("Sessão inválida", 401);
         const { data: staff, error: staffError } = await admin.rpc("is_staff", { _user_id: uid });
         if (staffError || !staff) return err("Acesso negado", 403);
         const { data: isAdmin, error: adminError } = await admin.rpc("has_role", { _user_id: uid, _role: "admin" });
         if (adminError) return err("Não foi possível validar a permissão", 403);
         const crm = explicitCRM || (direct && !isAdmin);
         if (!crm && !isAdmin) return err("Ação reservada à administração", 403);
         if (crm) {
           if (!direct || typeof body.phone !== "string") return err("Ação CRM inválida", 400);
           const [{ data: profile, error: profileError }, { data: conversation, error: convoError }] = await Promise.all([
             admin.from("profiles").select("department_id,full_name").eq("user_id", uid).maybeSingle(),
             admin.from("whatsapp_conversations").select("assigned_to,department_id,client_user_id,crm_transfer_pending").eq("phone", normalizePhone(body.phone)).maybeSingle(),
           ]);
           const brandAdmin = isAdmin === true && uid === "51d84540-066d-4f6d-b06b-a4c6156474c3";
           if (profileError || convoError || !profile || (!brandAdmin && !profile.department_id) || conversation?.assigned_to !== uid || conversation?.department_id !== (brandAdmin ? null : profile.department_id)) return err("Assuma o atendimento no seu departamento antes de responder", 403);
           if (conversation.crm_transfer_pending) return err("Aceite a transferência antes de responder", 409);
           const { data: department, error: deptError } = brandAdmin ? {data:{name:"Fbflix"},error:null} : await admin.from("departments").select("name").eq("id", profile.department_id).eq("active", true).maybeSingle();
           if (deptError || !department || !profile.full_name?.trim()) return err("Departamento ou operador inválido", 403);
           body.event_key = "crm_manual";
           body.sender_user_id = uid;
           body.sender_department_id = brandAdmin ? null : profile.department_id;
           body.user_id = conversation.client_user_id;
           const firstName = profile.full_name.trim().split(/\s+/)[0];
           // Display-only brand signature for the designated administrator; routing remains unchanged.
           const signatureDepartment = isAdmin && uid === "51d84540-066d-4f6d-b06b-a4c6156474c3" ? "Fbflix" : department.name;
           const signature = `*${firstName}* | ${signatureDepartment}`;
           const legacySignatures = [...(brandAdmin ? [`${profile.full_name.trim()} | Comercial`, `${firstName} | Comercial`, `*${firstName}* | Comercial`] : []), `${profile.full_name.trim()} | ${department.name}`, `${firstName} | ${department.name}`, `*${firstName}*| ${department.name}`, `*${firstName}* | ${department.name}`, `*${firstName}*| ${signatureDepartment}`];
           const sign = (value: string) => {
             let content = value.trimStart();
             for (const prefix of [signature, ...legacySignatures]) {
               if (content === prefix) { content = ""; break; }
               if (content.startsWith(prefix + "\n\n")) { content = content.slice(prefix.length).trimStart(); break; }
             }
             return content ? `${signature}\n\n${content}` : signature;
           };
           if (["send-text", "send-button"].includes(action) && typeof body.message === "string" && body.message.trim()) body.message = sign(body.message.trim());
           if (["send-image", "send-video"].includes(action)) body.caption = sign(typeof body.caption === "string" ? body.caption.trim() : "");
         }
       }
     }

     let replyId: string | undefined;
     let replyRowId: string | null = null;
     if (body.reply_to_message_id != null) {
       if (body.event_key !== "crm_manual" || !["send-text","send-audio"].includes(action) || typeof body.reply_to_message_id !== "string") return err("Resposta vinculada inválida");
       const {data:original,error:originalError}=await admin.from("whatsapp_messages").select("id,wapi_message_id").eq("id",body.reply_to_message_id).eq("phone",normalizePhone(body.phone)).maybeSingle();
       if(originalError || !original?.wapi_message_id) return err("Mensagem original indisponível nesta conversa",409);
       replyId=original.wapi_message_id; replyRowId=original.id;
     }
     // ========= FIREWALL: clientes de revendedores nunca recebem WhatsApp da FBFlix =========
     const SEND_ACTIONS = ["send-text", "send-image", "send-audio", "send-video", "send-button", "send-template", "trigger-flow", "send-replacement-alert"];
     if (SEND_ACTIONS.includes(action) && body?.user_id) {
       const { data: bp } = await admin.from("profiles").select("reseller_id").eq("user_id", body.user_id).maybeSingle();
       if (bp?.reseller_id) {
         console.log(`[wapi-send] BLOCKED: user ${body.user_id} pertence ao revendedor ${bp.reseller_id} (${action}/${body.event_key || body.template_id || ""})`);
         return ok({ success: false, skipped: true, reason: "reseller_client" });
       }
     }
 
     // ========= ACTION: fetch-contacts =========
      if (action === "fetch-contacts") {
        const { page = 1, perPage = 50, forceFallback = false } = body;
        
        if (!forceFallback) {
          const result = await wapiRequest("/contacts/fetch-contacts", { page, perPage }, "GET");
          if (result.ok && result.data && (result.data.contacts || result.data.data)) {
           const data = result.data;
           const rawContacts = data?.contacts || data?.data || data || [];
           const normalized = Array.isArray(rawContacts) ? rawContacts.map((c: any) => ({
             id: c.id || c.jid || "",
             name: c.name || c.notify || c.pushName || c.verifiedName || c.verifiedBizName || "",
             pushName: c.pushName || c.notify || c.name || "",
             verifiedName: c.verifiedName || c.verifiedBizName || "",
             profilePicUrl: c.profilePicture || c.profilePicUrl || c.imgUrl || c.avatar || null,
             labels: c.labels || [],
           })) : [];
           
           return ok({
             contacts: normalized,
             totalContacts: data?.totalContacts || normalized.length,
             totalPages: data?.totalPages || 1,
             currentPage: data?.currentPage || page,
             _source: "primary"
            });
          }
        }
 
         // Fallback or Forced: paginate through all fetch-chats pages to collect individual contacts
         console.log(forceFallback ? "Forced fallback to fetch-chats" : "fetch-contacts failed, falling back to fetch-chats");
        const allContacts: any[] = [];
        let currentPage = 1;
        const maxPages = 30; // safety limit
        while (currentPage <= maxPages) {
          const chatsResult = await wapiRequest("/chats/fetch-chats", { page: currentPage, perPage: 50 }, "GET");
          if (!chatsResult.ok) break;
          const chatsData = chatsResult.data;
          const rawChats = chatsData?.chats || chatsData || [];
          if (!Array.isArray(rawChats) || rawChats.length === 0) break;

          for (const c of rawChats) {
            const id = c?.id || "";
            if (id.includes("@g.us") || id.includes("@broadcast") || !id.includes("@")) continue;
            allContacts.push({
              id: c.id || c.jid || "",
              name: c.name || c.notify || c.pushName || c.verifiedName || c.verifiedBizName || "",
              pushName: c.pushName || c.notify || c.name || "",
              verifiedName: c.verifiedName || c.verifiedBizName || "",
              profilePicUrl: c.profilePicture || c.profilePicUrl || c.imgUrl || c.avatar || null,
              labels: c.labels || [],
            });
          }

          const totalPages = chatsData?.totalPages || 1;
          if (currentPage >= totalPages) break;
          currentPage++;
        }

        console.log(`Chats fallback collected ${allContacts.length} individual contacts from ${currentPage} pages`);

        // Paginate locally based on requested page/perPage
        const start = (page - 1) * perPage;
        const paged = allContacts.slice(start, start + perPage);

        return ok({
          contacts: paged,
          totalContacts: allContacts.length,
          totalPages: Math.ceil(allContacts.length / perPage) || 1,
          currentPage: page,
          _source: "chats-fallback",
        });
     }
 
     // ========= ACTION: check-phone =========
     if (action === "check-phone") {
       const { phone } = body;
       if (!phone) return err("phone is required");
       
       const normalizedPhone = normalizePhone(phone);
       const result = await wapiRequest("/contacts/fetch-contacts", { page: 1, perPage: 10, search: normalizedPhone }, "GET");
       
       if (result.ok && result.data) {
         const data = result.data;
         const rawContacts = data?.contacts || data?.data || [];
         const normalized = Array.isArray(rawContacts) ? rawContacts.map((c: any) => ({
           id: c.id || c.jid || "",
           name: c.name || c.notify || c.pushName || c.verifiedName || "",
           pushName: c.pushName || c.notify || c.name || "",
           profilePicUrl: c.profilePicture || c.profilePicUrl || null,
           labels: c.labels || [],
         })) : [];
         
         // If not found in contacts, try to at least return the normalized ID
         if (normalized.length === 0) {
           return ok({ 
             contacts: [{ 
               id: `${normalizedPhone}@c.us`, 
               name: phone, 
               pushName: phone,
               profilePicUrl: null,
               labels: [] 
             }],
             found: false
           });
         }
         
         return ok({ contacts: normalized, found: true });
       }
       
       // Final fallback if API fails
       return ok({ 
         contacts: [{ 
           id: `${normalizedPhone}@c.us`, 
           name: phone, 
           pushName: phone,
           profilePicUrl: null,
           labels: [] 
         }],
         found: false
       });
     }

    // ========= ACTION: send-text =========
    if (action === "send-text") {
      const { phone, message, user_id, event_key, template_id, metadata, sender_user_id, sender_department_id } = body;
      if (!phone || !message) return err("phone and message are required");

      let normalizedPhone = normalizePhone(phone);

      const result = await wapiSendText(normalizedPhone, message, true, replyId);

      await admin.from("whatsapp_logs").insert({
        template_id: template_id || null,
        user_id: user_id || null,
        phone: normalizedPhone,
        message_sent: message,
        status: result.ok && result.data?.error !== true && result.data?.success !== false ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw || "Unknown error"),
        event_key: event_key || "custom",
        metadata: metadata || {},
        message_type: "text",
      });

      // CRM thread log (outgoing)
      if (result.ok && result.data?.error !== true && result.data?.success !== false) {
        await admin.from("whatsapp_messages").insert({
          phone: normalizedPhone,
          wapi_message_id: getMessageId(result),
          direction: "out",
          from_me: true,
          body: message,
          message_type: "text",
          status: "sent",
          sender_user_id: sender_user_id || null,
          sender_department_id: sender_department_id || null,
          reply_to_message_id: replyRowId,
        });
      }

      if (!result.ok || result.data?.error === true || result.data?.success === false) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: send-image =========
    if (action === "send-image") {
      const { phone, image_url, caption, user_id, event_key, template_id, metadata, sender_user_id, sender_department_id } = body;
      if (!phone || !image_url) return err("phone and image_url are required");

      let normalizedPhone = normalizePhone(phone);

      const result = await wapiSendImage(normalizedPhone, image_url, caption);

      await admin.from("whatsapp_logs").insert({
        template_id: template_id || null,
        user_id: user_id || null,
        phone: normalizedPhone,
        message_sent: caption || "[Imagem]",
        status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: event_key || "custom",
        metadata: metadata || {},
        message_type: "image",
        image_url,
      });

      if (result.ok) {
        await admin.from("whatsapp_messages").insert({
          phone: normalizedPhone,
          wapi_message_id: getMessageId(result),
          direction: "out",
          from_me: true,
          body: caption || null,
          message_type: "image",
          media_url: image_url,
          status: "sent",
          sender_user_id: sender_user_id || null,
          sender_department_id: sender_department_id || null,
        });
      }

      if (!result.ok) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: send-audio =========
    if (action === "send-audio") {
      const { phone, audio_url, user_id, event_key, template_id, metadata, sender_user_id, sender_department_id } = body;
      if (!phone || !audio_url) return err("phone and audio_url are required");

      let normalizedPhone = normalizePhone(phone);

      if (event_key === "crm_manual" && !/\.(mp3|ogg)(?:\?|$)/i.test(audio_url)) return err("Envie áudio no formato MP3 ou OGG",422);
      const result = await wapiSendAudio(normalizedPhone, audio_url, true, false, replyId);

      await admin.from("whatsapp_logs").insert({
        template_id: template_id || null,
        user_id: user_id || null,
        phone: normalizedPhone,
        message_sent: "[Áudio]",
        status: result.ok && result.data?.error !== true && result.data?.success !== false ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: event_key || "custom",
        metadata: metadata || {},
        message_type: "audio",
        audio_url,
      });

      if (result.ok && result.data?.error !== true && result.data?.success !== false) {
        await admin.from("whatsapp_messages").insert({
          phone: normalizedPhone,
          wapi_message_id: getMessageId(result),
          direction: "out",
          from_me: true,
          body: null,
          message_type: "audio",
          media_url: audio_url,
          status: "sent",
          sender_user_id: sender_user_id || null,
          sender_department_id: sender_department_id || null,
          reply_to_message_id: replyRowId,
        });
      }

      if (!result.ok || result.data?.error === true || result.data?.success === false) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: send-video =========
    if (action === "send-video") {
      const { phone, video_url, caption, user_id, event_key, template_id, metadata, sender_user_id, sender_department_id } = body;
      if (!phone || !video_url) return err("phone and video_url are required");

      let normalizedPhone = normalizePhone(phone);

      const result = await wapiSendVideo(normalizedPhone, video_url, caption);

      await admin.from("whatsapp_logs").insert({
        template_id: template_id || null,
        user_id: user_id || null,
        phone: normalizedPhone,
        message_sent: caption || "[Vídeo]",
        status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: event_key || "custom",
        metadata: metadata || {},
        message_type: "video",
        image_url: video_url,
      });

      if (result.ok) {
        await admin.from("whatsapp_messages").insert({
          phone: normalizedPhone,
          wapi_message_id: getMessageId(result),
          direction: "out",
          from_me: true,
          body: caption || null,
          message_type: "video",
          media_url: video_url,
          status: "sent",
          sender_user_id: sender_user_id || null,
          sender_department_id: sender_department_id || null,
        });
      }

      if (!result.ok) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: send-button =========
    if (action === "send-button") {
      const { phone, message, buttons, title, footer, user_id, event_key, template_id, metadata, sender_user_id, sender_department_id } = body;
      if (!phone || !message || !buttons?.length) return err("phone, message and buttons are required");

      let normalizedPhone = normalizePhone(phone);

      const result = await wapiSendButton(normalizedPhone, message, buttons, title, footer);

      await admin.from("whatsapp_logs").insert({
        template_id: template_id || null,
        user_id: user_id || null,
        phone: normalizedPhone,
        message_sent: message,
        status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: event_key || "custom",
        metadata: { ...(metadata || {}), buttons, title, footer },
        message_type: "button",
      });

      if (result.ok) {
        await admin.from("whatsapp_messages").insert({
          phone: normalizedPhone,
          wapi_message_id: getMessageId(result),
          direction: "out",
          from_me: true,
          body: `${title ? `*${title}*\n\n` : ""}${message}${footer ? `\n\n_${footer}_` : ""}`,
          message_type: "text",
          status: "sent",
          sender_user_id: sender_user_id || null,
          sender_department_id: sender_department_id || null,
        });
      }

      if (!result.ok) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: trigger-flow =========
    if (action === "trigger-flow") {
      const { flow_id, phone, user_id, variables } = body;
      if (!flow_id || !phone) return err("flow_id and phone are required");

      const { data: flow, error: fErr } = await admin
        .from("whatsapp_flows")
        .select("*, steps:whatsapp_flow_steps(*)")
        .eq("id", flow_id)
        .single();
      
      if (fErr || !flow) return err("Fluxo não encontrado");
      
      // Filter only steps with delay and sort them
      const steps = (flow.steps || []).sort((a: any, b: any) => a.step_order - b.step_order);
      let normalizedPhone = normalizePhone(phone);
      
      const logsToInsert = [];
      let currentScheduledAt = new Date();

      for (const step of steps) {
        // Add the delay of this step to the previous scheduled time
        currentScheduledAt = new Date(currentScheduledAt.getTime() + (step.delay_minutes || 0) * 60000);
        
        let content = step.content || "";
        const vars = variables || {};
        for (const [key, value] of Object.entries(vars)) {
          content = content.replaceAll(`{{${key}}}`, String(value));
        }

        logsToInsert.push({
          user_id: user_id || null,
          phone: normalizedPhone,
          message_sent: step.message_type === "text" ? content : (step.message_type === "image" ? "[Imagem]" : "[Áudio]"),
          status: "queued",
          event_key: "flow_step",
          metadata: { flow_id, step_id: step.id, variables: vars },
          message_type: step.message_type,
          image_url: step.message_type === "image" ? step.content : null,
          audio_url: step.message_type === "audio" ? step.content : null,
          scheduled_at: currentScheduledAt.toISOString(),
        });
      }

      if (logsToInsert.length > 0) {
        const { error: insErr } = await admin.from("whatsapp_logs").insert(logsToInsert);
        if (insErr) return err(`Falha ao agendar passos do fluxo: ${insErr.message}`, 500);
      }

      return ok({ success: true, queued: logsToInsert.length });
    }

    // ========= ACTION: send-template =========
    if (action === "send-template") {
      const { template_id, phone, user_id, variables } = body;
      if (!template_id || !phone) return err("template_id and phone are required");

      const { data: tpl, error: tplErr } = await admin
        .from("whatsapp_templates").select("*").eq("id", template_id).single();
      if (tplErr || !tpl) return err("Template not found");
      if (!tpl.active) return err("Template is disabled");

      let msg = tpl.message_body;
      const vars = variables || {};
      for (const [key, value] of Object.entries(vars)) {
        msg = msg.replaceAll(`{{${key}}}`, String(value));
      }

      let normalizedPhone = normalizePhone(phone);

      const result = await wapiSendText(normalizedPhone, msg);

      await admin.from("whatsapp_logs").insert({
        template_id, user_id: user_id || null, phone: normalizedPhone,
        message_sent: msg, status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: tpl.event_key, metadata: { variables: vars },
        message_type: "text",
      });

      if (!result.ok) return err(`W-API error [${result.status}]: ${JSON.stringify(result.data || result.raw)}`, 502);
      return ok({ success: true, messageId: getMessageId(result) });
    }

    // ========= ACTION: process-queue =========
    if (action === "process-queue") {
      // Get up to 5 messages that are due
      const { data: queued, error: qErr } = await admin
        .from("whatsapp_logs")
        .select("*")
        .eq("status", "queued")
        .lte("scheduled_at", new Date().toISOString())
        .order("scheduled_at", { ascending: true })
        .limit(5);

      if (qErr) return err(`Queue fetch error: ${qErr.message}`, 500);
      if (!queued?.length) return ok({ message: "Queue is empty" });

      console.log(`Processing ${queued.length} messages from queue`);
      let processed = 0;
      for (const log of queued) {
        const success = await processSingleMessage(log);
        if (success) processed++;
        // Small jitter between messages in the same batch (5-15s)
        if (queued.indexOf(log) < queued.length - 1) {
           await new Promise(r => setTimeout(r, 5000 + Math.random() * 10000));
        }
      }

      return ok({ processed, total: queued.length });
    }

    // ========= ACTION: send-bulk =========
    if (action === "send-bulk") {
      const { template_id, recipients, ignore_already_sent = true } = body;
      if (!template_id || !recipients?.length) return err("template_id and recipients are required");

      const { data: tpl } = await admin.from("whatsapp_templates").select("*").eq("id", template_id).single();
      if (!tpl) return err("Template not found");

      // Fetch existing successful logs for this template to avoid duplicates
      let sentPhones = new Set<string>();
      if (ignore_already_sent) {
        const { data: existingLogs } = await admin
          .from("whatsapp_logs")
          .select("phone")
          .eq("template_id", template_id)
          .neq("status", "failed");
        sentPhones = new Set(existingLogs?.map(l => l.phone) || []);
      }

      const toInsert: any[] = [];
      const skipped: any[] = [];
      let alreadySentCount = 0;
      
      // Base delay between 3 and 5 minutes (180s to 300s)
      const baseDelaySeconds = 240; 

      for (let i = 0; i < recipients.length; i++) {
        const r = recipients[i];
        let msg = tpl.message_body;
        const vars = r.variables || {};
        for (const [key, value] of Object.entries(vars)) {
          msg = msg.replaceAll(`{{${key}}}`, String(value));
        }
        let normalizedPhone = normalizePhone(r.phone || "");
        if (normalizedPhone.length < 10) {
          skipped.push({ phone: r.phone, error: "Invalid phone" });
          continue;
        }

        if (ignore_already_sent && sentPhones.has(normalizedPhone)) {
          alreadySentCount++;
          continue;
        }

        // Spread them over time
        const scheduledAt = new Date();
        // Add i * random(180-300) seconds
        const extraSeconds = i * (180 + Math.random() * 120);
        scheduledAt.setSeconds(scheduledAt.getSeconds() + extraSeconds);

        toInsert.push({
          template_id,
          user_id: r.user_id || null,
          phone: normalizedPhone,
          message_sent: msg,
          status: "queued",
          event_key: tpl.event_key,
          metadata: { variables: vars, bulk: true },
          message_type: "text",
          scheduled_at: scheduledAt.toISOString()
        });
      }

      if (toInsert.length > 0) {
        const { error: insErr } = await admin.from("whatsapp_logs").insert(toInsert);
        if (insErr) return err(`Bulk insert failed: ${insErr.message}`, 500);
      }

      return ok({
        success: true,
        queued: toInsert.length,
        skipped: skipped.length,
        already_sent: alreadySentCount,
        total: recipients.length,
        message: `${toInsert.length} mensagens agendadas. ${alreadySentCount} contatos ignorados por já terem recebido.`,
      });
    }
    // ========= ACTION: send-expiring-alerts =========
    if (action === "send-expiring-alerts") {
      const { days_ahead = 0, dry_run = false } = body;

      const { data: tpl } = await admin
        .from("whatsapp_templates").select("*")
        .eq("event_key", "proxy_expiring").eq("active", true).limit(1).single();
      if (!tpl) return err("Nenhum template ativo com evento 'proxy_expiring' encontrado");

      // Use BRT (UTC-3) to match the business timezone
      const now = new Date();
      const brtNow = new Date(now.getTime() - 3 * 60 * 60 * 1000);
      brtNow.setDate(brtNow.getDate() + days_ahead);
      const dateStr = brtNow.toISOString().slice(0, 10);

      // Convert BRT day boundaries to UTC for the query
      const startUTC = dateStr + "T03:00:00Z"; // 00:00 BRT = 03:00 UTC
      const endUTC = new Date(new Date(dateStr + "T03:00:00Z").getTime() + 24 * 60 * 60 * 1000).toISOString(); // next day 03:00 UTC

      const SITE_URL = "https://fbflix.com.br";

      const { data: subs, error: subsErr } = await admin
        .from("subscriptions")
        .select("id, user_id, name, type, end_date, product_id, raw_data")
        .eq("status", "active")
        .gte("end_date", startUTC)
        .lt("end_date", endUTC);

      if (subsErr) return err("Erro ao buscar assinaturas: " + subsErr.message);
      if (!subs?.length) return ok({ success: true, message: `Nenhuma assinatura vencendo em ${dateStr}`, sent: 0 });

      const userIds = [...new Set(subs.map((s: any) => s.user_id))];
      const { data: profiles } = await admin.from("profiles").select("user_id, full_name, phone, reseller_id").in("user_id", userIds);
      const profileMap: Record<string, any> = {};
      for (const p of profiles || []) profileMap[p.user_id] = p;
      // Clientes de revendedores nunca recebem alertas da FBFlix
      for (const p of profiles || []) if ((p as any).reseller_id) delete profileMap[p.user_id];
      for (const s of [...subs]) if (!profileMap[s.user_id] && (profiles || []).some((p: any) => p.user_id === s.user_id && p.reseller_id)) subs.splice(subs.indexOf(s), 1);

      const productIds = [...new Set(subs.filter((s: any) => s.product_id).map((s: any) => s.product_id))];
      const productMap: Record<string, any> = {};
      if (productIds.length) {
        const { data: products } = await admin.from("products").select("id, name, price").in("id", productIds);
        for (const p of products || []) productMap[p.id] = p;
      }

      const userSubs: Record<string, any[]> = {};
      for (const s of subs) {
        if (!userSubs[s.user_id]) userSubs[s.user_id] = [];
        userSubs[s.user_id].push(s);
      }

      const queue: Array<{ phone: string; message: string; logData: any }> = [];
      const dryResults: any[] = [];
      const noPhone: any[] = [];

      for (const [userId, userSubList] of Object.entries(userSubs)) {
        const profile = profileMap[userId];
        if (!profile?.phone) {
          noPhone.push({ user_id: userId, name: profile?.full_name || "?" });
          continue;
        }

        // Build dynamic product section based on proxy count
        let totalValue = 0;
        const proxyLines: string[] = [];
        for (const sub of userSubList) {
          const product = sub.product_id ? productMap[sub.product_id] : null;
          const pName = product?.name || sub.type?.toUpperCase() || "Proxy";
          // Price: try product price, then raw_data.monthly_cost or raw_data.price, then fallback
          let pPrice = product?.price ? Number(product.price) : 0;
          if (pPrice === 0 && sub.raw_data) {
            const rd = typeof sub.raw_data === "string" ? JSON.parse(sub.raw_data) : sub.raw_data;
            pPrice = Number(rd?.monthly_cost || rd?.price || 0);
          }
          // Fallback for proxybr without product: use default price
          if (pPrice === 0 && sub.type === "proxybr") pPrice = 25;
          const subId = sub.name || sub.id.slice(0, 8);
          totalValue += pPrice;
          proxyLines.push(`• ${subId} — ${pName} (R$ ${pPrice.toFixed(2)})`);
        }

        const isMultiple = userSubList.length > 1;
        const totalStr = `R$ ${totalValue.toFixed(2)}`;
        const firstEndDate = new Date(userSubList[0].end_date).toLocaleDateString("pt-BR");

        // Dynamic closing hooks - rotated per user for natural feel
        const closingHooks = [
          "Renove e mantenha seus perfis e contas protegidos! 🔒",
          "Não deixe seus perfis desprotegidos — renove e continue seguro! 🛡️",
          "Sem proxy ativo, suas contas ficam expostas. Garanta sua proteção! 🔐",
          "Mantenha a segurança das suas contas — renove antes que expire! ⚡",
          "Proxy ativo = perfis seguros. Não arrisque perder sua proteção! 💪",
          "Renove agora e evite qualquer risco para suas contas! ✅",
          "Seus perfis dependem do proxy pra operar com segurança. Renove já! 🚀",
          "Continue operando com tranquilidade — renove sua proteção! 🔑",
        ];
        const hookIndex = Math.floor(Math.random() * closingHooks.length);
        const closingHook = closingHooks[hookIndex];

        let msg: string;
        if (isMultiple) {
          const nome = profile.full_name || "Cliente";
          const subLinks = userSubList.map((s: any) => `${SITE_URL}/subscriptions/${s.name || s.id}`).join("\n");
          msg = `Olá ${nome} 👋\n\nPassando pra te lembrar que suas *${userSubList.length} assinaturas* de proxy vencem em *${firstEndDate}*:\n\n${proxyLines.join("\n")}\n\n💰 *Valor total: ${totalStr}*\n\n${closingHook}\n\nRenove aqui:\n${subLinks}`;
        } else {
          const subCode = userSubList[0].name || userSubList[0].id;
          const renewLink = `${SITE_URL}/subscriptions/${subCode}`;
          msg = tpl.message_body;
          msg = msg.replaceAll("{{nome}}", profile.full_name || "Cliente");
          // Use product label without price to avoid redundancy with {{valor}}
          const sub0 = userSubList[0];
          const prod0 = sub0.product_id ? productMap[sub0.product_id] : null;
          const prodLabel = `${sub0.name || sub0.id.slice(0, 8)} — ${prod0?.name || sub0.type?.toUpperCase() || "Proxy"}`;
          msg = msg.replaceAll("{{produto}}", prodLabel);
          msg = msg.replaceAll("{{valor}}", totalStr);
          msg = msg.replaceAll("{{data}}", firstEndDate);
          msg = msg.replaceAll("{{email}}", "");
          msg = msg.replaceAll("{{link}}", renewLink);
          // Append dynamic hook after template content
          msg += `\n\n${closingHook}\n${renewLink}`;
        }

        if (dry_run) {
          dryResults.push({ user_id: userId, name: profile.full_name, phone: profile.phone, message_preview: msg, subs_count: userSubList.length, total_value: totalStr });
          continue;
        }

        let normalizedPhone = normalizePhone(profile.phone);

        queue.push({
          phone: normalizedPhone, message: msg,
          logData: {
            template_id: tpl.id, user_id: userId, event_key: "proxy_expiring",
            metadata: { sub_ids: userSubList.map((s: any) => s.id), days_ahead },
          },
        });
      }

      if (dry_run) {
        return ok({ success: true, dry_run: true, date: dateStr, total_subs: subs.length, results: dryResults, no_phone: noPhone });
      }

      EdgeRuntime.waitUntil(sendMessagesInBackground(queue));

      return ok({
        success: true, date: dateStr, queued: queue.length, no_phone: noPhone.length,
        total_subs: subs.length, total_users: Object.keys(userSubs).length,
        message: `${queue.length} alertas enfileirados para envio em background`,
      });
    }

    // ========= ACTION: send-replacement-alert =========
    if (action === "send-replacement-alert") {
      const { user_id, client_name, product_name, reason, type, new_product_name } = body;
      // type: "replacement" | "exchange"
      if (!user_id) return err("user_id is required");

      const { data: profile } = await admin
        .from("profiles")
        .select("phone, full_name")
        .eq("user_id", user_id)
        .maybeSingle();

      if (!profile?.phone) return ok({ success: false, skipped: true, reason: "Cliente sem telefone cadastrado" });

      const nome = client_name || profile.full_name || "Cliente";
      const isExchange = type === "exchange";
      const isCtReplacement = type === "ct_replacement";
      const eventKey = isExchange ? "product_exchange" : (isCtReplacement ? "ct_replacement" : "replacement");

      // Try to fetch template from DB
      const { data: tpl } = await admin
        .from("whatsapp_templates")
        .select("message_body")
        .eq("event_key", eventKey)
        .eq("active", true)
        .maybeSingle();

      let msg: string;
      if (tpl?.message_body) {
        msg = tpl.message_body
          .replace(/\{\{nome\}\}/g, nome)
          .replace(/\{\{produto\}\}/g, product_name || "Produto")
          .replace(/\{\{novo_produto\}\}/g, new_product_name || "Novo produto")
          .replace(/\{\{motivo\}\}/g, reason || "—")
          .replace(/\{\{link\}\}/g, "https://fbflix.com.br/orders");
      } else {
        // Fallback hardcoded
        if (isExchange) {
          msg = `Olá ${nome} 👋\n\nSua *troca* foi realizada com sucesso! ✅\n\n🔄 *De:* ${product_name || "Produto anterior"}\n✨ *Para:* ${new_product_name || "Novo produto"}\n`;
          if (reason) msg += `📋 *Motivo:* ${reason}\n`;
          msg += `\nhttps://fbflix.com.br/orders`;
        } else {
          msg = `Olá ${nome} 👋\n\nSua *reposição* foi realizada com sucesso! ✅\n\n📦 *Produto:* ${product_name || "Item reposto"}\n`;
          if (reason) msg += `📋 *Motivo:* ${reason}\n`;
          msg += `\nhttps://fbflix.com.br/orders`;
        }
      }

      let normalizedPhone = normalizePhone(profile.phone);

      const result = await wapiSendText(normalizedPhone, msg);

      await admin.from("whatsapp_logs").insert({
        user_id,
        phone: normalizedPhone,
        message_sent: msg,
        status: result.ok ? "sent" : "failed",
        wapi_message_id: getMessageId(result),
        error_message: result.ok ? null : JSON.stringify(result.data || result.raw),
        event_key: eventKey,
        metadata: { product_name, new_product_name, reason, type },
        message_type: "text",
      });

      return ok({ success: result.ok, messageId: getMessageId(result) });
    }

    // ========= ACTION: campaign-stats =========
    if (action === "campaign-stats") {
      const { template_id, event_key, date_from, date_to } = body;

      let q = admin.from("whatsapp_logs").select("status, delivered_at, read_at, replied_at, created_at, event_key, template_id", { count: "exact" });

      if (template_id) q = q.eq("template_id", template_id);
      if (event_key) q = q.eq("event_key", event_key);
      if (date_from) q = q.gte("created_at", date_from);
      if (date_to) q = q.lte("created_at", date_to);

      const { data: logs, count, error: logsErr } = await q.limit(5000);
      if (logsErr) return err("Erro: " + logsErr.message);

      const total = logs?.length || 0;
      const sent = logs?.filter((l: any) => l.status !== "failed").length || 0;
      const delivered = logs?.filter((l: any) => l.delivered_at).length || 0;
      const read = logs?.filter((l: any) => l.read_at).length || 0;
      const replied = logs?.filter((l: any) => l.replied_at).length || 0;
      const failed = logs?.filter((l: any) => l.status === "failed").length || 0;

      return ok({
        total,
        sent,
        delivered,
        read,
        replied,
        failed,
        rates: {
          delivery: sent > 0 ? Math.round((delivered / sent) * 100) : 0,
          read: delivered > 0 ? Math.round((read / delivered) * 100) : 0,
          reply: delivered > 0 ? Math.round((replied / delivered) * 100) : 0,
          failure: total > 0 ? Math.round((failed / total) * 100) : 0,
        },
      });
    }

    // ========= ACTION: check-status =========
    if (action === "check-status") {
      const result = await wapiCheckStatus();
      return ok({
        connected: result.ok, status: result.data, url_used: result.url,
        instance_id: WAPI_INSTANCE_ID, token_preview: WAPI_TOKEN?.slice(0, 8) + "...",
      });
    }

    // ========= ACTION: send-ct-expiring-alerts (Scale Pro) =========
    if (action === "send-ct-expiring-alerts") {
      const { days_ahead = 0, dry_run = false } = body;

      // BRT (UTC-3) target date
      const now = new Date();
      const brtNow = new Date(now.getTime() - 3 * 60 * 60 * 1000);
      brtNow.setDate(brtNow.getDate() + days_ahead);
      const targetDate = brtNow.toISOString().slice(0, 10);

      const { data: clients, error: cErr } = await admin
        .from("ct_clients")
        .select("id, user_id, monthly_value, next_billing, plan_id, ct_plans(name)")
        .eq("status", "ativo")
        .eq("next_billing", targetDate);

      if (cErr) return err("Erro ao buscar assinaturas Scale Pro: " + cErr.message);
      if (!clients?.length) {
        return ok({ success: true, message: `Nenhum Scale Pro vencendo em ${targetDate}`, sent: 0 });
      }

      const userIds = [...new Set(clients.map((c: any) => c.user_id))];
      const { data: profiles } = await admin
        .from("profiles").select("user_id, full_name, phone, balance")
        .in("user_id", userIds);
      const profileMap: Record<string, any> = {};
      for (const p of profiles || []) profileMap[p.user_id] = p;

      // Dedup: check if we already sent this alert (same ct_client_id + days_ahead) in the last 20h
      const cutoff = new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString();
      const clientIds = clients.map((c: any) => c.id);
      const { data: existing } = await admin
        .from("whatsapp_logs")
        .select("metadata, created_at")
        .eq("event_key", "ct_expiring")
        .gte("created_at", cutoff)
        .neq("status", "failed");
      const alreadySent = new Set<string>();
      for (const l of existing || []) {
        const m: any = l.metadata || {};
        if (m.ct_client_id && m.days_ahead === days_ahead) {
          alreadySent.add(`${m.ct_client_id}:${days_ahead}`);
        }
      }

      const SITE_URL = "https://fbflix.com.br";
      const toInsert: any[] = [];
      const noPhone: any[] = [];
      const dryResults: any[] = [];

      for (const c of clients) {
        if (alreadySent.has(`${c.id}:${days_ahead}`)) continue;
        const profile = profileMap[c.user_id];
        if (!profile?.phone) {
          noPhone.push({ ct_client_id: c.id, user_id: c.user_id });
          continue;
        }

        const nome = (profile.full_name || "Cliente").split(" ")[0];
        const valor = `R$ ${Number(c.monthly_value || 0).toFixed(2).replace(".", ",")}`;
        const planName = (c as any).ct_plans?.name || "Scale Pro";
        const dataVenc = new Date(c.next_billing + "T12:00:00Z").toLocaleDateString("pt-BR");
        const saldo = Number(profile.balance || 0);
        const temSaldo = saldo >= Number(c.monthly_value || 0);
        const faltante = Math.max(0, Number(c.monthly_value || 0) - saldo);
        const valorRecarga = faltante > 0 ? faltante.toFixed(2) : Number(c.monthly_value || 0).toFixed(2);
        const linkPagamento = `${SITE_URL}/wallet?amount=${valorRecarga}`;

        let msg: string;
        if (days_ahead >= 2) {
          msg = `Olá ${nome} 👋\n\nPassando pra lembrar que sua assinatura *${planName}* vence em *${dataVenc}* (${days_ahead} dias).\n\n💰 Valor: *${valor}*\n${temSaldo ? "✅ Você já tem saldo suficiente na carteira, a renovação será automática." : `⚠️ Sua carteira está sem saldo suficiente. Recarregue para renovar automaticamente.\n\n💳 Link para pagamento (PIX): ${linkPagamento}`}\n\nMinha assinatura: ${SITE_URL}/contingencia`;
        } else if (days_ahead === 1) {
          msg = `Olá ${nome} 👋\n\n⏰ Sua assinatura *${planName}* vence *amanhã* (${dataVenc}).\n\n💰 Valor da renovação: *${valor}*\n${temSaldo ? "✅ Saldo em carteira ok — renovação automática amanhã." : `⚠️ *Atenção:* saldo insuficiente na carteira. Recarregue hoje para evitar a suspensão da estrutura.\n\n💳 Link para pagamento (PIX): ${linkPagamento}`}\n\nMinha assinatura: ${SITE_URL}/contingencia`;
        } else {
          msg = `Olá ${nome} 👋\n\n🔔 Sua assinatura *${planName}* vence *hoje* (${dataVenc}).\n\n💰 Valor: *${valor}*\n${temSaldo ? "✅ Sua carteira tem saldo — vamos renovar automaticamente ainda hoje." : `🚨 *Saldo insuficiente!* Recarregue agora para não perder acesso à sua estrutura Scale Pro.\n\n💳 Link para pagamento (PIX): ${linkPagamento}`}\n\nMinha assinatura: ${SITE_URL}/contingencia`;
        }

        if (dry_run) {
          dryResults.push({ ct_client_id: c.id, name: profile.full_name, phone: profile.phone, preview: msg, tem_saldo: temSaldo });
          continue;
        }

        const normalizedPhone = normalizePhone(profile.phone);
        if (normalizedPhone.length < 10) continue;

        // Envia em horário comercial: se agora < 09:00 BRT, agenda para 09:00 BRT.
        // Se já passou, envia imediatamente com jitter.
        const nowUtc = new Date();
        const brtHour = (nowUtc.getUTCHours() + 21) % 24; // UTC-3
        const scheduledAt = new Date(nowUtc);
        if (brtHour < 9) {
          const hoursToAdd = 9 - brtHour;
          scheduledAt.setUTCHours(scheduledAt.getUTCHours() + hoursToAdd, 0, 0, 0);
        }
        scheduledAt.setSeconds(scheduledAt.getSeconds() + toInsert.length * (30 + Math.random() * 45));

        toInsert.push({
          user_id: c.user_id,
          phone: normalizedPhone,
          message_sent: msg,
          status: "queued",
          event_key: "ct_expiring",
          message_type: "text",
          scheduled_at: scheduledAt.toISOString(),
          metadata: {
            ct_client_id: c.id,
            days_ahead,
            plan_name: planName,
            monthly_value: c.monthly_value,
            has_balance: temSaldo,
          },
        });
      }

      if (dry_run) {
        return ok({ success: true, dry_run: true, date: targetDate, days_ahead, total: clients.length, results: dryResults, no_phone: noPhone });
      }

      if (toInsert.length > 0) {
        const { error: insErr } = await admin.from("whatsapp_logs").insert(toInsert);
        if (insErr) return err(`Falha ao enfileirar alertas: ${insErr.message}`, 500);
      }

      return ok({
        success: true, date: targetDate, days_ahead,
        queued: toInsert.length, no_phone: noPhone.length,
        total_clients: clients.length,
        message: `${toInsert.length} alertas Scale Pro enfileirados (D${days_ahead === 0 ? "0" : days_ahead > 0 ? "-" + days_ahead : "+" + Math.abs(days_ahead)}).`,
      });
    }

    // ========= ACTION: send-ct-suspended-alert =========
    if (action === "send-ct-suspended-alert") {
      const { ct_client_id } = body;
      if (!ct_client_id) return err("ct_client_id is required");

      const { data: c } = await admin
        .from("ct_clients")
        .select("id, user_id, monthly_value, ct_plans(name)")
        .eq("id", ct_client_id)
        .maybeSingle();
      if (!c) return err("Assinatura não encontrada");

      const { data: profile } = await admin
        .from("profiles").select("full_name, phone").eq("user_id", c.user_id).maybeSingle();
      if (!profile?.phone) return ok({ success: false, reason: "sem telefone" });

      const SITE_URL = "https://fbflix.com.br";
      const nome = (profile.full_name || "Cliente").split(" ")[0];
      const planName = (c as any).ct_plans?.name || "Scale Pro";
      const valor = `R$ ${Number(c.monthly_value || 0).toFixed(2).replace(".", ",")}`;

      const valorNum = Number(c.monthly_value || 0).toFixed(2);
      const linkPagamento = `${SITE_URL}/wallet?amount=${valorNum}`;
      const msg = `Olá ${nome} 👋\n\n🚨 Sua assinatura *${planName}* foi *suspensa* por saldo insuficiente na carteira (${valor}).\n\nSua estrutura ficará indisponível até a regularização. Recarregue e sua assinatura volta ao ar automaticamente.\n\n💳 Link para pagamento (PIX): ${linkPagamento}\nMinha assinatura: ${SITE_URL}/contingencia`;

      const normalizedPhone = normalizePhone(profile.phone);
      const scheduledAt = new Date();

      const { error: insErr } = await admin.from("whatsapp_logs").insert({
        user_id: c.user_id, phone: normalizedPhone, message_sent: msg,
        status: "queued", event_key: "ct_suspended", message_type: "text",
        scheduled_at: scheduledAt.toISOString(),
        metadata: { ct_client_id: c.id, plan_name: planName },
      });
      if (insErr) return err(insErr.message, 500);
      return ok({ success: true, queued: 1 });
    }

    return err("Unknown action: " + action);
  } catch (e) {
    console.error("wapi-send error:", e);
    return err(String(e), 500);
  }
});
