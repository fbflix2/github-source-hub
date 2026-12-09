const permissionAliases: Record<string, string[]> = {
  "/admin/ferramentas": ["/admin/ferramentas-2fa"],
  "/admin/ferramentas/2fa": ["/admin/ferramentas-2fa"],
  "/admin/ferramentas/imagens": ["/admin/imagens", "/admin/emissor-doc"],
};

export function normalizeAdminAllowedPaths(paths: string[] | null | undefined): Set<string> {
  const normalized = new Set<string>();

  for (const rawPath of paths ?? []) {
    if (!rawPath) continue;

    normalized.add(rawPath);

    const aliases = permissionAliases[rawPath] ?? [];
    aliases.forEach((alias) => normalized.add(alias));
  }

  if (normalized.has("/admin/estoque")) {
    normalized.add("/admin/blocagem");
    normalized.add("/admin/reciclagem");
  }

  normalized.add("/admin/chat");
  normalized.add("/admin/aquecimento-guia");
  normalized.add("/admin/operador-financeiro");
  normalized.add("/admin/aquecimento-config");

  for (const path of [...normalized]) {
    const parts = path.split("/").filter(Boolean);

    for (let i = 2; i < parts.length; i++) {
      normalized.add(`/${parts.slice(0, i).join("/")}`);
    }
  }

  return normalized;
}
// Financial management is reserved for the administrator regardless of saved menu permissions.
const adminFinancialRoutes = ["/admin/dash-fabricio", "/admin/openpix", "/admin/auditoria/balanco", "/admin/auditoria/centro-custos", "/admin/auditoria/investimentos", "/admin/auditoria/projecao-lucro", "/admin/auditoria/caixa", "/admin/revendedores/custo-proxy", "/admin/clientes/ativos"];
export function isAdminFinancialPath(path: string): boolean {
  const normalized = path.replace(/\/+$/, "") || "/";
  return normalized === "/admin" || normalized === "/admin/auditoria" || adminFinancialRoutes.some(p => normalized === p || normalized.startsWith(p + "/"));
}
