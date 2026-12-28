import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "GET") return new Response("Método inválido", { status: 405, headers });
  try {
    const authorization = req.headers.get("Authorization");
    const anon = Deno.env.get("SUPABASE_ANON_KEY");
    const url = Deno.env.get("SUPABASE_URL");
    if (!authorization?.startsWith("Bearer ") || !anon || !url)
      return new Response("Autenticação necessária", { status: 401, headers });
    const client = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError || !auth.user)
      return new Response("Autenticação necessária", { status: 401, headers });
    const path = new URL(req.url).searchParams.get("path");
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some(x => x === "." || x === ".."))
      return new Response("Caminho inválido", { status: 400, headers });
    // Use caller's JWT: storage RLS enforces folder ownership or admin access.
    const { data, error } = await client.storage.from("documents").download(path);
    if (error || !data) return new Response("Arquivo indisponível", { status: 404, headers });
    return new Response(data, { headers: { ...headers, "Content-Type": "application/octet-stream", "Content-Disposition": "attachment" } });
  } catch {
    return new Response("Arquivo indisponível", { status: 500, headers });
  }
});
