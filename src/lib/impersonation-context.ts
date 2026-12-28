// The selected account is an identity constraint, never an authorization grant.
// A preview always uses a separate auth token key and must fail closed.
export const IMPERSONATION_QUERY_KEY = "impersonated";
export const IMPERSONATION_TARGET_QUERY_KEY = "impersonation_target";
export const IMPERSONATION_TAB_KEY = "fbflix_impersonation_tab";
export const IMPERSONATION_TARGET_KEY = "fbflix_impersonation_target";
export const IMPERSONATION_TOKEN_HASH_KEY = "fbflix_impersonation_token";
export const IMPERSONATION_AUTH_KEY = "sb-mxnlerkeygfvdnznoxld-auth-token-impersonate";

export const isIdentity = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

export function readImpersonationContext(storage?: Pick<Storage, "getItem">) {
  const current = storage ?? (typeof window !== "undefined" ? window.sessionStorage : undefined);
  const active = current?.getItem(IMPERSONATION_TAB_KEY) === "1";
  const target = active ? current?.getItem(IMPERSONATION_TARGET_KEY) : null;
  return { active, target: isIdentity(target) ? target.toLowerCase() : null };
}

export function matchesImpersonationTarget(
  context: ReturnType<typeof readImpersonationContext>, userId: unknown,
) {
  return !context.active || (context.target !== null && typeof userId === "string" && context.target === userId.toLowerCase());
}

export function initializeImpersonationContext(url: URL, storage: Storage) {
  if (url.searchParams.get(IMPERSONATION_QUERY_KEY) === "1") {
    const previous = readImpersonationContext(storage);
    const requested = url.searchParams.get(IMPERSONATION_TARGET_QUERY_KEY);
    // New launches must not reuse even an apparently valid old token. If the
    // opener pinned a target, an unexpected redirect target is an error.
    storage.setItem(IMPERSONATION_TAB_KEY, "1");
    storage.removeItem(IMPERSONATION_AUTH_KEY);
    if (isIdentity(requested) && (!previous.active || previous.target === requested.toLowerCase())) {
      storage.setItem(IMPERSONATION_TARGET_KEY, requested.toLowerCase());
    } else {
      storage.removeItem(IMPERSONATION_TARGET_KEY);
    }
    url.searchParams.delete(IMPERSONATION_QUERY_KEY);
    url.searchParams.delete(IMPERSONATION_TARGET_QUERY_KEY);
  }
  return readImpersonationContext(storage);
}

export function pinImpersonationTarget(storage: Storage, target: string) {
  if (!isIdentity(target)) throw new Error("Cliente inválido");
  storage.removeItem(IMPERSONATION_AUTH_KEY);
  storage.setItem(IMPERSONATION_TAB_KEY, "1");
  storage.setItem(IMPERSONATION_TARGET_KEY, target.toLowerCase());
}

// Consume the one-time token from the same-origin fragment, never a query
// string or localStorage. A redirect failure cannot load the normal admin tab.
export function consumeImpersonationToken(url: URL, context: ReturnType<typeof readImpersonationContext>) {
  if (!url.hash) return null;
  const params = new URLSearchParams(url.hash.slice(1));
  const token = params.get(IMPERSONATION_TOKEN_HASH_KEY);
  if (token === null) return null;
  params.delete(IMPERSONATION_TOKEN_HASH_KEY);
  const remaining = params.toString();
  url.hash = remaining ? remaining : "";
  return context.active && context.target && token.trim() ? token : null;
}
