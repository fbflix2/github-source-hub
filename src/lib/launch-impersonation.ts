import { supabase } from "@/integrations/supabase/client";
import { isIdentity, pinImpersonationTarget, readImpersonationContext, IMPERSONATION_TOKEN_HASH_KEY } from "./impersonation-context";

export async function launchImpersonation(targetUserId: string): Promise<void> {
  if (readImpersonationContext().active) throw new Error("Feche a consulta atual antes de abrir outro cliente.");
  if (!isIdentity(targetUserId)) throw new Error("Cliente inválido");

  // Open synchronously with the user's click, then pin the intended account in
  // the isolated tab. Do not fall back to opening an unpinned popup later.
  const child = window.open("about:blank", "_blank");
  if (!child) throw new Error("Permita a abertura de nova aba e tente novamente.");
  try {
    pinImpersonationTarget(child.sessionStorage, targetUserId);
    child.opener = null;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Sessão administrativa inválida.");
    const baseUrl = import.meta.env.VITE_SUPABASE_URL;
    const res = await fetch(`${baseUrl}/functions/v1/impersonate-user`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
      },
      body: JSON.stringify({ target_user_id: targetUserId, admin_origin: window.location.origin }),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || "Erro ao acessar conta");
    if (payload.target_user_id !== targetUserId) throw new Error("A resposta não corresponde ao cliente selecionado.");
    const url = new URL(payload.url);
    if (url.origin !== new URL(baseUrl).origin || url.pathname !== "/auth/v1/verify") {
      throw new Error("Endereço de acesso inválido.");
    }
    const redirect = new URL(url.searchParams.get("redirect_to") || "");
    if (redirect.origin !== window.location.origin || redirect.pathname !== "/" || redirect.searchParams.get("impersonation_target") !== targetUserId || redirect.searchParams.get("impersonated") !== "1") {
      throw new Error("A identidade do cliente não está vinculada ao acesso.");
    }
    const tokenHash = url.searchParams.get("token");
    if (!tokenHash || url.searchParams.get("type") !== "magiclink") throw new Error("Link de acesso inválido.");
    // Never navigate through the auth service and hope it redirects back
    // with the query marker. Exchange the one-time token in the same-origin
    // child with the target pinned and a separate Supabase storage key.
    redirect.hash = new URLSearchParams({ [IMPERSONATION_TOKEN_HASH_KEY]: tokenHash }).toString();
    child.location.replace(redirect.toString());
  } catch (error) {
    child.close();
    throw error;
  }
}
