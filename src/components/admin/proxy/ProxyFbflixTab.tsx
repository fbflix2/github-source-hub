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

// Brasília calendar days; today's date is inclusive; 7 days = today + prior 6.
 function getPeriodDate(period: Period): string | null {
   if (period === "all") return null;
   const today = new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
   const part=(k:string)=>Number(today.find(p=>p.type===k)?.value);
   const offset=period==="today"?0:period==="7d"?6:period==="30d"?29:89;
   const date=new Date(Date.UTC(part("year"),part("month")-1,part("day")-offset));
   return date.toISOString().slice(0,10);
 }
 const brasiliaDay=(value:string)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(value));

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
  const { data: wsSubs, refetch: refetchSubs, isError: subsFailed } = useQuery({
    queryKey: ["proxyfbflix-revenue-subs"],
    queryFn: async () => {
      let all: any[] = [];
      let from = 0;
      const ps = 1000;
      while (true) {
        const { data, error } = await supabase
          .from("subscriptions")
          .select("id, name, status, end_date, start_date, raw_data, created_at, product_id, user_id")
          .in("type", ["proxyfbflix", "webshare"])
          .order("id",{ascending:true})
          .range(from, from + ps - 1);
        if(error) throw new Error("Não foi possível consultar assinaturas");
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

  const reportQuery = useQuery({
    queryKey: ["proxyfbflix-paid-report", period],
    queryFn: async () => {
      const {data,error}=await (supabase as any).rpc("admin_proxyfbflix_sales_report",{p_period:period});
      if(error || !data) throw new Error("Não foi possível confirmar as vendas do período");
      return data as {revenue:number,new_units:number,sale_orders:number,renewal_units:number,renewal_orders:number,unverified_orders:number,unverified_revenue:number,br_units:number,us_units:number,daily:Array<{date:string,receita:number,vendas:number,renovacoes:number}>,products:Array<{name:string,qty:number,revenue:number}>};
    },
    enabled:canViewFinance,staleTime:30_000,refetchOnWindowFocus:true,
  });
  const report=reportQuery.data;
  const reportReady=canViewFinance && !!report && !reportQuery.isError;
  const reportPlaceholder=reportQuery.isError?"Indisponível":"Carregando…";

   // Country breakdown from products tags/names
   const countryBreakdown = useMemo(() => {
     if (!wsSubs || !wsProducts) return { br: { sold: 0, active: 0 }, us: { sold: 0, active: 0 } };
     const now = new Date();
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
       
       if (["active","expiring"].includes(s.status) && s.raw_data?.security_hold!==true && s.raw_data?.security_hold!=="true" && (!s.end_date || new Date(s.end_date) >= now)) {
         bucket.active++;
       }
     });
     result.br.sold=Number(report?.br_units||0); result.us.sold=Number(report?.us_units||0);
     return result;
   }, [wsSubs, wsProducts, report]);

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
    const now=new Date(),since=getPeriodDate(period),today=brasiliaDay(now.toISOString());
    const all=wsSubs||[];
    const created=all.filter(row=>row.created_at&&(!since||brasiliaDay(row.created_at)>=since)&&brasiliaDay(row.created_at)<=today);
    const active=all.filter(row=>["active","expiring"].includes(row.status)&&row.raw_data?.security_hold!==true&&row.raw_data?.security_hold!=="true"&&(!row.end_date||new Date(row.end_date)>=now));
    const monthlyPlanCost=Number(plan?.monthly_price||0),totalPlanProxies=Number(plan?.proxy_count||totalProxies||0);
    const costKnown=monthlyPlanCost>0&&totalPlanProxies>0;
    const unitCost=costKnown?(monthlyPlanCost/totalPlanProxies)*(usdToBrl||5.5):0;
    const totalRevenue=Number(report?.revenue||0);
    const filteredCount=Number(report?.new_units||0),renewals=Number(report?.renewal_units||0);
    // This is allocation of current plan cost per paid unit, not historical supplier invoices or net profit.
    const totalCost=unitCost*(filteredCount+renewals);
    return {totalRevenue,totalCost,totalProfit:totalRevenue-totalCost,activeCount:active.length,totalCount:all.length,filteredCount,renewals,unitCost,costKnown,legacyCreated:created.length,legacyUnlinked:created.filter(row=>!row.raw_data?.order_id).length};
  },[wsSubs,period,report,plan,totalProxies,usdToBrl]);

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
        <Button variant="outline" size="sm" onClick={() => { refetchPlan(); refetchSubs(); if(canViewFinance)reportQuery.refetch(); refetchProxies(); }} disabled={isLoading}>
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
      {canViewFinance && (
        <div className="rounded-lg border border-border/40 bg-card/60 p-3 text-xs text-muted-foreground">
          Período em horário de Brasília: hoje; 7/30/90 dias corridos, incluindo hoje. Receita é o valor atribuído aos itens de proxy com pagamento registrado ou débito de carteira conciliado; não é nova entrada de PIX. Cancelados, abandonados, cortesias e valores sem comprovação não entram.
          {reportReady && <span> {report.sale_orders} pedidos de venda, {report.renewal_orders} de renovação; {report.unverified_orders} pedidos concluídos sem comprovação ({formatCurrency(Number(report.unverified_revenue))}) excluídos. {!subsFailed&&`${financials.legacyCreated} assinaturas cadastradas no período, sendo ${financials.legacyUnlinked} sem vínculo direto com pedido; cadastro não é venda.`}</span>}
          {reportQuery.isError && <span className="text-destructive"> A consulta financeira falhou, não são exibidos zeros como se fossem reais.</span>}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
        {canViewFinance && (<Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-green-500/10">
              <TrendingUp className="size-5 text-green-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Receita confirmada</p>
              <p className="text-xl font-bold text-foreground">{reportReady?formatCurrency(financials.totalRevenue):reportPlaceholder}</p>
            </div>
          </CardContent>
        </Card>)}

        {canViewFinance && (<Card className="border-border/40 bg-card/60 backdrop-blur-sm">
          <CardContent className="p-4 flex items-center gap-3">
            <div className="flex items-center justify-center size-10 rounded-lg bg-red-500/10">
              <TrendingDown className="size-5 text-red-500" />
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Custo estimado</p>
              <p className="text-xl font-bold text-foreground">{reportReady&&financials.costKnown?formatCurrency(financials.totalCost):"—"}</p>
              {plan?.monthly_price != null && (
                <p className="text-[10px] text-muted-foreground">
                  Plano: ${plan.monthly_price.toFixed(2)}/mês (≈ {formatCurrency(plan.monthly_price * (usdToBrl||5.5))})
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
              <p className="text-xs text-muted-foreground">Margem estimada</p>
              <p className={`text-xl font-bold ${financials.totalProfit > 0 ? "text-green-500" : "text-destructive"}`}>
                {reportReady&&financials.costKnown?formatCurrency(financials.totalProfit):"—"}
              </p>
              {reportReady && financials.costKnown && financials.totalRevenue > 0 && (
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
                 {reportReady?financials.filteredCount:canViewFinance?reportPlaceholder:"—"}
                 <span className="text-[10px] text-muted-foreground font-normal ml-1">unidades</span>
               </p>
               <p className="text-[10px] text-muted-foreground">
                 {reportReady?financials.renewals+" renovações • ":""}{financials.activeCount} proxies ativos no total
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
              <p className="text-xs text-muted-foreground">Trocas históricas</p>
              <p className="text-xl font-bold text-foreground">{exchangeCount}</p>
              <p className="text-[10px] text-muted-foreground">Total histórico (sem filtro)</p>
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
                  <p className="text-xs text-muted-foreground">Disponíveis (estimativa)</p>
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
      {(countryBreakdown.br.active > 0 || countryBreakdown.us.active > 0 || countryBreakdown.br.sold > 0 || countryBreakdown.us.sold > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Card className="border-border/40 bg-card/60 backdrop-blur-sm">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 mb-3">
                <span className="text-lg">🇧🇷</span>
                <p className="text-sm font-semibold text-foreground">Proxies Brasil</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-muted-foreground">Ativos atualmente</p>
                  <p className="text-xl font-bold text-foreground">{countryBreakdown.br.active}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Novas vendas confirmadas</p>
                  <p className="text-xl font-bold text-muted-foreground">{reportReady?countryBreakdown.br.sold:"—"}</p>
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
                  <p className="text-xs text-muted-foreground">Ativos atualmente</p>
                  <p className="text-xl font-bold text-foreground">{countryBreakdown.us.active}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Novas vendas confirmadas</p>
                  <p className="text-xl font-bold text-muted-foreground">{reportReady?countryBreakdown.us.sold:"—"}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Sales Chart */}
      {canViewFinance && (() => {
        const chartData=reportReady?(report?.daily||[]):[];
        return (
          <Card className="border-border/40 bg-card/60 backdrop-blur-sm overflow-hidden">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-foreground">Receita confirmada por dia (Brasília)</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {!chartData.length ? (
                <div className="h-[200px] flex items-center justify-center text-muted-foreground text-sm">
                  {reportReady?"Sem vendas confirmadas no período":reportPlaceholder}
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
                  <TableHead className="text-right">Custo est.</TableHead>
                  <TableHead className="text-right">Margem est.</TableHead>
                  <TableHead className="text-right">Margem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(() => {
                  const items=(reportReady?report?.products||[]:[]).map(item=>({name:item.name,qty:Number(item.qty),revenue:Number(item.revenue),cost:Number(item.qty)*financials.unitCost}));
                  if (!items.length) {
                    return (
                      <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground py-8">{reportReady?"Nenhuma venda confirmada no período":reportPlaceholder}</TableCell></TableRow>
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
                        <TableCell className="text-right font-mono text-sm text-muted-foreground">{financials.costKnown?formatCurrency(item.cost):"—"}</TableCell>
                        <TableCell className="text-right">
                          <span className={`font-mono text-sm font-medium ${profit > 0 ? "text-green-500" : "text-destructive"}`}>
                            {financials.costKnown?formatCurrency(profit):"—"}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge variant={profit > 0 ? "default" : "destructive"} className="font-mono text-xs">
                            {financials.costKnown?`${margin.toFixed(0)}%`:"—"}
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
                    if (!["active","expiring"].includes(s.status)||s.raw_data?.security_hold===true||s.raw_data?.security_hold==="true") return false;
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
                    const proxyId = raw.fbflix_proxy_id || raw.proxyfbflix_proxy_id || "—";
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
                          {sub.start_date ? new Date(sub.start_date).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"}) : "—"}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {sub.end_date ? new Date(sub.end_date).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"}) : "—"}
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