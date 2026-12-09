import { useState, useMemo } from "react";
import { useAdminAuth } from "@/hooks/useAdminAuth";
import { useQuery } from "@tanstack/react-query";
import { useProxyFbflixPlan, useProxyFbflixAllProxies } from "@/hooks/useProxyFbflix";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RefreshCw, Globe, Server, Wifi, ChevronLeft, ChevronRight, Copy, CheckCircle2, TrendingUp, TrendingDown, DollarSign, ShoppingBag, Repeat, Users, AlertTriangle } from "lucide-react";
import ProxyFbflixBandwidthCard from "./ProxyFbflixBandwidthCard";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { toast } from "sonner";

const formatCurrency = (value: number) =>
  value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

 type Period = "today" | "7d" | "30d" | "90d" | "all";
 const periodLabels: Record<Period, string> = { 
   "today": "Hoje",
   "7d": "7 dias", 
   "30d": "30 dias", 
   "90d": "90 dias", 
   "all": "Todo período" 
 };

 function getPeriodDate(period: Period): string | null {
   if (period === "all") return null;
   const d = new Date();
   if (period === "today") {
     d.setHours(0, 0, 0, 0);
   } else {
     const days = period === "7d" ? 7 : period === "30d" ? 30 : 90;
     d.setDate(d.getDate() - days);
     d.setHours(0, 0, 0, 0);
   }
   return d.toISOString();
 }

