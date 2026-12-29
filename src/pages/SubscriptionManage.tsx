import { useState, useEffect } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useProxyBRSubscriptions, useExchangeProxy, useRenewSubscription, useToggleAutoRenew, getExchangeHistory } from "@/hooks/useProxyBR";
import { useProxyFbflixSubscriptions, useExchangeProxyFbflixProxy, getProxyFbflixExchangeHistory, useToggleProxyFbflixAutoRenew, useSyncProxyFbflixProxyCredentials, useFixRepeatedProxy } from "@/hooks/useProxyFbflix";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { getStoredAdminAccessToken, isImpersonationTab } from "@/lib/admin-session";
import { readImpersonationContext } from "@/lib/impersonation-context";
import { differenceInDays, parseISO, format } from "date-fns";
import { ptBR } from "date-fns/locale";
import type { ProxySubscription } from "@/pages/Subscriptions";

function getStatusInfo(sub: ProxySubscription) {
  if (!sub.end_date) return { status: "active" as const, label: "Ativo", color: "green" };
  const now = new Date();
  const endDate = parseISO(sub.end_date);
  const daysLeft = differenceInDays(endDate, now);
  if (sub.status === "cancelled") return { status: "cancelled" as const, label: "Cancelado", color: "gray" };
  if (daysLeft < 0) return { status: "expired" as const, label: "Expirado", color: "gray" };
  if (daysLeft <= 3) return { status: "expiring" as const, label: "Vencendo", color: "red" };
  return { status: "active" as const, label: "Ativo", color: "green" };
}

