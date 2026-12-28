import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Emergency circuit breaker: W-API can redeliver the same events in bursts.
// While enabled, acknowledge immediately without touching Postgres or Storage,
// preventing webhook traffic from exhausting the connections used by the app.
const WEBHOOK_PROTECTION_MODE = false;

// Ensure the storage bucket exists only ONCE per isolate (was running on every
// request, flooding Postgres with duplicate-key errors on buckets_pkey).

// Fetch with hard timeout so a hung external call can't keep the function
// alive until the 150s gateway timeout (504).
async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 20000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  if (WEBHOOK_PROTECTION_MODE) {
    return new Response(JSON.stringify({ ok: true, deferred: "protection_mode" }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const WAPI_TOKEN = Deno.env.get("WAPI_TOKEN");
  const WAPI_INSTANCE_ID = Deno.env.get("WAPI_INSTANCE_ID");
  const WAPI_BASE = "https://api.w-api.app/v1";


  // A notice is only claimed for a fresh, authenticated W-API received event.
  // The database excludes reseller clients and atomically claims one attempt per activation.
  async function claimNewContactNotice(body: any, eventLower: string, phone: string, messageId: unknown, rawChat: string, messageType: string, fromMe: unknown, supportAway = false): Promise<string | null> {
    try {
      const secret = new URL(req.url).searchParams.get("wa_notice_key") || "";
      if (!WAPI_TOKEN || !WAPI_INSTANCE_ID || !/^[a-f0-9]{64}$/.test(secret)) return null;
      if (eventLower !== "webhookreceived" || fromMe !== false || messageType === "reaction") return null;
      if (String(body.instanceId || body.data?.instanceId || "") !== WAPI_INSTANCE_ID) return null;
      if (/@g\.us|@broadcast|status@/i.test(rawChat) || !/^\d{8,15}$/.test(phone) || typeof messageId !== "string") return null;
      // A LID is not a phone number. Require a real individual sender for incoming LID chats.
      const sender = String(body.sender?.id || body.data?.sender?.id || body.participant || body.data?.participant ||
        body.key?.participant || body.message?.key?.participant || body.data?.key?.participant || body.data?.message?.key?.participant || "");
      if (/@g\.us|@broadcast|status@/i.test(sender)) return null;
      if (/@lid/i.test(rawChat)) {
        const realSender = sender.match(/^\+?(\d{8,15})(?:@(?:s\.whatsapp\.net|c\.us))?$/i);
        if (!realSender || realSender[1] !== phone) return null;
      }
      if (String(body.connectedPhone || body.data?.connectedPhone || "").replace(/\D/g, "") === phone) return null;
      const moment = Number(body.moment ?? body.data?.moment);
      if (!Number.isFinite(moment) || moment <= 0) return null;
      const eventAt = new Date(moment < 1e12 ? moment * 1000 : moment);
      if (!Number.isFinite(eventAt.getTime())) return null;
      if (supportAway) {
        const result = await admin.rpc("wa_claim_support_away", {
          p_phone: phone, p_message_id: messageId, p_event_at: eventAt.toISOString(),
          p_secret: secret,
        });
        if (result.error) { console.error("Support away claim failed:", result.error.code); return null; }
        if (result.data === "lunch" || result.data === "unassigned_lunch") return "Olá! Aqui é o Suporte da FBFLIX. Estamos no horário de almoço e voltamos às 13h. Pode deixar sua mensagem por aqui que a gente responde assim que voltar.";
        if (result.data === "closed" || result.data === "unassigned_closed") return "Olá! Aqui é o Suporte da FBFLIX. Estamos fora do horário de suporte. Pode deixar sua mensagem por aqui que a gente responde no próximo horário de atendimento.";
        return null;
      }
      const { data, error } = await admin.rpc("wa_claim_new_contact_notice", {
        p_phone: phone, p_message_id: messageId, p_event_at: eventAt.toISOString(), p_secret: secret,
      });
      if (error) { console.error("Notice claim failed:", error.code); return null; }
      return typeof data === "string" && data.trim() ? data : null;
    } catch { return null; }
  }

  async function sendClaimedNotice(phone: string, messageId: string, message: string, supportAway = false, lia = false) {
    let status = "unknown";
    let providerId: string | null = null;
    let failure: string | null = null;
    try {
      const url = new URL(WAPI_BASE + "/message/send-text");
      url.searchParams.set("instanceId", WAPI_INSTANCE_ID!);
      const response = await fetchWithTimeout(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + WAPI_TOKEN },
        body: JSON.stringify({ phone, message }),
      }, 10000);
      const payload = await response.json().catch(() => null);
      if (response.ok && payload && payload.error !== true && payload.success !== false) {
        status = "sent";
        const id = payload.key?.id || payload.message?.key?.id || payload.messageId || payload.id;
        providerId = typeof id === "string" ? id : null;
      } else {
        status = response.ok ? "unknown" : "failed";
        if (payload?.error === true || payload?.success === false) status = "failed";
        failure = "W-API HTTP " + response.status + (status === "unknown" ? " / resposta não confirmada" : "");
      }
    } catch { failure = "Envio não confirmado; sem repetição automática."; }
    const { error } = lia
      ? await admin.rpc("wa_lia_result", { p_message_id: messageId, p_status: status, p_provider_id: providerId })
      : await admin.from(supportAway ? "wa_support_away_attempts" : "wa_new_contact_notice_attempts").update({
          status, provider_message_id: providerId, error: failure, completed_at: new Date().toISOString(),
        }).eq("phone", phone).eq("source_message_id", messageId).eq("status", "pending");
    if (error) console.error("Notice result save failed:", error.code);
    // Preserve one CRM message; delivery callbacks can update the same provider ID.
    if (status === "sent" && providerId) {
      const { error: crmError } = await admin.from("whatsapp_messages").insert({
        phone, wapi_message_id: providerId, direction: "out", from_me: true,
        body: message, message_type: "text", status: "sent",
      });
      if (crmError && crmError.code !== "23505") console.error("Notice CRM save failed:", crmError.code);
    }
  }

  // Bucket "whatsapp-media" já existe — não criar em runtime (causava contenção no Postgres)

  // Try W-API native download endpoint; returns { fileLink } or base64
  async function wapiDownloadMedia(payload: Record<string, any>): Promise<string | null> {
    if (!WAPI_TOKEN || !WAPI_INSTANCE_ID) return null;
    try {
      const url = `${WAPI_BASE}/message/download-media?instanceId=${WAPI_INSTANCE_ID}`;
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${WAPI_TOKEN}` },
        body: JSON.stringify(payload),
      }, 20000);
      const txt = await res.text();
      let data: any = null;
      try { data = JSON.parse(txt); } catch { return null; }
      // Common shapes: { fileLink }, { url }, { mediaUrl }, { base64, mimetype }
      const link = data?.fileLink || data?.url || data?.mediaUrl || data?.data?.fileLink || data?.data?.url;
      if (link && typeof link === "string") return link;
      const b64 = data?.base64 || data?.data?.base64;
      const mime = data?.mimetype || data?.data?.mimetype || "application/octet-stream";
      if (b64) return `data:${mime};base64,${b64}`;
      return null;
    } catch (e) {
      console.error("download-media error:", e);
      return null;
    }
  }

  // Upload a remote URL (http or data:) to whatsapp-media bucket and return public URL
  async function rehostToStorage(srcUrl: string, ext: string): Promise<string | null> {
    try {
      let bytes: Uint8Array;
      let contentType = "application/octet-stream";
      if (srcUrl.startsWith("data:")) {
        const m = srcUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!m) return null;
        contentType = m[1];
        const bin = atob(m[2]);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      } else {
        const r = await fetchWithTimeout(srcUrl, {}, 20000);
        if (!r.ok) return null;
        contentType = r.headers.get("content-type") || contentType;
        bytes = new Uint8Array(await r.arrayBuffer());
      }
      const path = `${new Date().toISOString().slice(0,10)}/${crypto.randomUUID()}.${ext}`;
      const { error } = await admin.storage.from("whatsapp-media").upload(path, bytes, {
        contentType, upsert: false,
      });
      if (error) { console.error("storage upload error:", error); return null; }
      const { data } = admin.storage.from("whatsapp-media").getPublicUrl(path);
      return data.publicUrl;
    } catch (e) {
      console.error("rehost error:", e);
      return null;
    }
  }

  function pick(...values: any[]) {
    return values.find((v) => v !== undefined && v !== null && v !== "");
  }

  function getMediaNode(content: any, root: any, kind: "image" | "audio" | "video" | "document" | "sticker") {
    const key = `${kind}Message`;
    return pick(
      content?.[key],
      root?.[key],
      root?.message?.[key],
      root?.data?.message?.[key],
      root?.msgContent?.[key],
      root?.msgcontent?.[key],
      root?.data?.msgContent?.[key],
      root?.data?.msgcontent?.[key],
      root?.message?.message?.[key],
      root?.data?.message?.message?.[key],
      root?.[kind],
      root?.message?.[kind],
      root?.data?.message?.[kind],
    ) || null;
  }

  try {
    const body = await req.json();
    // Registration OTPs must not be written into logs or CRM messages (including raw payloads).
    if (JSON.stringify(body).includes("FBFLIX | Confirmação de cadastro")) {
      return new Response(JSON.stringify({ success: true, ignored: "signup_otp" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    console.log("Webhook received:", JSON.stringify(body).slice(0, 800));

    // W-API webhook fields
    const messageId =
      body.messageId || body.messageid || body.id || body.data?.messageId || body.data?.messageid || body.data?.id ||
      body.key?.id || body.message?.key?.id || body.data?.key?.id || body.data?.message?.key?.id ||
      body.message?.id || body.data?.message?.id || body.msg?.key?.id || body.data?.msg?.key?.id;
    const status = body.status || body.data?.status || body.type;
    const mc =
      body.msgContent || body.msgcontent || body.data?.msgContent || body.data?.msgcontent || body.message?.msgContent || body.message?.msgcontent || body.data?.message?.msgContent || body.data?.message?.msgcontent ||
      body.message?.message || body.data?.message?.message || body.message || body.data?.message || {};
    const reactionEmoji = mc.reactionMessage?.text || null;
    const replyMessage =
      mc.conversation ||
      mc.text ||
      mc.body ||
      mc.extendedTextMessage?.text ||
      mc.imageMessage?.caption ||
      mc.videoMessage?.caption ||
      mc.documentMessage?.caption ||
      mc.templateButtonReplyMessage?.selectedDisplayText ||
      mc.buttonsResponseMessage?.selectedDisplayText ||
      mc.listResponseMessage?.title ||
      body.message?.conversation || body.data?.message?.conversation ||
      body.message?.extendedTextMessage?.text || body.data?.message?.extendedTextMessage?.text ||
      (reactionEmoji ? `Reagiu com ${reactionEmoji}` : null) ||
      body.message?.text || body.data?.message?.text || body.text || body.body || body.data?.text || body.data?.body || body.message || body.msg || null;
    const chatId =
      body.chatId || body.chat?.id || body.data?.chatId || body.data?.chat?.id ||
      body.key?.remoteJid || body.message?.key?.remoteJid || body.data?.key?.remoteJid || body.data?.message?.key?.remoteJid ||
      body.remoteJid || body.remotejid || body.data?.remoteJid || body.data?.remotejid || body.to || body.data?.to ||
      body.recipient?.id || body.data?.recipient?.id || body.phone || body.data?.phone || body.phoneNumber || body.phonenumber || body.data?.phoneNumber || body.data?.phonenumber;
    const senderId =
      body.sender?.id || body.data?.sender?.id || body.participant || body.data?.participant ||
      body.key?.participant || body.message?.key?.participant || body.data?.key?.participant || body.data?.message?.key?.participant || null;
    const fromMe = body.fromMe ?? body.fromme ?? body.data?.fromMe ?? body.data?.fromme ?? body.key?.fromMe ?? body.key?.fromme ?? body.message?.key?.fromMe ?? body.message?.key?.fromme ?? body.data?.key?.fromMe ?? body.data?.key?.fromme ?? body.data?.message?.key?.fromMe ?? body.data?.message?.key?.fromme ?? null;
    const isGroup = body.isGroup ?? body.isgroup ?? body.data?.isGroup ?? body.data?.isgroup ?? false;

    // Ignore group messages
    if (isGroup) {
      console.log("Webhook: ignoring group message");
      return new Response(JSON.stringify({ ok: true, ignored: "group" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!messageId && !chatId) {
      console.log("Webhook: no messageId or chatId, ignoring");
      return new Response(JSON.stringify({ ok: true, ignored: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Extract the real customer phone. New WhatsApp/W-API payloads may send the chat id
    // as an anonymized @lid; for incoming replies, the real number is in sender.id.
    const rawChat = chatId || body.chat?.id || senderId;
    const rawChatStr = String(rawChat || "");
    const rawSenderStr = String(senderId || "");
    const isSenderLid = rawSenderStr.includes("@lid") || rawSenderStr.includes("@broadcast") || rawSenderStr.includes("status@");
    const isChatLid = rawChatStr.includes("@lid");
    const onlyDigits = (v: any) => String(v || "").replace(/@.*/, "").replace(/\D/g, "");
    const phoneDigits = (v: any) => {
      const s = String(v || "");
      if (s.includes("@lid") || s.includes("@broadcast") || s.includes("status@")) return "";
      return onlyDigits(s);
    };
    const senderPhone = rawSenderStr && !isSenderLid ? onlyDigits(rawSenderStr) : null;
    const chatPhone = rawChatStr && !isChatLid ? onlyDigits(rawChatStr) : null;
    const explicitPhone =
      phoneDigits(body.phone || body.data?.phone || body.phoneNumber || body.data?.phoneNumber ||
        body.phonenumber || body.data?.phonenumber || body.recipient?.phone || body.data?.recipient?.phone || body.toPhone || body.data?.toPhone || body.tophone || body.data?.tophone);
    let phone = fromMe === false && senderPhone
      ? senderPhone
      : (explicitPhone || chatPhone || senderPhone || null);

    // When messages are sent from the cellphone/WhatsApp Web, W-API can send the
    // conversation as @lid instead of the real phone. Reuse an already-known CRM
    // mapping for that LID so the outgoing message appears in the same customer thread.
    if ((!phone || phone.length < 8) && isChatLid && rawChatStr) {
      const { data: mapped } = await admin
        .from("whatsapp_messages")
        .select("phone")
        .eq("chat_id", rawChatStr)
        .not("phone", "like", "%@%")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (mapped?.phone) phone = mapped.phone;
    }
    const event = body.event || body.data?.event || body.type;
    let verifiedSafeReplyId: string | null = null;

    // ========= CRM: persist message to whatsapp_messages =========
    // Ignore WhatsApp LID (linked-id) pseudo-numbers — these are not real contacts,
    // they are anonymized identifiers used for our own status callbacks/broadcasts.
    const isLid = (rawChatStr.includes("@lid") && !phone && !replyMessage) || rawChatStr.includes("@broadcast") || rawChatStr.includes("status@");
    const eventLower = String(event || "").toLowerCase();
    // Only treat as a real CRM message when it is a true incoming message or a real outgoing send,
    // NOT when it is just a delivery/read status webhook for one of OUR messages.
    const isStatusEvent = eventLower.includes("status") || eventLower === "messagestatus" || eventLower === "webhookstatus";
    // Skip protocol/edit/encrypted meta-messages that have no real visible content.
    // These produce empty bubbles in the CRM (WhatsApp message edits, deletes, key rotations, etc.).
    const mcKeys = Object.keys(mc || {}).filter((k) => k !== "messageContextInfo");
    const isProtocolOnly =
      (mcKeys.length === 0 && !replyMessage) ||
      (mcKeys.length > 0 && mcKeys.every((k) => k === "protocolMessage" || k === "senderKeyDistributionMessage" || k === "secretEncryptedMessage"));
    if (phone && !isGroup && !isLid && !isStatusEvent && !isProtocolOnly) {
      const hasVisibleContent = !!replyMessage || !!mc?.conversation || !!mc?.extendedTextMessage || !!mc?.imageMessage || !!mc?.audioMessage || !!mc?.videoMessage || !!mc?.documentMessage || !!mc?.reactionMessage || !!mc?.stickerMessage || !!body.message?.imageUrl || !!body.message?.audioUrl || !!body.message?.videoUrl || !!body.data?.message?.imageUrl;
      const isIn = fromMe === false && (body.type === "ReceivedCallback" || eventLower === "webhookreceived" || eventLower === "messages.upsert" || hasVisibleContent);
      // Delivery webhook is fired for messages sent outside the CRM (phone/WhatsApp Web).
      // If it contains real content, persist it as an outgoing CRM message too.
      const isOut = fromMe === true || (eventLower === "webhookdelivery" && hasVisibleContent);
      if ((isIn || isOut) && hasVisibleContent) {
        const contactName =
          body.sender?.pushName || body.sender?.verifiedBizName ||
          body.sender?.pushname || body.sender?.verifiedbizname ||
          body.data?.sender?.pushName || body.data?.sender?.verifiedBizName ||
          body.data?.sender?.pushname || body.data?.sender?.verifiedbizname ||
          body.senderName || body.sendername || body.notifyName || body.notifyname || body.chat?.name || body.data?.senderName || body.data?.sendername || body.data?.chat?.name || null;
        const imageNode = getMediaNode(mc, body, "image");
        const audioNode = getMediaNode(mc, body, "audio");
        const videoNode = getMediaNode(mc, body, "video");
        const documentNode = getMediaNode(mc, body, "document");
        const stickerNode = getMediaNode(mc, body, "sticker");
        let mediaUrl: string | null = pick(
          imageNode?.url, audioNode?.url, videoNode?.url, documentNode?.url, stickerNode?.url,
          body.message?.imageUrl, body.message?.audioUrl, body.message?.videoUrl, body.message?.documentUrl,
          body.message?.imageurl, body.message?.audiourl, body.message?.videourl, body.message?.documenturl,
          body.data?.message?.imageUrl, body.data?.message?.audioUrl, body.data?.message?.videoUrl, body.data?.message?.documentUrl,
          body.data?.message?.imageurl, body.data?.message?.audiourl, body.data?.message?.videourl, body.data?.message?.documenturl,
        ) || null;
        const msgType =
          mc.reactionMessage ? "reaction" :
          imageNode ? "image" :
          audioNode ? "audio" :
          videoNode ? "video" :
          documentNode ? "document" :
          stickerNode ? "sticker" :
          body.message?.imageUrl || body.message?.imageurl ? "image" : body.message?.audioUrl || body.message?.audiourl ? "audio" : body.message?.videoUrl || body.message?.videourl ? "video" : "text";

        // The raw mmg.whatsapp.net URLs are encrypted and not directly playable/viewable.
        // Rehost media to public Supabase Storage so the CRM can render it.
        if (["image","audio","video","document","sticker"].includes(msgType)) {
          const ext = msgType === "image" ? "jpg"
            : msgType === "audio" ? "ogg"
            : msgType === "video" ? "mp4"
            : msgType === "sticker" ? "webp"
            : (documentNode?.fileName?.split(".").pop() || documentNode?.filename?.split(".").pop() || mc.documentMessage?.fileName?.split(".").pop() || "bin");

          // 1) Try W-API decrypted download endpoint (works for encrypted WhatsApp media)
          //    W-API requires: mediaKey, directPath, type, mimetype
          const mediaNode = imageNode || audioNode || videoNode || documentNode || stickerNode || {};
          const dlPayload: Record<string, any> = {
            messageId, phone, chatId,
            type: msgType,
            mediaKey: pick(mediaNode.mediaKey, mediaNode.mediakey, mediaNode.media_key, mediaNode.mediaKeyTimestamp, mediaNode.mediakeytimestamp),
            directPath: pick(mediaNode.directPath, mediaNode.directpath, mediaNode.direct_path),
            url: mediaNode.url,
            mimetype: mediaNode.mimetype || (msgType === "audio" ? "audio/ogg; codecs=opus" : undefined),
          };
          let decrypted: string | null = null;
          if (dlPayload.mediaKey && dlPayload.directPath) {
            decrypted = await wapiDownloadMedia(dlPayload);
          }
          let publicUrl: string | null = null;
          if (decrypted) publicUrl = await rehostToStorage(decrypted, ext);

          // 2) Image fallback: use the inline jpegThumbnail (always present in payload)
          if (!publicUrl && msgType === "image" && (imageNode?.jpegThumbnail || imageNode?.JPEGThumbnail || imageNode?.jpegthumbnail)) {
            publicUrl = await rehostToStorage(
              `data:image/jpeg;base64,${imageNode.jpegThumbnail || imageNode.JPEGThumbnail || imageNode.jpegthumbnail}`, "jpg",
            );
          }

          if (publicUrl) mediaUrl = publicUrl;
        }
        try {
          // Never trust an inbound payload's marker; derive it from the existing W-API secret.
          const raw = { ...body };
          delete raw._fbflix_verified_safe_reply;
          if (eventLower === "webhookreceived" && fromMe === false && !isOut && msgType !== "reaction" &&
              WAPI_INSTANCE_ID && String(body.instanceId || body.data?.instanceId || "") === WAPI_INSTANCE_ID) {
            const secret = new URL(req.url).searchParams.get("wa_notice_key") || "";
            if (/^[a-f0-9]{64}$/.test(secret)) {
              try {
                const verifier = await admin.rpc("safebm_verify_reply_webhook", { p_secret: secret });
                if (!verifier.error && verifier.data === true) raw._fbflix_verified_safe_reply = true;
              } catch { /* Preserve normal message handling. */ }
            }
          }
          const row = {
            phone,
            chat_id: chatId || null,
            wapi_message_id: messageId || null,
            direction: isIn ? "in" : "out",
            from_me: !!isOut,
            body: replyMessage || null,
            message_type: msgType,
            media_url: mediaUrl,
            contact_name: contactName,
            status: isIn ? "received" : "sent",
            raw,
          };
          const notice = isIn && !isOut ? await claimNewContactNotice(body, eventLower, phone, messageId, rawChatStr, msgType, fromMe) : null;
          // The CRM has a partial unique index on message ID. PostgREST upsert
          // cannot infer it without its predicate; insert and handle duplicate deliveries.
          // The independently authenticated atomic notice claim is not contingent on CRM storage.
          if (notice) {
            const job = sendClaimedNotice(phone, messageId, notice).catch(() => console.error("Notice send task failed"));
            const runtime = (globalThis as any).EdgeRuntime;
            if (typeof runtime?.waitUntil === "function") runtime.waitUntil(job);
            else await job;
          }
          const saved = await admin.from("whatsapp_messages").insert(row);
          if (!saved.error && raw._fbflix_verified_safe_reply === true && typeof messageId === "string") verifiedSafeReplyId = messageId;
          if (saved.error && saved.error.code !== "23505") console.error("CRM insert error:", saved.error.code);
          // Keep the existing first-contact notice unchanged; never reply twice to one inbound event.
          if (!notice && !saved.error && isIn && !isOut && Deno.env.get("WA_SUPPORT_AWAY_ENABLED") !== "false") {
            const away = await claimNewContactNotice(body, eventLower, phone, messageId, rawChatStr, msgType, fromMe, true);
            if (away) {
              const job = sendClaimedNotice(phone, messageId, away, true).catch(() => console.error("Support away send task failed"));
              const runtime = (globalThis as any).EdgeRuntime;
              if (typeof runtime?.waitUntil === "function") runtime.waitUntil(job);
              else await job;
            }
          }
          // Lia is inbound-only; the database authenticates, locks, deduplicates and
          // checks existing assignment and office hours before returning any reply.
          const liaSender = String(body.sender?.id || body.data?.sender?.id || body.participant || body.data?.participant ||
            body.key?.participant || body.message?.key?.participant || body.data?.key?.participant || body.data?.message?.key?.participant || "");
          const liaRealSender = liaSender.match(/^\+?(\d{8,15})(?:@(?:s\.whatsapp\.net|c\.us))?$/i);
          const liaIndividual = !/@g\.us|@broadcast|status@/i.test(rawChatStr) &&
            !/@g\.us|@broadcast|status@/i.test(liaSender) &&
            (!/@lid/i.test(rawChatStr) || liaRealSender?.[1] === phone) &&
            String(body.connectedPhone || body.data?.connectedPhone || "").replace(/\D/g, "") !== phone;
          if (!notice && !saved.error && isIn && !isOut && raw._fbflix_verified_safe_reply === true &&
              typeof messageId === "string" && liaIndividual &&
              /^\d{8,15}$/.test(phone) && WAPI_TOKEN && WAPI_INSTANCE_ID) {
            const moment = Number(body.moment ?? body.data?.moment);
            if (Number.isFinite(moment) && moment > 0) {
              const at = new Date(moment < 1e12 ? moment * 1000 : moment);
              if (Number.isFinite(at.getTime())) {
                const { data: reply, error } = await admin.rpc("wa_lia_claim", {
                  p_phone: phone, p_message_id: messageId, p_event_at: at.toISOString(),
                  p_secret: new URL(req.url).searchParams.get("wa_notice_key") || "",
                });
                if (error) console.error("Lia claim failed:",error.code);
                if (typeof reply === "string" && reply.trim()) {
                  const job = (async () => {
                    const current = await admin.from("whatsapp_conversations").select("assigned_to,status").eq("phone",phone).maybeSingle();
                    if (current.error || !current.data || current.data.assigned_to || current.data.status !== "open") {
                      await admin.rpc("wa_lia_result",{p_message_id:messageId,p_status:"skipped",p_provider_id:null});
                      return;
                    }
                    await sendClaimedNotice(phone,messageId,reply,false,true);
                  })().catch(() => console.error("Lia send failed"));
                  const runtime = (globalThis as any).EdgeRuntime;
                  if (typeof runtime?.waitUntil === "function") runtime.waitUntil(job);
                  else await job;
                }
              }
            }
          }
        } catch (e) {
          console.error("CRM insert error:", e);
        }
      }
    }

    // Try to find the log entry
    let logEntry = null;

    // ========= CRM: update outgoing message status (sent/delivered/read) =========
    // W-API sends status callbacks (messageStatus / webhookStatus) that reference
    // one of OUR outgoing messages by messageId. Reflect those on whatsapp_messages
    // so the CRM ticks update live (single check → double check → green double check).
    try {
      const normalized = (status || "").toString().toLowerCase();
      const evt = String(event || "").toLowerCase();
      let newStatus: string | null = null;
      if (normalized === "read" || normalized === "viewed" || normalized === "played" || evt.includes("read")) {
        newStatus = "read";
      } else if (
        normalized === "delivered" || normalized === "delivery" || normalized === "received" ||
        normalized === "server" || normalized === "device" ||
        evt.includes("delivery") || evt.includes("delivered")
      ) {
        newStatus = "delivered";
      } else if (normalized === "sent" || normalized === "pending") {
        newStatus = "sent";
      }
      const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3 };
      if (newStatus && messageId) {
        const { data: existing } = await admin
          .from("whatsapp_messages")
          .select("id,status")
          .eq("wapi_message_id", messageId)
          .limit(1)
          .maybeSingle();
        if (existing) {
          const currRank = rank[existing.status as string] || 0;
          const nextRank = rank[newStatus] || 0;
          if (nextRank > currRank) {
            await admin
              .from("whatsapp_messages")
              .update({ status: newStatus })
              .eq("id", existing.id);
          }
        }
      }
    } catch (e) {
      console.error("CRM status update error:", e);
    }

    // 1. Try by wapi_message_id (exact match)
    if (messageId) {
      const { data } = await admin
        .from("whatsapp_logs")
        .select("id, status, phone")
        .eq("wapi_message_id", messageId)
        .limit(1)
        .single();
      logEntry = data;
    }

    // 2. If not found, try by phone + most recent (for status updates and replies)
    if (!logEntry && phone) {
      const { data } = await admin
        .from("whatsapp_logs")
        .select("id, status, phone")
        .eq("phone", phone)
        .in("status", ["sent", "delivered", "read"])
        .order("created_at", { ascending: false })
        .limit(1)
        .single();
      logEntry = data;
    }

    if (!logEntry) {
      console.log("Webhook: log entry not found for", messageId || chatId, "phone:", phone);
      return new Response(JSON.stringify({ ok: true, not_found: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const now = new Date().toISOString();
    const updates: Record<string, any> = {};

    // Map W-API status to our tracking
    const normalizedStatus = (status || "").toString().toLowerCase();
    // `event` is already declared above; reuse it lowercased here
    const eventStr = String(event || "").toLowerCase();

    // Status progression: sent -> delivered -> read
    const currentStatus = logEntry.status;

    if (normalizedStatus === "delivered" || normalizedStatus === "delivery" || normalizedStatus === "received" || normalizedStatus === "server" || eventStr.includes("delivery")) {
      if (currentStatus === "sent" || currentStatus === "delivered") {
        updates.delivered_at = now;
        updates.status = "delivered";
      }
    }

    if (normalizedStatus === "read" || normalizedStatus === "viewed" || eventStr.includes("read")) {
      updates.delivered_at = updates.delivered_at || now;
      updates.read_at = now;
      updates.status = "read";
    }

    // Incoming message = reply (not from us)
    if (fromMe === false || body.type === "ReceivedCallback" || body.event === "messages.upsert" || eventStr === "webhookreceived") {
      if (fromMe === false && !isGroup) {
        updates.replied_at = now;
        updates.safebm_verified_inbound_id = verifiedSafeReplyId;
        if (replyMessage) updates.reply_message = replyMessage.slice(0, 1000);
        updates.status = "replied";
      }
    }

    if (normalizedStatus === "failed" || normalizedStatus === "error") {
      updates.status = "failed";
      updates.error_message = JSON.stringify(body.data || body.error || "webhook reported failure");
    }

    if (Object.keys(updates).length > 0) {
      const { error } = await admin
        .from("whatsapp_logs")
        .update(updates)
        .eq("id", logEntry.id);

      if (error) console.error("Webhook update error:", error);
      else console.log(`Webhook: updated log ${logEntry.id} =>`, JSON.stringify(updates));
    } else {
      console.log("Webhook: no status update needed, event:", event, "status:", normalizedStatus, "fromMe:", fromMe);
    }

    return new Response(JSON.stringify({ ok: true, updated: logEntry.id }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("Webhook error:", e);
    return new Response(JSON.stringify({ ok: true, error: String(e) }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200,
    });
  }
});