export default function ProxyFbflixProxyTab() {
  const {role} = useAdminAuth();
  const canViewFinance = role === "admin";
  const [availablePage, setAvailablePage] = useState(1);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [period, setPeriod] = useState<Period>("30d");
  const availablePageSize = 25;

  const { data: planData, isLoading: planLoading, refetch: refetchPlan } = useProxyFbflixPlan();
  const { data: allProxiesData, isLoading: proxyLoading, refetch: refetchProxies } = useProxyFbflixAllProxies("direct");

  const isLoading = planLoading || proxyLoading;
  const subscription = planData?.subscription;
  const plan = planData?.plan;
  const allProxies: any[] = allProxiesData?.results || allProxiesData?.data || (Array.isArray(allProxiesData) ? allProxiesData : []);
  const totalProxies = allProxies.length || allProxiesData?.count || 0;
  const supplierOffline = Boolean(planData?.provider_unavailable || allProxiesData?.provider_unavailable);
  const supplierWarning = planData?.warning || allProxiesData?.warning || "Fornecedor de proxies temporariamente instável.";

  // Fetch all proxyfbflix subscriptions (sold to clients)
  const { data: wsSubs } = useQuery({
    queryKey: ["proxyfbflix-revenue-subs"],
    queryFn: async () => {
      let all: any[] = [];
      let from = 0;
      const ps = 1000;
      while (true) {
        const { data } = await supabase
          .from("subscriptions")
          .select("id, name, status, end_date, start_date, raw_data, created_at, product_id, user_id")
          .in("type", ["proxyfbflix", "webshare"])
          .range(from, from + ps - 1);
        if (!data?.length) break;
        all = [...all, ...data];
        if (data.length < ps) break;
        from += ps;
      }
      return all;
    },
    staleTime: 60_000,
  });

  // Fetch products linked to proxyfbflix subscriptions by product_id
  const wsProductIds = useMemo(() => {
    if (!wsSubs) return [];
    const ids = new Set<string>();
    wsSubs.forEach(s => { if (s.product_id) ids.add(s.product_id); });
    return Array.from(ids);
  }, [wsSubs]);

  const { data: wsProducts } = useQuery({
    queryKey: ["proxyfbflix-revenue-products", wsProductIds],
    queryFn: async () => {
      if (wsProductIds.length === 0) return [];
      const { data } = await supabase
        .from("products")
        .select("id, name, price, tags")
        .in("id", wsProductIds);
      return data ?? [];
    },
    enabled: wsProductIds.length > 0,
    staleTime: 60_000,
  });

  // Fetch client profiles for subscriptions
  const wsUserIds = useMemo(() => {
    if (!wsSubs) return [];
    const ids = new Set<string>();
    wsSubs.forEach(s => { if (s.user_id) ids.add(s.user_id); });
    return Array.from(ids);
  }, [wsSubs]);

  const { data: wsProfiles } = useQuery({
    queryKey: ["proxyfbflix-client-profiles", wsUserIds],
    queryFn: async () => {
      if (wsUserIds.length === 0) return [];
      const chunks: any[] = [];
      for (let i = 0; i < wsUserIds.length; i += 50) {
        const batch = wsUserIds.slice(i, i + 50);
        const { data } = await supabase
          .from("profiles")
          .select("user_id, full_name")
          .in("user_id", batch);
        if (data) chunks.push(...data);
      }
      return chunks;
    },
    enabled: wsUserIds.length > 0,
    staleTime: 60_000,
  });

  const profileMap = useMemo(() => {
    const map = new Map<string, string>();
    (wsProfiles || []).forEach(p => map.set(p.user_id, p.full_name || "Sem nome"));
    return map;
  }, [wsProfiles]);

   // Country breakdown from products tags/names
   const countryBreakdown = useMemo(() => {
     if (!wsSubs || !wsProducts) return { br: { sold: 0, active: 0 }, us: { sold: 0, active: 0 } };
     const now = new Date();
     const since = getPeriodDate(period);
     const productCountryMap = new Map<string, "BR" | "US">();
     wsProducts.forEach(p => {
       const tags = (p.tags || []).join(" ").toLowerCase();
       const name = (p.name || "").toLowerCase();
       const isUS = tags.includes("us") || tags.includes("usa") || tags.includes("americano") || name.includes("americana") || name.includes(" us ");
       productCountryMap.set(p.id, isUS ? "US" : "BR");
     });
     const result = { br: { sold: 0, active: 0 }, us: { sold: 0, active: 0 } };
     wsSubs.forEach(s => {
       const country = (s.product_id && productCountryMap.get(s.product_id)) || "BR";
       const bucket = country === "US" ? result.us : result.br;
       
       // Only count for "sold" if within period
       if (!since || s.created_at >= since) {
         bucket.sold++;
       }
       
       if (s.status === "active" && (!s.end_date || new Date(s.end_date) >= now)) {
         bucket.active++;
       }
     });
     return result;
   }, [wsSubs, wsProducts, period]);

  // Compute sold proxy IDs to filter available list
  const soldProxyIds = useMemo(() => {
    if (!wsSubs) return new Set<number>();
    const ids = new Set<number>();
    wsSubs.forEach(s => {
      const raw = s.raw_data as any;
      if (raw?.proxyfbflix_proxy_id) ids.add(Number(raw.proxyfbflix_proxy_id));
    });
    return ids;
  }, [wsSubs]);

  // Count exchanges by checking subscriptions that had exchanges performed
  const exchangeCount = useMemo(() => {
    if (!wsSubs) return 0;
    let count = 0;
    wsSubs.forEach(s => {
      const raw = s.raw_data as any;
      if (!raw) return;
      // Count explicit exchange_count if present
      if (raw.exchange_count) {
        count += Number(raw.exchange_count);
      } else if (raw.last_exchange) {
        // If last_exchange exists, at least 1 exchange was done
        // Calculate from initial quota minus remaining quota
        const initialFree = raw.initial_exchange_quota_free ?? 2; // default 2
        const currentFree = raw.exchange_quota_free ?? 0;
        const used = Math.max(0, initialFree - currentFree);
        if (used > 0) count += used;
        else if (raw.last_exchange) count += 1; // at minimum 1 if last_exchange exists
      }
    });
    return count;
  }, [wsSubs]);

  // Fetch live USD→BRL exchange rate
  const { data: usdToBrl } = useQuery({
    queryKey: ["usd-brl-rate"],
    queryFn: async () => {
      try {
        const resp = await fetch("https://economia.awesomeapi.com.br/json/last/USD-BRL");
        const data = await resp.json();
        return parseFloat(data?.USDBRL?.bid) || 5.5;
      } catch { return 5.5; }
    },
    staleTime: 600_000,
    refetchOnWindowFocus: false,
  });

   const financials = useMemo(() => {
     if (!wsSubs || !wsProducts) return { 
       totalRevenue: 0, 
       totalCost: 0, 
       totalProfit: 0, 
       activeCount: 0, 
       totalCount: 0, 
       filteredCount: 0,
       subsWithPrices: [] as any[] 
     };
 
     const now = new Date();
     const since = getPeriodDate(period);
 
     // Filter subscriptions by period (based on created_at)
     const filteredSubs = wsSubs.filter(s => {
       if (!since) return true;
       return s.created_at >= since;
     });
 
     const activeSubs = wsSubs.filter(s => {
       if (s.status !== "active") return false;
       if (!s.end_date) return true;
       return new Date(s.end_date) >= now;
     });

    // Product price map
    const productPriceMap = new Map<string, number>();
    wsProducts.forEach(p => productPriceMap.set(p.id, p.price));

    // Monthly cost per proxy from proxyfbflix plan
    const monthlyPlanCost = plan?.monthly_price || 0;
    const totalPlanProxies = plan?.proxy_count || totalProxies || 1;
    const rate = usdToBrl || 5.5;
    const costPerProxyBRL = totalPlanProxies > 0 ? (monthlyPlanCost / totalPlanProxies) * rate : 0;

    let totalRevenue = 0;
    let totalCost = 0;

    const subsWithPrices = filteredSubs.map(sub => {
      const salePrice = sub.product_id && productPriceMap.has(sub.product_id)
        ? productPriceMap.get(sub.product_id)!
        : 0;
      
      // Count all active subs globally for "activeCount" but use filtered for revenue/cost
      totalRevenue += salePrice;
      totalCost += costPerProxyBRL;
      
      return { ...sub, price: salePrice, unitCost: costPerProxyBRL };
    });

    return {
      totalRevenue,
      totalCost,
      totalProfit: totalRevenue - totalCost,
      activeCount: activeSubs.length,
      totalCount: wsSubs.length,
      filteredCount: filteredSubs.length,
      subsWithPrices,
    };
  }, [wsSubs, wsProducts, plan, totalProxies, usdToBrl, period]);

  const copyProxy = (proxy: any) => {
    const str = `${proxy.proxy_address}:${proxy.port}:${proxy.username}:${proxy.password}`;
    navigator.clipboard.writeText(str);
    setCopiedId(proxy.id);
    toast.success("Proxy copiado!");
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="space-y-6">
      {/* Actions */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-bold">Gestão ProxyFbflix</h2>
        </div>
        <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
          <SelectTrigger className="w-[140px] h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(periodLabels).map(([k, v]) => (
              <SelectItem key={k} value={k}>{v}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={() => { refetchPlan(); refetchProxies(); }} disabled={isLoading}>
          <RefreshCw className={`size-4 mr-2 ${isLoading ? "animate-spin" : ""}`} />Atualizar
        </Button>
      </div>

      {supplierOffline && (
        <Card className="border-amber-500/30 bg-amber-500/10">
          <CardContent className="p-3 flex items-start gap-2">
            <AlertTriangle className="size-4 text-amber-500 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">Proxy FBFlix em instabilidade no fornecedor</p>
              <p className="text-xs text-muted-foreground">{supplierWarning} A página pública /status acompanha a normalização em tempo real.</p>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-blue-500/10">
              <Server className="size-5 text-blue-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Total Proxies</p>
              {planLoading ? <Skeleton className="h-6 w-10" /> : (
                <p className="text-xl font-bold text-foreground">{plan?.proxy_count || totalProxies}</p>
              )}
            </div>
          </CardContent>
        </Card>
        <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-green-500/10">
              <Wifi className="size-5 text-green-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Tipo</p>
              {planLoading ? <Skeleton className="h-6 w-16" /> : (
                <p className="text-xl font-bold text-foreground capitalize">{plan?.proxy_type || "—"}</p>
              )}
            </div>
          </CardContent>
        </Card>
        <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-purple-500/10">
              <Globe className="size-5 text-purple-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Plano</p>
              {planLoading ? <Skeleton className="h-6 w-20" /> : (
                <div>
                  <p className="text-sm font-bold text-foreground capitalize">{plan?.proxy_subtype || "—"}</p>
                  <p className="text-xs text-muted-foreground">
                    {subscription?.term === "yearly" ? "Anual" : "Mensal"}{canViewFinance ? ` • ${plan?.monthly_price?.toFixed(2) || "0"}/mês` : ""}
                  </p>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Subscription Info */}
      {subscription && (
        <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex flex-wrap gap-4 text-sm">
            <div>
              <span className="text-muted-foreground">Renovação: </span>
              <Badge variant={subscription.renewals_enabled ? "default" : "secondary"}>
                {subscription.renewals_enabled ? "Ativa" : "Desativada"}
              </Badge>
            </div>
            <div>
              <span className="text-muted-foreground">Início: </span>
              <span className="text-foreground">{new Date(subscription.start_date).toLocaleDateString("pt-BR")}</span>
            </div>
            <div>
              <span className="text-muted-foreground">Vencimento: </span>
              <span className="text-foreground">{new Date(subscription.end_date).toLocaleDateString("pt-BR")}</span>
            </div>
            {subscription.paused && (
              <Badge variant="destructive">Pausada</Badge>
            )}
            <div>
              <span className="text-muted-foreground">Bandwidth: </span>
              <span className="text-foreground">{plan?.bandwidth_limit ? `${plan.bandwidth_limit} GB` : "Ilimitado"}</span>
            </div>
          </CardContent>
        </Card>
      )}


      {/* Financial Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
        {canViewFinance && (<Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-green-500/10">
              <TrendingUp className="size-5 text-green-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Receita Proxy</p>
              <p className="text-xl font-bold text-foreground">{formatCurrency(financials.totalRevenue)}</p>
            </div>
          </CardContent>
        </Card>)}

        {canViewFinance && (<Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-red-500/10">
              <TrendingDown className="size-5 text-red-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Custo Real</p>
              <p className="text-xl font-bold text-foreground">{formatCurrency(financials.totalCost)}</p>
              {plan?.monthly_price != null && (
                <p className="text-[10px] text-muted-foreground">
                  Plano: ${plan.monthly_price.toFixed(2)}/mês (≈ {formatCurrency(plan.monthly_price * 5.5)})
                </p>
              )}
            </div>
          </CardContent>
        </Card>)}

        {canViewFinance && (<Card className={`border-border/40 bg-card/60 backdrop-blur-sm ${financials.totalProfit > 0 ? "border-green-500/30" : "border-destructive/30"}`}>
          <CardContent className="p-4 flex items-center gap-3">
            <div className={`flex items-center justify-center size-10 rounded-lg ${financials.totalProfit > 0 ? "bg-green-500/10" : "bg-destructive/10"}`}>
              <DollarSign className={`size-5 ${financials.totalProfit > 0 ? "text-green-500" : "text-destructive"}`} />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Lucro Líquido</p>
              <p className={`text-xl font-bold ${financials.totalProfit > 0 ? "text-green-500" : "text-destructive"}`}>
                {formatCurrency(financials.totalProfit)}
              </p>
              {financials.totalRevenue > 0 && (
                <p className="text-[10px] text-muted-foreground">
                  Margem: {((financials.totalProfit / financials.totalRevenue) * 100).toFixed(1)}%
                </p>
              )}
            </div>
          </CardContent>
        </Card>)}

         <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
           <CardContent className="p-4 flex items-center gap-3">
             <div className="flex items-center justify-center size-10 rounded-lg bg-blue-500/10">
               <ShoppingBag className="size-5 text-blue-500" />
             </div>
             <div>
               <p className="text-xs text-muted-foreground">Novas Vendas</p>
               <p className="text-xl font-bold text-foreground">
                 {financials.filteredCount}
                 <span className="text-[10px] text-muted-foreground font-normal ml-1">vendas</span>
               </p>
               <p className="text-[10px] text-muted-foreground">
                 {financials.activeCount} proxies ativos no total
               </p>
             </div>
           </CardContent>
         </Card>

        <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-orange-500/10">
              <Repeat className="size-5 text-orange-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Trocas Realizadas</p>
              <p className="text-xl font-bold text-foreground">{exchangeCount}</p>
              <p className="text-[10px] text-muted-foreground">Total de substituições</p>
            </div>
          </CardContent>
        </Card>

        {(() => {
          const totalPlan = plan?.proxy_count || totalProxies || 0;
          const consumed = financials.activeCount + exchangeCount;
          const available = Math.max(0, totalPlan - consumed);
          const pct = totalPlan > 0 ? ((available / totalPlan) * 100).toFixed(0) : "0";
          const isLow = totalPlan > 0 && available <= Math.ceil(totalPlan * 0.1);
          return (
            <Card className={`border-border/40 bg-card/60 backdrop-blur-sm ${isLow ? "border-amber-500/40" : ""}`}>
              <CardContent className="p-4 flex items-center gap-3">
                <div className={`flex items-center justify-center size-10 rounded-lg ${isLow ? "bg-amber-500/10" : "bg-cyan-500/10"}`}>
                  <Server className={`size-5 ${isLow ? "text-amber-500" : "text-cyan-500"}`} />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Disponíveis</p>
                  <p className={`text-xl font-bold ${isLow ? "text-amber-500" : "text-foreground"}`}>
                    {available}
                    <span className="text-sm text-muted-foreground font-normal ml-1">/ {totalPlan}</span>
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {pct}% livres • {consumed} consumidos
                  </p>
                </div>
              </CardContent>
            </Card>
          );
        })()}
      </div>

      {/* Country Breakdown */}
      {(countryBreakdown.br.sold > 0 || countryBreakdown.us.sold > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg">🇧🇷</span>
                <p className="text-sm font-semibold text-foreground">Proxies Brasil</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-muted-foreground">Vendidos (ativos)</p>
                  <p className="text-xl font-bold text-foreground">{countryBreakdown.br.active}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Total vendas</p>
                  <p className="text-xl font-bold text-muted-foreground">{countryBreakdown.br.sold}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg">🇺🇸</span>
                <p className="text-sm font-semibold text-foreground">Proxies Americanos</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-muted-foreground">Vendidos (ativos)</p>
                  <p className="text-xl font-bold text-foreground">{countryBreakdown.us.active}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Total vendas</p>
                  <p className="text-xl font-bold text-muted-foreground">{countryBreakdown.us.sold}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Sales Chart */}
      {canViewFinance && (() => {
        const since = getPeriodDate(period);
        const dailyMap = new Map<string, { receita: number; vendas: number }>();
        for (const sub of financials.subsWithPrices) {
          const createdAt = sub.created_at;
          if (!createdAt) continue;
          if (since && createdAt < since) continue;
          const day = createdAt.substring(0, 10);
          const existing = dailyMap.get(day) || { receita: 0, vendas: 0 };
          existing.receita += sub.price;
          existing.vendas += 1;
          dailyMap.set(day, existing);
        }
        const chartData = Array.from(dailyMap.entries())
          .map(([date, val]) => ({ date, receita: val.receita, vendas: val.vendas }))
          .sort((a, b) => a.date.localeCompare(b.date));

        return (
          <Card className="border-border/40 bg-card/60 backdrop-blur-sm overflow-hidden">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-foreground">Evolução de Vendas proxy Fbflix</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {!chartData.length ? (
                <div className="h-[200px] flex items-center justify-center text-muted-foreground text-sm">
                  Sem dados de vendas no período
                </div>
              ) : (
                <ResponsiveContainer width="100%" height={200}>
                  <AreaChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="wsRevenueGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#22c55e" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#22c55e" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.3} />
                    <XAxis
                      dataKey="date"
                      tickFormatter={(v) => { const [, m, d] = v.split("-"); return `${d}/${m}`; }}
                      stroke="hsl(var(--muted-foreground))"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      stroke="hsl(var(--muted-foreground))"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `R$${v}`}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "hsl(var(--card))",
                        border: "1px solid hsl(var(--border))",
                        borderRadius: "8px",
                        fontSize: "12px",
                        color: "hsl(var(--foreground))",
                      }}
                      formatter={(value: number, name: string) => [
                        name === "receita" ? formatCurrency(value) : value,
                        name === "receita" ? "Receita" : "Vendas",
                      ]}
                      labelFormatter={(label) => { const [y, m, d] = label.split("-"); return `${d}/${m}/${y}`; }}
                    />
                    <Area
                      type="monotone"
                      dataKey="receita"
                      stroke="#22c55e"
                      strokeWidth={2}
                      fill="url(#wsRevenueGradient)"
                      dot={{ r: 3, fill: "#22c55e", strokeWidth: 0 }}
                      activeDot={{ r: 5, fill: "#22c55e", strokeWidth: 2, stroke: "hsl(var(--background))" }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>
        );
      })()}

      {/* Per-Product Breakdown */}
      {canViewFinance && (<Card className="border-border/40 bg-card/60 backdrop-blur-sm overflow-hidden">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold text-foreground">Vendas por Produto ProxyFbflix</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/30">
                  <TableHead>Produto</TableHead>
                  <TableHead className="text-right">Qtd.</TableHead>
                  <TableHead className="text-right">Receita</TableHead>
                  <TableHead className="text-right">Custo</TableHead>
                  <TableHead className="text-right">Lucro</TableHead>
                  <TableHead className="text-right">Margem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(() => {
                  const productMap = new Map<string, { id: string; name: string; price: number }>();
                  (wsProducts || []).forEach(p => productMap.set(p.id, p));

                  const breakdown = new Map<string, { name: string; qty: number; revenue: number; cost: number }>();
                  for (const sub of financials.subsWithPrices) {
                    const product = sub.product_id ? productMap.get(sub.product_id) : null;
                    const productName = product?.name || "Proxy ProxyFbflix";
                    const existing = breakdown.get(productName) || { name: productName, qty: 0, revenue: 0, cost: 0 };
                    existing.qty += 1;
                    existing.revenue += sub.price;
                    existing.cost += sub.unitCost;
                    breakdown.set(productName, existing);
                  }
                  const items = Array.from(breakdown.values()).sort((a, b) => b.revenue - a.revenue);

                  if (!items.length) {
                    return (
                      <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">Nenhuma venda ProxyFbflix ativa</TableCell></TableRow>
                    );
                  }

                  return items.map((item, i) => {
                    const profit = item.revenue - item.cost;
                    const margin = item.revenue > 0 ? (profit / item.revenue) * 100 : 0;
                    return (
                      <TableRow key={i} className="border-border/20">
                        <TableCell className="font-medium text-foreground text-sm">{item.name}</TableCell>
                        <TableCell className="text-right font-mono text-sm">{item.qty}</TableCell>
                        <TableCell className="text-right font-mono text-sm text-foreground">{formatCurrency(item.revenue)}</TableCell>
                        <TableCell className="text-right font-mono text-sm text-muted-foreground">{formatCurrency(item.cost)}</TableCell>
                        <TableCell className="text-right">
                          <span className={`font-mono text-sm font-medium ${profit > 0 ? "text-green-500" : "text-destructive"}`}>
                            {formatCurrency(profit)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge variant={profit > 0 ? "default" : "destructive"} className="font-mono text-xs">
                            {margin.toFixed(0)}%
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  });
                })()}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>)}

      {/* Bandwidth Usage */}
      <ProxyFbflixBandwidthCard bandwidthLimitGB={plan?.bandwidth_limit || null} />

      {/* Proxies Alocados (Vendidos) */}
      <Card className="border-border/40 bg-card/60 backdrop-blur-sm overflow-hidden">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Users className="size-4 text-muted-foreground" />
            <CardTitle className="text-sm font-semibold text-foreground">
              Proxies Alocados ({financials.activeCount})
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-border/30">
                  <TableHead>Cliente</TableHead>
                  <TableHead>Proxy IP:Porta</TableHead>
                  <TableHead>ID Proxy</TableHead>
                  <TableHead>Produto</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Início</TableHead>
                  <TableHead>Vencimento</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(() => {
                  const productMap = new Map<string, string>();
                  (wsProducts || []).forEach(p => productMap.set(p.id, p.name));

                  const activeSubs = (wsSubs || []).filter(s => {
                    if (s.status !== "active") return false;
                    if (!s.end_date) return true;
                    return new Date(s.end_date) >= new Date();
                  });

                  if (!activeSubs.length) {
                    return (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                          Nenhum proxy alocado
                        </TableCell>
                      </TableRow>
                    );
                  }

                  return activeSubs.map((sub) => {
                    const raw = (sub.raw_data || {}) as Record<string, any>;
                    const clientName = profileMap.get(sub.user_id) || "—";
                    const proxyIp = raw.proxy_address || "—";
                    const proxyPort = raw.port || "—";
                    const proxyId = raw.proxyfbflix_proxy_id || "—";
                    const productName = sub.product_id ? (productMap.get(sub.product_id) || "Proxy ProxyFbflix") : "Proxy ProxyFbflix";

                    return (
                      <TableRow key={sub.id} className="border-border/20">
                        <TableCell className="font-medium text-foreground text-sm">{clientName}</TableCell>
                        <TableCell className="font-mono text-sm text-foreground">
                          {proxyIp}:{proxyPort}
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          #{proxyId}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{productName}</TableCell>
                        <TableCell>
                          <Badge className="text-xs bg-green-600 hover:bg-green-700 text-white border-0">Ativo</Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {sub.start_date ? new Date(sub.start_date).toLocaleDateString("pt-BR") : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {sub.end_date ? new Date(sub.end_date).toLocaleDateString("pt-BR") : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  });
                })()}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>


    </div>
  );
}