export default function SubscriptionManage() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const { data: subscriptions, isLoading } = useProxyBRSubscriptions();
  const { data: proxyfbflixRaw, isLoading: wsLoading } = useProxyFbflixSubscriptions();
  const exchangeMutation = useExchangeProxy();
  const wsExchangeMutation = useExchangeProxyFbflixProxy();
  const fixRepeatedMutation = useFixRepeatedProxy();
  const syncProxyFbflixCredentialsMutation = useSyncProxyFbflixProxyCredentials();
  const renewMutation = useRenewSubscription();
  const autoRenewMutation = useToggleAutoRenew();
  const wsAutoRenewMutation = useToggleProxyFbflixAutoRenew();
  const queryClient = useQueryClient();
  const [showExchangeHistory, setShowExchangeHistory] = useState(false);
  const [extraQuotaQty, setExtraQuotaQty] = useState(1);
  const [isBuyingQuota, setIsBuyingQuota] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<any>(null);

  // Extract the real subscription name (strip __proxy_XXX suffix for multi-proxy codes)
  const realSubName = code?.includes("__proxy_") ? code.split("__proxy_")[0] : code;

  // Search in both ProxyBR and ProxyFbflix subscriptions
  const proxyBRSub = (subscriptions as ProxySubscription[] | undefined)?.find((s) => s.code === code);
  const proxyfbflixSub = (Array.isArray(proxyfbflixRaw) ? proxyfbflixRaw : [])?.find((s: any) => s.code === code);
  const sub = (proxyBRSub || proxyfbflixSub) as ProxySubscription | undefined;
  const isProxyFbflix = !!proxyfbflixSub || (sub as any)?.provider === "proxyfbflix";
  const isRotating = !!(sub as any)?.is_rotating;
  const combinedLoading = isLoading || wsLoading;

  const [cancelProxyOpen, setCancelProxyOpen] = useState(false);
  const [cancelProxyBusy, setCancelProxyBusy] = useState(false);
  const targetId = readImpersonationContext().target;
  const subscriptionId = typeof sub?.id === "string" ? sub.id : null;
  const canPreviewReclaim = isImpersonationTab() && !!targetId && !!subscriptionId &&
    isProxyFbflix && !isRotating && !code?.includes("__proxy_") &&
    ["active", "expiring"].includes(sub?.status || "");
  const invokeAdminReclaim = async (action: string, confirm = false) => {
    if (!targetId || !subscriptionId) throw new Error("Cliente ou assinatura não identificados");
    const admin = await getStoredAdminAccessToken();
    if (!admin) throw new Error("Entre novamente no painel administrativo.");
    const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/proxyfbflix-api`, {
      method:"POST", headers:{
        "Content-Type":"application/json",
        apikey:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization:`Bearer ${admin.token}`,
      },
      body: JSON.stringify({action, subscription_id:subscriptionId, target_user_id:targetId, confirm}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result?.error || "Não foi possível validar a operação");
    return result;
  };
  const {data: reclaimPreview} = useQuery({
    queryKey:["admin-proxy-reclaim-preview",targetId,subscriptionId],
    enabled:canPreviewReclaim,
    queryFn:()=>invokeAdminReclaim("admin-cancel-proxy-preview"),
    retry:false, staleTime:30_000, refetchOnWindowFocus:false,
  });

  // Fetch the price: first try order_items, then fallback to product catalog price
  const { data: customerPrice } = useQuery({
    queryKey: ["subscription-customer-price", code, sub?.totalProxies, sub?.product_name],
    queryFn: async () => {
      if (!realSubName) return null;

      const totalProxies = sub?.totalProxies ?? 1;

      // Try order_items first
      const { data: orderItem } = await supabase
        .from("order_items")
        .select("price")
        .contains("delivery_data", { subscription_code: realSubName })
        .limit(1)
        .maybeSingle();
      if (orderItem?.price != null) {
        return Number(orderItem.price);
      }

      // Try via subscription user/product (latest matching order_item)
      const { data: subRow } = await supabase
        .from("subscriptions")
        .select("user_id, product_id")
        .eq("name", realSubName)
        .maybeSingle();
      if (subRow?.user_id && subRow?.product_id) {
        const { data: oiByProduct } = await supabase
          .from("order_items")
          .select("price, created_at, orders!inner(user_id)")
          .eq("product_id", subRow.product_id)
          .eq("orders.user_id", subRow.user_id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if ((oiByProduct as any)?.price != null) {
          return Number((oiByProduct as any).price);
        }
      }

      // For ProxyFbflix subs, fallback to catalog price from the join
      if ((sub as any)?.customer_price != null) {
        return Number((sub as any).customer_price);
      }

      // Fallback: find product by external_id (API product id) or name match
      const raw = (sub?.raw_data || {}) as Record<string, any>;

      // Preço de renovação salvo na própria assinatura
      const rp = raw?.renewal_price;
      if (rp != null && !isNaN(Number(rp)) && Number(rp) > 0) {
        return Number(rp);
      }

      const apiProductId = raw?.product?.id;
      if (apiProductId) {
        const { data: product } = await supabase
          .from("products")
          .select("price")
          .eq("external_id", String(apiProductId))
          .maybeSingle();
        if (product?.price != null) return Number(product.price);
      }

      // Preço efetivamente pago no pedido original — apenas o item desta assinatura
      const originOrderId = raw?.order_id || raw?.originating_order_id;
      if (originOrderId) {
        const { data: ois } = await supabase
          .from("order_items")
          .select("price, product_id, name, delivery_data")
          .eq("order_id", String(originOrderId));
        const items = (ois || []) as any[];
        const subProductId = subRow?.product_id || null;
        const rawName = String(raw?.product_name || raw?.product?.name || "").toLowerCase().trim();
        const pick =
          items.find((i) => i.delivery_data?.subscription_code && String(i.delivery_data.subscription_code) === realSubName) ||
          (subProductId ? items.find((i) => i.product_id === subProductId) : null) ||
          (rawName ? items.find((i) => (i.name || "").toLowerCase().trim() === rawName) : null) ||
          (items.length === 1 ? items[0] : null) ||
          items.find((i) => /proxy/i.test(i.name || "") && (isRotating === /rotativ|rotating/i.test(i.name || ""))) ||
          null;
        const paid = Number(pick?.price);
        if (Number.isFinite(paid) && paid > 0) return paid;
      }

      // Último recurso: preço padrão do proxy dedicado (BR)
      if (!isRotating) return 21;


      return null;

    },
    enabled: !!code && !combinedLoading && !!sub,
  });

  const [profileName, setProfileName] = useState("");
  const [savedProfile, setSavedProfile] = useState<string | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Load profile_tag from subscription data
  useEffect(() => {
    if (sub && !profileLoaded) {
      setSavedProfile(sub.profile_tag || null);
      setProfileLoaded(true);
    }
  }, [sub, profileLoaded]);

  if (combinedLoading) {
    return (
      <div className="space-y-6 animate-fade-in py-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-[400px] w-full rounded-2xl" />
      </div>
    );
  }

  if (!sub) {
    return (
      <div className="flex flex-col items-center justify-center py-24 animate-fade-in">
        <span className="material-symbols-outlined text-[48px] text-text-secondary mb-4">search_off</span>
        <p className="text-foreground font-bold text-lg">Assinatura não encontrada</p>
        <Button variant="outline" className="mt-4" onClick={() => navigate("/subscriptions")}>
          Voltar
        </Button>
      </div>
    );
  }

  const { status, label, color } = getStatusInfo(sub);
  const endDate = sub.end_date ? parseISO(sub.end_date) : new Date();
  // For monthly subscriptions, show cycle start as endDate - 30 days instead of original start_date
  const cycleStart = sub.end_date ? new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000) : new Date();
  const startDate = cycleStart;
  const daysLeft = Math.max(0, differenceInDays(endDate, new Date()));
  const totalDays = 30;
  const elapsed = totalDays - daysLeft;
  const progress = totalDays > 0 ? Math.min(100, Math.max(0, (elapsed / totalDays) * 100)) : 0;


  // Determine the tag key: for multi-proxy subs use per-proxy key, otherwise use profile_tag
  const proxyIdFromCode = code?.includes("__proxy_") ? code.split("__proxy_")[1] : null;
  const tagKey = proxyIdFromCode ? `profile_tag_${proxyIdFromCode}` : "profile_tag";

  const handleSaveProfile = async () => {
    const trimmed = profileName.trim();
    setSavedProfile(trimmed || null);
    setIsEditingProfile(false);

    // Persist to DB in raw_data
    if (code) {
      const subType = String(sub.type || (isProxyFbflix ? "proxyfbflix" : "proxybr"));
      const { data: subRow } = await supabase
        .from("subscriptions")
        .select("id, raw_data")
        .eq("name", realSubName!)
        .eq("type", subType)
        .maybeSingle();

      if (subRow) {
        const updatedRaw = { ...((subRow.raw_data as Record<string, any>) || {}), [tagKey]: trimmed || null };
        await supabase.from("subscriptions").update({ raw_data: updatedRaw as any }).eq("id", subRow.id);
        queryClient.invalidateQueries({ queryKey: isProxyFbflix ? ["proxyfbflix-subscriptions"] : ["proxybr-subscriptions"] });
      }
    }

    toast.success(trimmed ? "Perfil salvo!" : "Perfil removido!");
  };

  const handleRemoveProfile = async () => {
    setSavedProfile(null);
    setProfileName("");

    if (code) {
      const subType = String(sub.type || (isProxyFbflix ? "proxyfbflix" : "proxybr"));
      const { data: subRow } = await supabase
        .from("subscriptions")
        .select("id, raw_data")
        .eq("name", realSubName!)
        .eq("type", subType)
        .maybeSingle();

      if (subRow) {
        const updatedRaw = { ...((subRow.raw_data as Record<string, any>) || {}), [tagKey]: null };
        await supabase.from("subscriptions").update({ raw_data: updatedRaw as any }).eq("id", subRow.id);
        queryClient.invalidateQueries({ queryKey: isProxyFbflix ? ["proxyfbflix-subscriptions"] : ["proxybr-subscriptions"] });
      }
    }

    toast.success("Perfil removido!");
  };

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    toast.success("Copiado!");
    setTimeout(() => setCopiedField(null), 2000);
  };

  const statusBadge = {
    active: "bg-green-500/10 text-green-500 border-green-500/20",
    expiring: "bg-danger/10 text-danger border-danger/20",
    expired: "bg-muted text-text-secondary border-border",
    cancelled: "bg-muted text-text-secondary border-border",
  }[status];

  return (
    <div className="space-y-3 animate-fade-in pb-4">
      {/* Back + Header */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => navigate("/subscriptions")}
          className="w-8 h-8 rounded-lg bg-muted border border-border flex items-center justify-center text-text-secondary hover:text-foreground hover:border-foreground transition-all"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
        </button>
        <div className="flex-1 flex items-center gap-3 flex-wrap">
          <h1 className="text-lg font-black text-foreground tracking-tight">{sub.name || sub.code}</h1>
          {sub.proxyLabel && (
            <span className="text-[9px] uppercase font-bold px-2 py-0.5 rounded-md border bg-primary/10 text-primary border-primary/20">
              {sub.proxyLabel}
            </span>
          )}
          <span className={`text-[9px] uppercase font-bold px-2 py-0.5 rounded-md border ${statusBadge}`}>
            {label}
          </span>
          {sub.product_name && (
            <span className="text-text-secondary text-xs flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">dns</span>
              {sub.product_name}
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* Left Column */}
        <div className="lg:col-span-2 space-y-3">
          {/* Period */}
          <div className="glass-card rounded-xl p-4 space-y-3">
            <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
              <span className="material-symbols-outlined text-primary text-base">schedule</span>
              Período da Assinatura
            </h2>
            <div className="grid grid-cols-4 gap-2">
              {[
                { label: "Início", value: format(startDate, "dd MMM yyyy", { locale: ptBR }) },
                { label: "Vencimento", value: format(endDate, "dd MMM yyyy", { locale: ptBR }) },
                { label: "Dias Restantes", value: String(daysLeft), highlight: true },
                { label: "Valor Pago", value: customerPrice != null ? `R$ ${Number(customerPrice).toFixed(2).replace('.', ',')}` : "—" },
              ].map((item) => (
                <div key={item.label} className="bg-muted/50 rounded-lg p-2.5 border border-border">
                  <p className="text-text-secondary text-[10px] uppercase tracking-wider font-semibold">{item.label}</p>
                  <p className={`font-bold text-sm mt-0.5 ${item.highlight ? (status === "expiring" ? "text-danger" : "text-green-500") : "text-foreground"}`}>
                    {item.value}
                  </p>
                </div>
              ))}
            </div>
            <div className="w-full h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${status === "expiring" ? "bg-danger" : "bg-green-500"}`}
                style={{ width: `${progress}%` }}
              />
            </div>
            {!isProxyFbflix && (status === "expiring" || status === "expired") && (
              <Button size="sm" onClick={() => renewMutation.mutate(sub.name)} disabled={renewMutation.isPending} className="bg-primary hover:bg-primary/80 text-primary-foreground font-bold text-xs">
                <span className="material-symbols-outlined mr-1 text-sm">replay</span>
                {renewMutation.isPending ? "Renovando..." : "Renovar"}
              </Button>
            )}
          </div>

          {/* Proxy Details */}
          {sub.proxy && (
            <div className="glass-card rounded-xl p-4 space-y-3">
              <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-base">vpn_key</span>
                {isRotating ? "Credenciais do Proxy Rotativo" : "Dados do Proxy"}
              </h2>

              {isRotating ? (
                <>
                  {/* Rotating proxy: show all endpoint variants */}
                  {(() => {
                    const proxyData = sub.proxy as any;
                    const host = proxyData.ip || "p.proxyfbflix.io";
                    const convertedHost = proxyData.converted_host;
                    const altPort = proxyData.alt_http_port || 3128;
                    const socks5Port = proxyData.socks5_port || 1080;

                    const endpoints = [
                      { label: "HTTP", value: `${host}:${proxyData.port}`, key: "http-main" },
                      { label: "HTTP (alt)", value: `${host}:${altPort}`, key: "http-alt" },
                      { label: "SOCKS5", value: `${host}:${socks5Port}`, key: "socks5" },
                    ];

                    if (convertedHost) {
                      endpoints.push(
                        { label: "HTTP (IP)", value: `${convertedHost}:${proxyData.port}`, key: "http-ip" },
                        { label: "HTTP (IP alt)", value: `${convertedHost}:${altPort}`, key: "http-ip-alt" },
                      );
                    }

                    return (
                      <div className="space-y-3">
                        {/* Endpoints */}
                        <div>
                          <p className="text-text-secondary text-[10px] uppercase tracking-wider font-semibold mb-1.5">Endpoints Disponíveis</p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {endpoints.map((ep) => (
                              <div key={ep.key} className="flex items-center justify-between p-2 rounded-lg bg-muted/50 border border-border group">
                                <div className="min-w-0">
                                  <p className="text-text-secondary text-[9px] uppercase tracking-wider font-semibold">{ep.label}</p>
                                  <p className="text-foreground font-mono font-medium text-xs mt-0.5 truncate">{ep.value}</p>
                                </div>
                                <button onClick={() => copyToClipboard(ep.value, ep.key)} className="text-text-secondary hover:text-foreground ml-1 shrink-0">
                                  <span className="material-symbols-outlined text-sm">{copiedField === ep.key ? "check" : "content_copy"}</span>
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Credentials */}
                        <div className="grid grid-cols-2 gap-1.5">
                          {[
                            { label: "Usuário", value: proxyData.username || "—", key: "user" },
                            { label: "Senha", value: proxyData.password || "—", key: "pass" },
                            { label: "País", value: "🇧🇷 Brasil", key: "country" },
                            { label: "Tipo", value: "Rotativo Residencial", key: "type" },
                          ].map((item) => (
                            <div key={item.key} className="flex items-center justify-between p-2 rounded-lg bg-muted/50 border border-border group">
                              <div className="min-w-0">
                                <p className="text-text-secondary text-[9px] uppercase tracking-wider font-semibold">{item.label}</p>
                                <p className="text-foreground font-mono font-medium text-xs mt-0.5 truncate">{item.value}</p>
                              </div>
                              {item.value !== "—" && item.key !== "country" && item.key !== "type" && (
                                <button onClick={() => copyToClipboard(item.value, item.key)} className="text-text-secondary hover:text-foreground ml-1 shrink-0">
                                  <span className="material-symbols-outlined text-sm">{copiedField === item.key ? "check" : "content_copy"}</span>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>

                        {/* Copy buttons */}
                        {proxyData.username && proxyData.password && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const bestHost = convertedHost || host;
                                copyToClipboard(`${bestHost}:${proxyData.port}:${proxyData.username}:${proxyData.password}`, "all-http");
                              }}
                              className="text-xs h-8"
                            >
                              <span className="material-symbols-outlined text-sm mr-1">{copiedField === "all-http" ? "check" : "content_copy"}</span>
                              {copiedField === "all-http" ? "Copiado!" : "Copiar HTTP (Recomendado)"}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                const bestHost = convertedHost || host;
                                copyToClipboard(`${bestHost}:${socks5Port}:${proxyData.username}:${proxyData.password}`, "all-socks");
                              }}
                              className="text-xs h-8"
                            >
                              <span className="material-symbols-outlined text-sm mr-1">{copiedField === "all-socks" ? "check" : "content_copy"}</span>
                              {copiedField === "all-socks" ? "Copiado!" : "Copiar SOCKS5"}
                            </Button>
                          </div>
                        )}

                        {/* JultiLogin / Multilogin guide */}
                        <div className="p-3 rounded-lg bg-accent/10 border border-accent/20 space-y-1.5">
                          <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-accent-foreground text-sm">tips_and_updates</span>
                            <span className="text-accent-foreground text-xs font-bold">Configuração para JultiLogin / Multilogin</span>
                          </div>
                          <ul className="text-accent-foreground text-[10px] space-y-0.5 list-disc list-inside">
                            <li>Use <strong>HTTP</strong> como tipo de proxy</li>
                            {convertedHost && <li>Prefira o <strong>IP ({convertedHost})</strong> se a ferramenta rejeitar domínio</li>}
                            <li>Se a porta <strong>80</strong> falhar, tente <strong>3128</strong></li>
                            <li>Para SOCKS5, use a porta <strong>1080</strong></li>
                            <li>Preencha <strong>usuário e senha</strong> sempre</li>
                          </ul>
                        </div>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { label: "Endereço IP", value: sub.proxy.ip, key: "ip" },
                      { label: "Porta", value: String(sub.proxy.port), key: "port" },
                      { label: "Usuário", value: sub.proxy.username || "—", key: "user" },
                      { label: "Senha", value: sub.proxy.password || "—", key: "pass" },
                      { label: "Protocolo", value: sub.proxy.protocol || "SOCKS5", key: "proto" },
                    ].map((item) => (
                      <div key={item.key} className="flex items-center justify-between p-2 rounded-lg bg-muted/50 border border-border group">
                        <div className="min-w-0">
                          <p className="text-text-secondary text-[9px] uppercase tracking-wider font-semibold">{item.label}</p>
                          <p className="text-foreground font-mono font-medium text-xs mt-0.5 truncate">{item.value}</p>
                        </div>
                        {item.value !== "—" && (
                          <button onClick={() => copyToClipboard(item.value, item.key)} className="text-text-secondary hover:text-foreground ml-1 shrink-0">
                            <span className="material-symbols-outlined text-sm">{copiedField === item.key ? "check" : "content_copy"}</span>
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Bandwidth Info for Rotating Proxies */}
          {isRotating && (
            <div className="glass-card rounded-xl p-4 space-y-3">
              <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-base">data_usage</span>
                Consumo de Banda
              </h2>
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-muted/50 rounded-lg p-2.5 border border-border">
                  <p className="text-text-secondary text-[10px] uppercase tracking-wider font-semibold">Plano</p>
                   <p className="text-foreground font-bold text-lg mt-0.5">
                     {sub.gb_purchased || (customerPrice ? Math.floor(Number(customerPrice) / 50) : 0)} GB
                   </p>
                </div>
                <div className="bg-muted/50 rounded-lg p-2.5 border border-border">
                  <p className="text-text-secondary text-[10px] uppercase tracking-wider font-semibold">Valor Pago</p>
                  <p className="text-foreground font-bold text-lg mt-0.5">
                    {customerPrice != null ? `R$ ${Number(customerPrice).toFixed(2).replace('.', ',')}` : `R$ ${((sub.gb_purchased || 0) * 50).toFixed(2).replace('.', ',')}`}
                  </p>
                </div>
              </div>
              <div className="p-3 rounded-lg bg-accent/10 border border-accent/20">
                <div className="flex items-center gap-2 text-xs">
                  <span className="material-symbols-outlined text-accent-foreground text-sm">info</span>
                  <span className="text-accent-foreground">O consumo de banda é compartilhado no pool do plano. Gerencie seu uso para máxima eficiência.</span>
                </div>
              </div>
            </div>
          )}

          {/* Hide exchange for rotating proxies */}
          {!isRotating && (
          <div className="glass-card rounded-xl p-4 space-y-3">
            <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
              <span className="material-symbols-outlined text-primary text-base">person_pin</span>
              Perfil Vinculado
            </h2>
            {savedProfile ? (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-foreground/10 backdrop-blur-sm border border-foreground/20 text-foreground text-xs font-semibold">
                  <span className="material-symbols-outlined text-sm text-primary">verified</span>
                  {savedProfile}
                  <button
                    onClick={handleRemoveProfile}
                    className="ml-0.5 text-text-secondary hover:text-foreground transition-colors"
                  >
                    <span className="material-symbols-outlined text-sm">close</span>
                  </button>
                </span>
                <button
                  onClick={() => { setProfileName(savedProfile); setIsEditingProfile(true); }}
                  className="text-text-secondary hover:text-foreground transition-colors"
                  title="Editar"
                >
                  <span className="material-symbols-outlined text-sm">edit</span>
                </button>
              </div>
            ) : (
              <div className="flex gap-2">
              <Input
                  placeholder="Ex: Perfil 01 ou BM-1234"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleSaveProfile()}
                  className="bg-muted border-border text-foreground h-7 text-xs max-w-[200px]"
                  autoFocus={isEditingProfile}
                />
                <Button size="sm" onClick={handleSaveProfile} disabled={!profileName.trim()} className="bg-primary hover:bg-primary/90 text-primary-foreground font-bold shrink-0 text-xs h-7 px-3">
                  Adicionar
                </Button>
              </div>
            )}
            {!savedProfile && !isEditingProfile && (
              <p className="text-text-secondary text-[10px]">Opcional — informe em qual perfil este proxy está sendo usado.</p>
            )}
          </div>
          )}
        </div>

        {/* Right Column */}
        <div className="space-y-3">
          {/* Info */}
          <div className="glass-card rounded-xl p-4 space-y-2">
            <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
              <span className="material-symbols-outlined text-primary text-base">info</span>
              Informações
            </h2>
            <div className="space-y-1.5">
              {[
                { label: "Código", value: sub.code, mono: true },
                { label: "Status", value: label, className: status === "active" ? "text-green-500 font-bold" : status === "expiring" ? "text-danger font-bold" : "text-text-secondary" },
                ...(sub.product_name ? [{ label: "Produto", value: sub.product_name }] : []),
                ...(sub.proxy?.protocol ? [{ label: "Protocolo", value: sub.proxy.protocol }] : []),
              ].map((item) => (
                <div key={item.label} className="flex justify-between text-xs">
                  <span className="text-text-secondary">{item.label}</span>
                  <span className={`${'mono' in item && item.mono ? 'font-mono' : ''} ${'className' in item ? item.className : 'text-foreground font-medium'} text-right max-w-[160px]`}>{item.value}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-border">
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-primary text-sm">autorenew</span>
                  <span className="text-xs text-text-secondary">Renovação automática</span>
                </div>
                <Switch
                  checked={!!sub.auto_renew}
                  disabled={isProxyFbflix ? wsAutoRenewMutation.isPending : autoRenewMutation.isPending}
                  onCheckedChange={(checked) => {
                    if (isProxyFbflix) {
                      wsAutoRenewMutation.mutate({ subscriptionId: (sub as any).id || sub.code, auto_renew: checked });
                    } else {
                      autoRenewMutation.mutate({ subscriptionCode: sub.name, auto_renew: checked });
                    }
                  }}
                />
              </div>
          </div>

          {/* Exchange - hidden for rotating proxies */}
          {!isRotating && (
          <div className="glass-card rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-base">swap_horiz</span>
                Trocar Proxy
              </h2>
              {(() => {
                const history = isProxyFbflix
                  ? getProxyFbflixExchangeHistory((sub as any).id || sub.code)
                  : getExchangeHistory(sub.name);
                if (history.length === 0) return null;
                return (
                  <button
                    onClick={() => setShowExchangeHistory(true)}
                    className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground transition-colors"
                    title="Histórico de trocas"
                  >
                    <span className="material-symbols-outlined text-sm">history</span>
                    {history.length}
                  </button>
                );
              })()}
            </div>
            {(() => {
              const raw = (sub.raw_data || {}) as Record<string, any>;
              const freeExchanges = raw.exchange_quota_free ?? raw.subscription?.exchange_quota_free ?? 0;
              const paidExchanges = raw.exchange_quota_pay ?? raw.subscription?.exchange_quota_pay ?? 0;
              const activeMutation = isProxyFbflix ? wsExchangeMutation : exchangeMutation;
              return (
                <div className="space-y-2">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-text-secondary">Trocas grátis</span>
                      <span className={`font-bold ${freeExchanges > 0 ? 'text-green-500' : 'text-text-secondary'}`}>{freeExchanges}</span>
                    </div>
                    {paidExchanges > 0 && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-text-secondary">Trocas adicionais</span>
                        <span className="font-bold text-primary">{paidExchanges}</span>
                      </div>
                    )}
                  </div>
                  {(freeExchanges > 0 || paidExchanges > 0) && (
                    <Button
                      size="sm"
                      onClick={() => {
                        const oldProxyString = sub.proxy ? `${sub.proxy.ip}:${sub.proxy.port}:${sub.proxy.username || ""}:${sub.proxy.password || ""}` : undefined;
                        if (isProxyFbflix) {
                          const subId = (sub as any).id || sub.code;
                          wsExchangeMutation.mutate({ 
                            subscriptionId: subId, 
                            oldProxyString,
                            proxyId: sub.proxy?.id
                          });
                        } else {
                          exchangeMutation.mutate({
                            subscriptionCode: sub.name,
                            proxy_id: sub.proxy?.id,
                            oldProxyString,
                          });
                        }
                      }}
                      disabled={activeMutation.isPending}
                      className="w-full bg-primary hover:bg-primary/80 text-primary-foreground font-bold text-xs h-8"
                    >
                      <span className="material-symbols-outlined text-sm mr-1">swap_horiz</span>
                      {activeMutation.isPending ? "Trocando..." : `Trocar Proxy (${freeExchanges > 0 ? 'Grátis' : 'Adicional'})`}
                    </Button>
                  )}
                  {freeExchanges === 0 && paidExchanges === 0 && (
                    <p className="text-text-secondary text-[10px]">Nenhuma cota de troca disponível.</p>
                  )}
                  {isProxyFbflix && !raw.fix_repeated_done && (
                    <div className="pt-2 border-t border-border mt-2">
                      <p className="text-[10px] text-muted-foreground mb-1.5 leading-tight">Recebeu um IP repetido? Solicite uma correção única sem custo.</p>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const subId = (sub as any).id || sub.code;
                          fixRepeatedMutation.mutate({ 
                            subscriptionId: subId,
                            proxyId: sub.proxy?.id
                          });
                        }}
                        disabled={fixRepeatedMutation.isPending}
                        className="w-full h-7 text-[10px] font-bold border-dashed border-primary/40 hover:bg-primary/5 hover:text-primary transition-all"
                      >
                        <span className="material-symbols-outlined text-sm mr-1">bug_report</span>
                        {fixRepeatedMutation.isPending ? "Corrigindo..." : "Solicitar Correção de IP"}
                      </Button>
                    </div>
                  )}
                  {freeExchanges === 0 && paidExchanges === 0 && customerPrice != null && customerPrice > 0 && (
                    <div className="mt-3 rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 p-3 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="material-symbols-outlined text-primary text-lg">local_offer</span>
                        <div>
                          <p className="text-foreground font-bold text-xs">Cotas Extras com 50% OFF</p>
                          <p className="text-text-secondary text-[10px]">Adicione até 10 trocas extras por metade do preço</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex items-center bg-muted rounded-lg border border-border">
                          <button onClick={() => setExtraQuotaQty(Math.max(1, extraQuotaQty - 1))} className="px-2 py-1 text-text-secondary hover:text-foreground transition-colors">
                            <span className="material-symbols-outlined text-sm">remove</span>
                          </button>
                          <span className="text-foreground font-bold text-sm w-6 text-center">{extraQuotaQty}</span>
                          <button onClick={() => setExtraQuotaQty(Math.min(10, extraQuotaQty + 1))} className="px-2 py-1 text-text-secondary hover:text-foreground transition-colors">
                            <span className="material-symbols-outlined text-sm">add</span>
                          </button>
                        </div>
                        <div className="flex-1 text-right">
                          <p className="text-text-secondary text-[10px] line-through">R$ {(customerPrice * extraQuotaQty).toFixed(2).replace('.', ',')}</p>
                          <p className="text-primary font-black text-sm">R$ {(customerPrice * 0.5 * extraQuotaQty).toFixed(2).replace('.', ',')}</p>
                        </div>
                      </div>
                      <Button
                        size="sm"
                        onClick={async () => {
                          setIsBuyingQuota(true);
                          try {
                            const subType = String(sub.type || (isProxyFbflix ? "proxyfbflix" : "proxybr"));
                            let subscriptionId = (sub as any)?.id as string | undefined;
                            if (!subscriptionId) {
                              const { data: subRow } = await supabase
                                .from("subscriptions")
                                .select("id")
                                .eq("name", realSubName!)
                                .eq("type", subType)
                                .maybeSingle();
                              subscriptionId = subRow?.id;
                            }
                            if (!subscriptionId) throw new Error("Assinatura não encontrada");
                            const { data: result, error: rpcError } = await supabase.rpc("buy_extra_exchange_quota", {
                              _subscription_id: subscriptionId,
                              _qty: extraQuotaQty,
                            });
                            if (rpcError) throw new Error(rpcError.message.replace(/^.*?:\s*/, ""));
                            const charged = Number((result as any)?.charged ?? 0);
                            if (charged > 0) {
                              toast.success(`Debitado R$ ${charged.toFixed(2).replace(".", ",")} do seu saldo.`);
                            }
                            queryClient.invalidateQueries({ queryKey: isProxyFbflix ? ["proxyfbflix-subscriptions"] : ["proxybr-subscriptions"] });
                            toast.success(`${extraQuotaQty} cota${extraQuotaQty > 1 ? 's' : ''} adicionada${extraQuotaQty > 1 ? 's' : ''}!`);
                            setExtraQuotaQty(1);
                          } catch (err: any) { toast.error(err.message || "Erro ao comprar cotas"); } finally { setIsBuyingQuota(false); }
                        }}
                        disabled={isBuyingQuota}
                        className="w-full bg-primary hover:bg-primary/80 text-primary-foreground font-bold text-xs h-8"
                      >
                        <span className="material-symbols-outlined text-sm mr-1">shopping_cart</span>
                        {isBuyingQuota ? "Processando..." : `Comprar ${extraQuotaQty} cota${extraQuotaQty > 1 ? 's' : ''}`}
                      </Button>
                      <p className="text-text-secondary text-[9px] text-center">Será debitado do seu saldo</p>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
          )}

          {/* Quick Actions */}
          <div className="glass-card rounded-xl p-4 space-y-1.5">
            <h2 className="text-foreground font-bold text-sm flex items-center gap-1.5">
              <span className="material-symbols-outlined text-primary text-base">bolt</span>
              Ações Rápidas
            </h2>
            {canPreviewReclaim && reclaimPreview?.eligible === true && (
              <>
                <Button variant="destructive" size="sm" className="w-full justify-start gap-2 text-xs h-8"
                  onClick={()=>setCancelProxyOpen(true)} disabled={cancelProxyBusy}>
                  <span className="material-symbols-outlined text-sm">cancel</span>Cancelar e recolher proxy
                </Button>
                <Dialog open={cancelProxyOpen} onOpenChange={open=>{if(!cancelProxyBusy)setCancelProxyOpen(open);}}>
                  <DialogContent>
                    <DialogHeader><DialogTitle>Cancelar proxy do cliente?</DialogTitle></DialogHeader>
                    <p className="text-sm text-muted-foreground">
                      O proxy sairá das assinaturas do cliente, a renovação será desativada e o histórico será preservado.
                      Ele ficará bloqueado para revenda até a revogação ou substituição no fornecedor. Nenhum reembolso ou cobrança será realizado.
                    </p>
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" disabled={cancelProxyBusy} onClick={()=>setCancelProxyOpen(false)}>Voltar</Button>
                      <Button variant="destructive" disabled={cancelProxyBusy} onClick={async()=>{
                        if(cancelProxyBusy)return;
                        setCancelProxyBusy(true);
                        try {
                          const result=await invokeAdminReclaim("admin-cancel-proxy",true);
                          if(!result?.success || result.status!=="cancelled") throw new Error("Cancelamento não confirmado");
                          setCancelProxyOpen(false);
                          await queryClient.invalidateQueries({queryKey:["proxyfbflix-subscriptions"]});
                          queryClient.invalidateQueries({queryKey:["proxyfbflix-revenue-subs"]});
                          queryClient.invalidateQueries({queryKey:["proxyfbflix-active-subs-for-available-v3"]});
                          toast.success("Assinatura cancelada. Proxy em quarentena até revogação do fornecedor.");
                          navigate("/subscriptions");
                        } catch(error:any) {toast.error(error?.message || "Não foi possível cancelar");}
                        finally{setCancelProxyBusy(false);}
                      }}>{cancelProxyBusy?"Cancelando...":"Confirmar cancelamento"}</Button>
                    </div>
                  </DialogContent>
                </Dialog>
              </>
            )}

            {sub.proxy && (
              <Button variant="outline" size="sm" className="w-full justify-start gap-2 text-xs h-8" onClick={() => {
                const proxyData = sub.proxy as any;
                if (isRotating) {
                  const bestHost = proxyData.converted_host || proxyData.ip;
                  copyToClipboard(`${bestHost}:${proxyData.port}:${proxyData.username || ""}:${proxyData.password || ""}`, "quick-conn");
                } else {
                  copyToClipboard(`${sub.proxy!.ip}:${sub.proxy!.port}:${sub.proxy!.username || ""}:${sub.proxy!.password || ""}`, "quick-conn");
                }
              }}>
                <span className="material-symbols-outlined text-sm">content_copy</span>Copiar Proxy
              </Button>
            )}
            <Button variant="outline" size="sm" className="w-full justify-start gap-2 text-xs h-8" onClick={() => navigate("/suporte")}>
              <span className="material-symbols-outlined text-sm">support_agent</span>Abrir Suporte
            </Button>
            {sub.proxy && (
              <Button
                variant="outline"
                size="sm"
                className="w-full justify-start gap-2 text-xs h-8"
                disabled={testingProxy}
                onClick={async () => {
                  const proxyData = sub.proxy as any;
                  const buildProxyString = (override?: { ip?: string; port?: string | number; username?: string; password?: string }) => `${override?.ip || proxyData.ip}:${override?.port || proxyData.port}:${override?.username || proxyData.username || ""}:${override?.password || proxyData.password || ""}`;
                  setTestingProxy(true);
                  setProxyTestResult(null);
                  try {
                    const runTest = async (proxyString: string) => {
                      const { data, error } = await supabase.functions.invoke("test-proxy", {
                        body: { proxy: proxyString, is_rotating: isRotating },
                      });
                      if (error) throw error;
                      return data;
                    };

                    let data = await runTest(buildProxyString());

                    const authFailed = !isRotating && isProxyFbflix && !data?.success && typeof data?.error === "string" && /autentica/i.test(data.error);

                    if (authFailed && (sub as any)?.id) {
                      const syncResult = await syncProxyFbflixCredentialsMutation.mutateAsync({ subscriptionId: (sub as any).id });
                      const syncedProxy = syncResult?.proxy;
                      if (syncedProxy?.ip && syncedProxy?.port) {
                        data = await runTest(buildProxyString({
                          ip: syncedProxy.ip,
                          port: syncedProxy.port,
                          username: syncedProxy.username,
                          password: syncedProxy.password,
                        }));

                        if (data?.success) {
                          toast.success("O proxy estava com credenciais antigas e foi sincronizado automaticamente.");
                        }
                      }
                    }

                    setProxyTestResult(data);
                  } catch (err: any) {
                    setProxyTestResult({ success: false, error: err.message || "Erro ao testar proxy" });
                  } finally {
                    setTestingProxy(false);
                  }
                }}
              >
                {testingProxy ? (
                  <>
                    <span className="material-symbols-outlined text-sm animate-spin">progress_activity</span>
                    Testando...
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-sm">speed</span>
                    Testar Proxy
                  </>
                )}
              </Button>
            )}

            {proxyTestResult && (
              <div className={`rounded-lg p-3 space-y-1.5 ${proxyTestResult.success ? "bg-green-500/10 border border-green-500/20" : "bg-destructive/10 border border-destructive/20"}`}>
                {/* Rotating multi-endpoint results */}
                {proxyTestResult.is_rotating && proxyTestResult.endpoints ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${proxyTestResult.success ? "text-green-500 bg-green-500/10" : "text-destructive bg-destructive/10"}`}>
                        {proxyTestResult.success ? "● Funcionando" : "● Todas falharam"}
                      </span>
                      {proxyTestResult.ip && <span className="text-muted-foreground text-[10px]">IP: {proxyTestResult.ip}</span>}
                    </div>
                    <div className="space-y-1">
                      {proxyTestResult.endpoints.map((ep: any, i: number) => (
                        <div key={i} className="flex items-center justify-between text-[10px] px-2 py-1 rounded bg-muted/50">
                          <span className="text-foreground font-medium font-mono">{ep.label}</span>
                          <span className={`font-bold ${ep.success ? "text-green-500" : "text-destructive"}`}>
                            {ep.success ? "✓ OK" : ep.error || "Falha"}
                          </span>
                        </div>
                      ))}
                    </div>
                    {proxyTestResult.recommended && (
                      <p className="text-[10px] text-accent-foreground">
                        <span className="font-bold">Recomendado:</span> {proxyTestResult.recommended}
                      </p>
                    )}
                  </div>
                ) : proxyTestResult.success ? (
                  <>
                    <div className="flex items-center gap-2">
                      {proxyTestResult.countryCode && (
                        <img
                          src={`https://flagcdn.com/w40/${proxyTestResult.countryCode.toLowerCase()}.png`}
                          alt={proxyTestResult.country}
                          className="w-6 h-4 rounded-sm object-cover"
                        />
                      )}
                      <span className="text-sm font-bold text-foreground">{proxyTestResult.country}</span>
                      <span className="ml-auto text-[10px] font-bold text-green-500 bg-green-500/10 px-2 py-0.5 rounded-full">● Ativo</span>
                    </div>
                    <div className="space-y-0.5 text-[10px]">
                      <p className="text-muted-foreground">
                        <span className="text-foreground font-medium">IP:</span> {proxyTestResult.ip}
                      </p>
                      {proxyTestResult.city && (
                        <p className="text-muted-foreground">
                          <span className="text-foreground font-medium">Local:</span> {proxyTestResult.city}{proxyTestResult.region ? `, ${proxyTestResult.region}` : ""}
                        </p>
                      )}
                      {proxyTestResult.isp && (
                        <p className="text-muted-foreground">
                          <span className="text-foreground font-medium">ISP:</span> {proxyTestResult.isp}
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold text-destructive bg-destructive/10 px-2 py-0.5 rounded-full">● Falha</span>
                      <p className="text-destructive text-xs font-medium">{proxyTestResult.error}</p>
                    </div>
                    {proxyTestResult.ip && (
                      <div className="space-y-0.5 text-[10px] pt-1 border-t border-destructive/10">
                        {proxyTestResult.countryCode && (
                          <div className="flex items-center gap-2">
                            <img
                              src={`https://flagcdn.com/w40/${proxyTestResult.countryCode.toLowerCase()}.png`}
                              alt={proxyTestResult.country}
                              className="w-5 h-3.5 rounded-sm object-cover"
                            />
                            <span className="text-foreground font-medium">{proxyTestResult.country}</span>
                          </div>
                        )}
                        <p className="text-muted-foreground">
                          <span className="text-foreground font-medium">IP:</span> {proxyTestResult.ip}
                        </p>
                        {proxyTestResult.isp && (
                          <p className="text-muted-foreground">
                            <span className="text-foreground font-medium">ISP:</span> {proxyTestResult.isp}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Exchange History Dialog */}
      <Dialog open={showExchangeHistory} onOpenChange={setShowExchangeHistory}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <span className="material-symbols-outlined text-primary">history</span>
              Histórico de Trocas — {sub.name}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 max-h-[400px] overflow-y-auto">
            {(() => {
              const history = isProxyFbflix
                ? getProxyFbflixExchangeHistory((sub as any).id || sub.code)
                : getExchangeHistory(sub.name);
              return history.length === 0 ? (
                <p className="text-muted-foreground text-xs text-center py-4">Nenhuma troca registrada.</p>
              ) : (
                history.map((record, i) => (
                  <div key={i} className="glass-card rounded-lg p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">
                        {format(parseISO(record.date), "dd/MM/yyyy 'às' HH:mm", { locale: ptBR })}
                      </span>
                      <span className="text-[10px] bg-primary/20 text-primary px-2 py-0.5 rounded-full">Troca #{history.length - i}</span>
                    </div>
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                      <div className="bg-destructive/10 rounded p-2">
                        <p className="text-[9px] text-muted-foreground mb-0.5">ANTIGO</p>
                        <p className="text-[10px] text-foreground font-mono break-all">{record.oldProxy}</p>
                      </div>
                      <span className="material-symbols-outlined text-primary text-lg">arrow_forward</span>
                      <div className="bg-green-500/10 rounded p-2">
                        <p className="text-[9px] text-muted-foreground mb-0.5">NOVO</p>
                        <p className="text-[10px] text-foreground font-mono break-all">{record.newProxy}</p>
                      </div>
                    </div>
                  </div>
                ))
              );
            })()}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
