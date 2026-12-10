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
  // Do not repeatedly call an unsupported endpoint or report a false import success.
  return err("A consulta direta de histórico não está disponível nesta integração. Novas mensagens chegam por webhook.",501);
});
