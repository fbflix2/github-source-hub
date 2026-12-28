import { guardStaffMfa } from "../_shared/staff-mfa.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

function verifiedJwtAal(token: string): string | null {
  // Called only AFTER Auth has validated this same bearer token with getUser.
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")))?.aal ?? null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método inválido" }, 405);

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Não autorizado" }, 401);
    const token = authHeader.slice(7);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const callerClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user: caller }, error: callerError } = await callerClient.auth.getUser(token);
    if (callerError || !caller) return json({ error: "Não autorizado" }, 401);

    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json({ error: "Requisição inválida" }, 400); }
    const { target_user_id: requested, admin_origin, action = "access" } = body;
    if (!isUuid(requested) || (action !== "access" && action !== "preview")) {
      return json({ error: "Cliente ou ação inválida" }, 400);
    }
    const targetUserId = requested.toLowerCase();

    const adminClient = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const [{ data: roleRows, error: rolesError }, { data: callerProfile, error: profileError }] = await Promise.all([
      adminClient.from("user_roles").select("role").eq("user_id", caller.id).in("role", ["admin", "moderator"]),
      adminClient.from("profiles").select("status").eq("user_id", caller.id).maybeSingle(),
    ]);
    if (rolesError || profileError || !callerProfile || callerProfile.status !== "active") {
      return json({ error: "Acesso negado" }, 403);
    }
    const isAdmin = !!roleRows?.some(row => row.role === "admin");
    const isModerator = !!roleRows?.some(row => row.role === "moderator");
    if (isAdmin && verifiedJwtAal(token) !== "aal2") {
      return json({ error: "Confirme a autenticação de dois fatores no painel administrativo." }, 403);
    }

    let resellerId: string | null = null;
    if (!isAdmin && !isModerator) {
      const { data: reseller, error: resellerError } = await adminClient.from("resellers")
        .select("id, status").eq("user_id", caller.id).maybeSingle();
      if (resellerError || !reseller || reseller.status !== "active") return json({ error: "Acesso negado" }, 403);
      resellerId = reseller.id;
      const [{ data: orders, error: orderError }, { data: subs, error: subError }, { data: binding, error: bindingError }] = await Promise.all([
        adminClient.from("orders").select("id").eq("reseller_id", resellerId).eq("user_id", targetUserId).limit(1),
        adminClient.from("subscriptions").select("id").eq("reseller_id", resellerId).eq("user_id", targetUserId).limit(1),
        adminClient.from("profiles").select("user_id").eq("reseller_id", resellerId).eq("user_id", targetUserId).maybeSingle(),
      ]);
      if (orderError || subError || bindingError || !(orders?.length || subs?.length || binding)) {
        return json({ error: "Este cliente não pertence à sua carteira" }, 403);
      }
    }

    // Full login requires a verified administrator; a moderator or reseller
    // may consult only the scoped summary and cannot acquire a customer's JWT.
    if (action === "access" && !isAdmin) return json({ error: "Use a consulta de dados, sem entrar na conta do cliente." }, 403);

    const { data: { user: targetUser }, error: targetError } = await adminClient.auth.admin.getUserById(targetUserId);
    if (targetError || !targetUser) return json({ error: "Cliente não encontrado" }, 404);
    const profileSelect = isAdmin ? "user_id, full_name, created_at, status, balance" : "user_id, full_name, created_at, status";
    const { data: profile, error: targetProfileError } = await adminClient.from("profiles")
      .select(profileSelect).eq("user_id", targetUserId).maybeSingle();
    if (targetProfileError) return json({ error: "Não foi possível consultar o cliente" }, 500);
    const targetBanned = !!targetUser.banned_until && new Date(targetUser.banned_until).getTime() > Date.now();

    if (action === "preview") {
      const page = typeof body.page === "number" && Number.isSafeInteger(body.page) && body.page >= 0 ? Math.min(body.page, 10000) : 0;
      const pageSize = 100;
      // Every returned row is pinned to the authorized target and (when
      // applicable) the reseller. Never select raw_data or proxy credentials.
      const scoped = () => {
        const q = adminClient.from("subscriptions")
          .select("id,name,type,status,start_date,end_date", { count: "exact" })
          .eq("user_id", targetUserId);
        return resellerId ? q.eq("reseller_id", resellerId) : q;
      };
      const [{ data: subscriptions, count, error: listError }, { count: active, error: activeError }] = await Promise.all([
        scoped().order("start_date", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(page * pageSize, (page + 1) * pageSize - 1),
        scoped().eq("status", "active").limit(1),
      ]);
      if (listError || activeError || count === null || active === null) return json({ error: "Não foi possível consultar as assinaturas" }, 500);
      const row = profile as { full_name?: string | null; created_at?: string | null; status?: string | null; balance?: number | null } | null;
      return json({
        target_user_id: targetUserId,
        profile: {
          full_name: row?.full_name || targetUser.user_metadata?.full_name || "Sem nome",
          created_at: row?.created_at || targetUser.created_at,
          status: targetBanned ? "blocked" : row?.status ?? "unknown",
          // Finance is visible only to an MFA-verified administrator.
          balance: isAdmin && row?.balance != null ? Number(row.balance) : null,
        },
        subscriptions: subscriptions ?? [], total: count, active, page, page_size: pageSize,
      });
    }

    const { data: targetRoles, error: targetRolesError } = await adminClient.from("user_roles")
      .select("role").eq("user_id", targetUserId).in("role", ["admin", "moderator"]);
    if (targetRolesError) return json({ error: "Não foi possível validar o cliente" }, 500);
    if (targetRoles?.length || targetUser.id === caller.id) {
      return json({ error: "Não é permitido entrar como uma conta da equipe." }, 403);
    }
    if (!profile || (profile as { status?: string }).status !== "active" || targetBanned || !targetUser.email) {
      return json({ error: "Conta bloqueada ou indisponível. Utilize a consulta de dados." }, 403);
    }

    const allowedOrigins = new Set([
      "https://fbflix.com.br", "https://www.fbflix.com.br",
      "https://fbflix1.lovable.app", "https://id-preview--26f1d1f2-11d9-44cb-a3de-f54769701ec2.lovable.app",
    ]);
    let clientOrigin = "https://fbflix.com.br";
    if (typeof admin_origin === "string") {
      try {
        const origin = new URL(admin_origin).origin;
        if (allowedOrigins.has(origin)) clientOrigin = origin;
      } catch { /* Use canonical origin. */ }
    }
    const destination = new URL("/", clientOrigin);
    destination.searchParams.set("impersonated", "1");
    destination.searchParams.set("impersonation_target", targetUserId);

    const { data: linkData, error: linkError } = await adminClient.auth.admin.generateLink({
      type: "magiclink", email: targetUser.email, options: { redirectTo: destination.toString() },
    });
    if (linkError || !linkData?.properties?.hashed_token) return json({ error: "Não foi possível gerar o acesso" }, 500);
    const redirectUrl = new URL("/auth/v1/verify", supabaseUrl);
    redirectUrl.searchParams.set("token", linkData.properties.hashed_token);
    redirectUrl.searchParams.set("type", "magiclink");
    redirectUrl.searchParams.set("redirect_to", destination.toString());
    return json({ url: redirectUrl.toString(), target_user_id: targetUserId });
  } catch {
    return json({ error: "Não foi possível acessar o cliente." }, 500);
  }
});
