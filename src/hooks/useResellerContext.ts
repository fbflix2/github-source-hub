import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { readImpersonationContext, matchesImpersonationTarget } from "@/lib/impersonation-context";

const MAIN_HOSTS = [
  "fbflix.com.br",
  "www.fbflix.com.br",
  "fbflix1.lovable.app",
  "localhost",
];

const STORAGE_KEY = "fbflix_reseller_id";
const STORAGE_SLUG_KEY = "fbflix_reseller_slug";
const LOOKUP_TIMEOUT_MS = 3500;

const withTimeout = async <T,>(promise: PromiseLike<T>, fallback: T): Promise<T> => {
  const timeout = new Promise<T>((resolve) => {
    window.setTimeout(() => resolve(fallback), LOOKUP_TIMEOUT_MS);
  });
  return Promise.race([Promise.resolve(promise), timeout]);
};

const getSlugFromRedirect = (searchParams: URLSearchParams) => {
  if (typeof window === "undefined") return null;
  const redirect = searchParams.get("redirect");
  if (!redirect) return null;
  try {
    const redirectUrl = new URL(redirect, window.location.origin);
    return redirectUrl.searchParams.get("r")?.trim().toLowerCase() || null;
  } catch {
    return null;
  }
};

/**
 * Resolve o reseller_id ativo a partir de:
 *  1. query string `?r=<slug>` (loja pública -> checkout)
 *  2. hostname (custom_domain do revendedor)
 *  3. localStorage (persistido durante a jornada)
 *
 * Retorna { resellerId, resellerSlug, loading }.
 */
export function useResellerContext() {
  const [searchParams] = useSearchParams();
  const [resellerId, setResellerId] = useState<string | null>(null);
  const [resellerSlug, setResellerSlug] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const context = readImpersonationContext();
        if (context.active) {
          const { data: { user }, error } = await supabase.auth.getUser();
          if (error || !matchesImpersonationTarget(context, user?.id)) return;
          const { data: bindingData, error: bindingError } = await supabase.rpc("get_my_reseller_binding" as any);
          const binding = Array.isArray(bindingData) ? bindingData[0] : bindingData;
          if (bindingError || !binding?.slug || binding.is_owner) return;
          const { data: publicData } = await supabase.rpc("get_reseller_public_by_slug", { _slug: binding.slug });
          const reseller = Array.isArray(publicData) ? publicData[0] : publicData;
          if (!cancelled && reseller?.id) {
            setResellerId(reseller.id);
            setResellerSlug(reseller.slug || binding.slug);
          }
          return; // Never use or overwrite the administrator's stored reseller context.
        }
        const querySlug = (searchParams.get("r") || "").trim().toLowerCase();
        const redirectSlug = getSlugFromRedirect(searchParams);
        const host = typeof window !== "undefined" ? window.location.hostname.toLowerCase() : "";
        const isMainHost =
          !host ||
          MAIN_HOSTS.includes(host) ||
          host.endsWith(".lovableproject.com") ||
          host.endsWith(".lovable.app");

        let slug: string | null = querySlug || redirectSlug || null;
        if (!slug && !isMainHost) {
          const { data } = await withTimeout(
            supabase.rpc("get_reseller_slug_by_domain", { _domain: host }),
            { data: null, error: null } as any,
          );
          if (data) slug = String(data);
        }
        if (!slug && typeof window !== "undefined") {
          slug = localStorage.getItem(STORAGE_SLUG_KEY);
        }

        if (!slug) {
          if (!cancelled) setLoading(false);
          return;
        }

        const { data: publicData } = await withTimeout(
          supabase.rpc("get_reseller_public_by_slug", { _slug: slug }),
          { data: null, error: null } as any,
        );
        const publicReseller = Array.isArray(publicData) ? publicData[0] : publicData;

        if (!cancelled && publicReseller?.id) {
          setResellerId(publicReseller.id);
          setResellerSlug(publicReseller.slug || slug);
          try {
            localStorage.setItem(STORAGE_KEY, publicReseller.id);
            localStorage.setItem(STORAGE_SLUG_KEY, publicReseller.slug || slug);
          } catch { /* noop */ }
        }
      } catch (e) {
        console.warn("useResellerContext error", e);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [searchParams]);

  return { resellerId, resellerSlug, loading };
}

export function clearResellerContext() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(STORAGE_SLUG_KEY);
  } catch { /* noop */ }
}