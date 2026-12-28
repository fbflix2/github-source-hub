// Shared staff MFA enforcement. This never grants access: endpoint-specific
// authentication, authorization and service/cron checks still run.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export function verifiedAal(token: string): string | null {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, "=")))?.aal ?? null;
  } catch { return null; }
}
function deny(message: string, status: number) {
  return new Response(JSON.stringify({error:message}), {status, headers: {
    "Access-Control-Allow-Origin":"*", "Content-Type":"application/json", "Cache-Control":"no-store",
  }});
}
export async function guardStaffMfa(req: Request): Promise<Response | null> {
  if (req.method === "OPTIONS") return null;
  const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1]?.trim();
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  // Internal calls and public routes continue through their existing checks.
  if (!token || token === service || token === anon || token.split(".").length !== 3) return null;
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, service!, {
      auth:{persistSession:false,autoRefreshToken:false},
    });
    const {data:{user},error} = await admin.auth.getUser(token);
    // A JWT-shaped human credential must be authenticated here; a route that
    // independently accepts signed claims must not bypass MFA on Auth failure.
    if (error || !user?.id) return deny("Sessão inválida. Entre novamente.",401);
    if (verifiedAal(token) === "aal2") return null;
    const check = await admin.rpc("staff_mfa_required", {p_user:user.id});
    if (check.error || typeof check.data !== "boolean") return deny("Não foi possível validar a segurança da sessão.",503);
    return check.data ? deny("Confirme a autenticação de dois fatores no painel da equipe.",403) : null;
  } catch { return deny("Não foi possível validar a segurança da sessão.",503); }
}
