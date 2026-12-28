import { useState, useMemo } from "react";
import {
   MessageCircle, Plus, Send, Eye, Trash2, ToggleLeft, ToggleRight, Search, Phone, Clock, Tag,
   CheckCircle, XCircle, RefreshCw, Users, Zap, Bell, AlertTriangle, Image, MousePointerClick,
   BarChart3, ArrowUpRight, MessageSquareReply, CheckCheck, Mail, TrendingUp, RotateCw, DollarSign,
    Calendar, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Filter, FolderPlus, Folder, Save, Pencil, ArrowLeft
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { WhatsAppFlows } from "@/components/admin/WhatsAppFlows";
import { LiaTriageSettings } from "@/components/admin/LiaTriageSettings";
import { WhatsAppNewContactNotice } from "@/components/admin/WhatsAppNewContactNotice";

const EVENT_KEYS = [
   { value: "proxy_expiring", label: "Vencimento de Proxy" },
   { value: "proxy_renewed", label: "Renovação de Proxy" },
   { value: "proxy_cancelled", label: "Cancelamento de Proxy" },
   { value: "password_reset", label: "Reset de Senha" },
  { value: "safe_bm_offer", label: "Oferta Safe BM (BM antiga)" },
  { value: "safe_bm_offer_followup", label: "Oferta Safe BM - Follow-up 24h" },
  { value: "promo", label: "Oferta / Promoção" },
  { value: "general", label: "Aviso Geral" },
  { value: "custom", label: "Personalizado" },
];

const STATUS_COLORS: Record<string, string> = {
  queued: "bg-yellow-500/20 text-yellow-400 border-yellow-500/30",
  sent: "bg-blue-500/20 text-blue-400 border-blue-500/30",
  delivered: "bg-green-500/20 text-green-400 border-green-500/30",
  read: "bg-emerald-500/20 text-emerald-400 border-emerald-500/30",
  replied: "bg-purple-500/20 text-purple-400 border-purple-500/30",
  failed: "bg-red-500/20 text-red-400 border-red-500/30",
};

const STATUS_LABELS: Record<string, string> = {
  queued: "Na fila",
  sent: "Enviado",
  delivered: "Entregue",
  read: "Lido",
  replied: "Respondido",
  failed: "Falhou",
};

function useTemplates() {
  return useQuery({
    queryKey: ["whatsapp-templates"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

function useLogs(search: string, eventFilter: string) {
  return useQuery({
    queryKey: ["whatsapp-logs", search, eventFilter],
    queryFn: async () => {
      // Paginate to bypass Supabase's default 1000-row cap and return
      // the full log set so stats/funnel/campaigns reflect real totals.
      const PAGE = 1000;
      const MAX_ROWS = 50_000; // hard safety cap
      const all: any[] = [];
      for (let from = 0; from < MAX_ROWS; from += PAGE) {
        let q = supabase
          .from("whatsapp_logs")
          .select("*")
          .order("created_at", { ascending: false })
          .range(from, from + PAGE - 1);
        if (eventFilter && eventFilter !== "all") q = q.eq("event_key", eventFilter);
        if (search) q = q.or(`phone.ilike.%${search}%,message_sent.ilike.%${search}%`);
        const { data, error } = await q;
        if (error) throw error;
        if (!data || data.length === 0) break;
        all.push(...data);
        if (data.length < PAGE) break;
      }
      return all;
    },
    refetchInterval: 15_000,
  });
}

async function callWapi(action: string, payload: Record<string, any>) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.access_token) throw new Error("Sessão administrativa expirada");
  const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
  const res = await fetch(`https://${projectId}.supabase.co/functions/v1/wapi-send`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ action, ...payload }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Erro ao chamar W-API");
  return data;
}

// ============= STATS CARD COMPONENT =============
function StatCard({ label, value, icon: Icon, color, subtitle }: { label: string; value: string | number; icon: any; color: string; subtitle?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between mb-2">
          <div className={`flex items-center justify-center size-8 rounded-lg ${color}`}>
            <Icon className="size-4 text-white" />
          </div>
        </div>
        <p className="text-2xl font-bold text-foreground">{value}</p>
        <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</p>
        {subtitle && <p className="text-[10px] text-muted-foreground mt-0.5">{subtitle}</p>}
      </CardContent>
    </Card>
  );
}

// ============= RATE BAR COMPONENT =============
function RateBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium text-foreground">{value} ({pct}%)</span>
      </div>
      <Progress value={pct} className={`h-2 ${color}`} />
    </div>
  );
}

// ============= RENEWALS TAB COMPONENT =============
function extractPriceFromMessage(msg: string | null): number {
  if (!msg) return 0;
  const totalMatch = msg.match(/Valor total:\s*R\$\s*([\d.,]+)/i);
  if (totalMatch) return parseFloat(totalMatch[1].replace(".", "").replace(",", "."));
  const singleMatch = msg.match(/R\$\s*([\d.,]+)/);
  if (singleMatch) return parseFloat(singleMatch[1].replace(".", "").replace(",", "."));
  return 25;
}

function RenewalsTab() {
  const [filterMonth, setFilterMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [expandedDay, setExpandedDay] = useState<string | null>(null);

  const { data: renewalData, isLoading } = useQuery({
    queryKey: ["proxy-renewal-tracking-real", filterMonth],
    queryFn: async () => {
      const startDate = `${filterMonth}-01T00:00:00Z`;
      const endMonth = new Date(startDate);
      endMonth.setMonth(endMonth.getMonth() + 1);
      const endDate = endMonth.toISOString();

      // 1) Real proxy subscriptions expiring in the month (= expected renewals)
      const expiringSubs: any[] = [];
      {
        let from = 0;
        const step = 1000;
        while (true) {
          const { data, error } = await supabase
            .from("subscriptions")
            .select("id, name, type, status, end_date, auto_renew, user_id, product_id, raw_data")
            .in("type", ["proxyfbflix", "proxybr", "webshare"])
            .gte("end_date", startDate)
            .lt("end_date", endDate)
            .order("end_date", { ascending: true })
            .range(from, from + step - 1);
          if (error) throw error;
          if (!data?.length) break;
          expiringSubs.push(...data);
          if (data.length < step) break;
          from += step;
        }
      }

      // 2) Real renewal wallet transactions in the month
      const renewalTxs: any[] = [];
      {
        let from = 0;
        const step = 1000;
        while (true) {
          const { data, error } = await supabase
            .from("wallet_transactions")
            .select("id, user_id, title, amount, reference_id, created_at")
            .ilike("title", "Renovação Proxy%")
            .lt("amount", 0)
            .gte("created_at", startDate)
            .lt("created_at", endDate)
            .order("created_at", { ascending: false })
            .range(from, from + step - 1);
          if (error) throw error;
          if (!data?.length) break;
          renewalTxs.push(...data);
          if (data.length < step) break;
          from += step;
        }
      }

      // 3) Build user lookup (name + phone)
      const userIds = new Set<string>();
      for (const s of expiringSubs) if (s.user_id) userIds.add(s.user_id);
      for (const t of renewalTxs) if (t.user_id) userIds.add(t.user_id);
      const profileMap: Record<string, any> = {};
      const uidArr = Array.from(userIds);
      for (let i = 0; i < uidArr.length; i += 75) {
        const chunk = uidArr.slice(i, i + 75);
        const { data: profs } = await supabase
          .from("profiles")
          .select("id, full_name, phone")
          .in("id", chunk);
        if (profs) for (const p of profs) profileMap[p.id] = p;
      }

      // 4) Price map
      const productIds = new Set<string>();
      for (const s of expiringSubs) if (s.product_id) productIds.add(s.product_id);
      const priceMap: Record<string, number> = {};
      const pids = Array.from(productIds);
      for (let i = 0; i < pids.length; i += 50) {
        const chunk = pids.slice(i, i + 50);
        const { data: prods } = await supabase.from("products").select("id, price").in("id", chunk);
        if (prods) for (const p of prods) priceMap[p.id] = p.price;
      }

      const subPrice = (s: any): number => {
        const rp = s?.raw_data?.renewal_price;
        if (rp && !isNaN(Number(rp))) return Number(rp);
        if (s?.product_id && priceMap[s.product_id]) return Number(priceMap[s.product_id]);
        return 25;
      };

      // 5) Index renewed subscription ids by day
      const renewedByDay: Record<string, Set<string>> = {};
      const renewedAmountByDay: Record<string, number> = {};
      const renewedTxByUserDay: Record<string, any[]> = {};
      for (const t of renewalTxs) {
        const day = t.created_at.slice(0, 10);
        if (!renewedByDay[day]) renewedByDay[day] = new Set();
        if (t.reference_id) renewedByDay[day].add(t.reference_id);
        renewedAmountByDay[day] = (renewedAmountByDay[day] || 0) + Math.abs(Number(t.amount));
        const k = `${day}_${t.user_id}`;
        (renewedTxByUserDay[k] ||= []).push(t);
      }

      // 6) Group expiring subs by day+user
      const dayMap: Record<string, Record<string, any>> = {};
      for (const s of expiringSubs) {
        if (!s.user_id) continue;
        const day = (s.end_date as string).slice(0, 10);
        const key = s.user_id;
        dayMap[day] ||= {};
        const bucket = (dayMap[day][key] ||= {
          userId: s.user_id,
          clientName: profileMap[s.user_id]?.full_name || "—",
          phone: profileMap[s.user_id]?.phone || "",
          subs: [] as any[],
          renewedIds: new Set<string>(),
          expectedRevenue: 0,
          renewedRevenue: 0,
        });
        bucket.subs.push(s);
        bucket.expectedRevenue += subPrice(s);
        if (renewedByDay[day]?.has(s.id)) {
          bucket.renewedIds.add(s.id);
          bucket.renewedRevenue += subPrice(s);
        }
      }

      // 7) Add "extra" buckets on renewal days for renewals that don't match an expiring sub in the month
      for (const day of Object.keys(renewedByDay)) {
        dayMap[day] ||= {};
        for (const [k, txs] of Object.entries(renewedTxByUserDay)) {
          if (!k.startsWith(`${day}_`)) continue;
          const uid = k.slice(day.length + 1);
          const bucket = dayMap[day][uid];
          const matchedIds = new Set<string>();
          if (bucket) {
            for (const id of bucket.renewedIds as Set<string>) matchedIds.add(id);
          }
          const extras = (txs as any[]).filter((t) => !t.reference_id || !matchedIds.has(t.reference_id));
          if (!extras.length) continue;
          const extraRevenue = extras.reduce((sum, t) => sum + Math.abs(Number(t.amount)), 0);
          if (bucket) {
            bucket.renewedRevenue += extraRevenue;
            bucket.extraRenewedCount = (bucket.extraRenewedCount || 0) + extras.length;
          } else {
            dayMap[day][uid] = {
              userId: uid,
              clientName: profileMap[uid]?.full_name || "—",
              phone: profileMap[uid]?.phone || "",
              subs: [] as any[],
              renewedIds: new Set<string>(),
              expectedRevenue: 0,
              renewedRevenue: extraRevenue,
              extraRenewedCount: extras.length,
            };
          }
        }
      }

      const dailyGroups = Object.entries(dayMap)
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([date, bucketMap]) => {
          const entries = Object.values(bucketMap).map((b: any) => {
            const totalSubs = b.subs.length;
            const renewedCount = (b.renewedIds?.size || 0) + (b.extraRenewedCount || 0);
            const status =
              totalSubs === 0
                ? "renewed"
                : renewedCount >= totalSubs
                ? "renewed"
                : renewedCount > 0
                ? "partial"
                : "pending";
            return {
              userId: b.userId,
              clientName: b.clientName,
              phone: b.phone,
              subs: b.subs,
              totalSubs: totalSubs || renewedCount,
              renewedCount,
              expectedRevenue: b.expectedRevenue,
              renewedRevenue: b.renewedRevenue,
              status,
            };
          });
          entries.sort((a, b) => {
            const ord: Record<string, number> = { pending: 0, partial: 1, renewed: 2 };
            return (ord[a.status] ?? 3) - (ord[b.status] ?? 3);
          });
          const expected = entries.reduce((s, e) => s + e.expectedRevenue, 0);
          const renewed = entries.reduce((s, e) => s + e.renewedRevenue, 0);
          const totalClients = entries.length;
          const renewedClients = entries.filter((e) => e.status === "renewed").length;
          const pendingClients = entries.filter((e) => e.status === "pending").length;
          const partialClients = entries.filter((e) => e.status === "partial").length;
          const totalSubs = entries.reduce((s, e) => s + e.totalSubs, 0);
          const renewedSubs = entries.reduce((s, e) => s + e.renewedCount, 0);
          return {
            date,
            entries,
            expected,
            renewed,
            totalClients,
            renewedClients,
            pendingClients,
            partialClients,
            totalSubs,
            renewedSubs,
            conversionRate: totalClients > 0 ? Math.round((renewedClients / totalClients) * 100) : 0,
          };
        });

      const totals = {
        expected: dailyGroups.reduce((s, d) => s + d.expected, 0),
        renewed: dailyGroups.reduce((s, d) => s + d.renewed, 0),
        pending: dailyGroups.reduce((s, d) => s + (d.expected - d.renewed), 0),
        clients: dailyGroups.reduce((s, d) => s + d.totalClients, 0),
        subs: dailyGroups.reduce((s, d) => s + d.totalSubs, 0),
        renewedSubs: dailyGroups.reduce((s, d) => s + d.renewedSubs, 0),
      };

      return { dailyGroups, totals };
    },
    refetchInterval: 30_000,
  });

  const { dailyGroups = [], totals = { expected: 0, renewed: 0, pending: 0, clients: 0, subs: 0, renewedSubs: 0 } } = renewalData || {};
  const conversionRate = totals.subs > 0 ? Math.round((totals.renewedSubs / totals.subs) * 100) : 0;
  const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  const statusConfig: Record<string, { label: string; color: string; icon: any }> = {
    renewed: { label: "Renovado", color: "bg-green-500/20 text-green-400 border-green-500/30", icon: CheckCircle },
    partial: { label: "Parcial", color: "bg-amber-500/20 text-amber-400 border-amber-500/30", icon: AlertTriangle },
    pending: { label: "Pendente", color: "bg-red-500/20 text-red-400 border-red-500/30", icon: Clock },
    unknown: { label: "Sem dados", color: "bg-muted text-muted-foreground border-border", icon: XCircle },
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center size-8 rounded-lg bg-green-600">
            <RotateCw className="size-4 text-white" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-foreground">Painel de Renovações</h3>
            <p className="text-[10px] text-muted-foreground">Receita esperada vs recuperada por dia</p>
          </div>
        </div>
        <Input type="month" value={filterMonth} onChange={(e) => setFilterMonth(e.target.value)} className="w-44" />
      </div>

      {/* Revenue Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card className="border-green-500/20">
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <DollarSign className="size-3.5 text-green-400" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Renovado</span>
            </div>
            <p className="text-lg font-bold text-green-400">{fmt(totals.renewed)}</p>
          </CardContent>
        </Card>
        <Card className="border-amber-500/20">
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="size-3.5 text-amber-400" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Pendente</span>
            </div>
            <p className="text-lg font-bold text-amber-400">{fmt(totals.pending)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <TrendingUp className="size-3.5 text-blue-400" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Esperado</span>
            </div>
            <p className="text-lg font-bold text-foreground">{fmt(totals.expected)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <Users className="size-3.5 text-muted-foreground" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Clientes</span>
            </div>
            <p className="text-lg font-bold text-foreground">{totals.clients}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <RotateCw className="size-3.5 text-muted-foreground" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Proxies</span>
            </div>
            <p className="text-lg font-bold text-foreground">{totals.renewedSubs}/{totals.subs}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3">
            <div className="flex items-center gap-2 mb-1">
              <BarChart3 className="size-3.5 text-muted-foreground" />
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Conversão</span>
            </div>
            <p className="text-lg font-bold text-foreground">{conversionRate}%</p>
            <Progress value={conversionRate} className="h-1.5 mt-1 [&>div]:bg-green-500" />
          </CardContent>
        </Card>
      </div>

      {/* Revenue Progress Bar */}
      {totals.expected > 0 && (
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-foreground">Receita Recuperada</span>
              <span className="text-xs text-muted-foreground">
                {fmt(totals.renewed)} de {fmt(totals.expected)} ({Math.round((totals.renewed / totals.expected) * 100)}%)
              </span>
            </div>
            <div className="w-full h-3 rounded-full bg-muted/50 overflow-hidden">
              <div className="h-full rounded-full bg-gradient-to-r from-green-600 to-green-400 transition-all duration-500" style={{ width: `${Math.min(100, (totals.renewed / totals.expected) * 100)}%` }} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Daily Breakdown */}
      {isLoading ? (
        <div className="text-center text-muted-foreground py-8">Carregando dados de renovação...</div>
      ) : !dailyGroups.length ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Calendar className="size-10 mx-auto text-muted-foreground mb-3" />
            <p className="text-muted-foreground">Nenhum aviso de vencimento neste mês</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {dailyGroups.map((day) => {
            const isExpanded = expandedDay === day.date;
            const dayDate = new Date(day.date + "T12:00:00Z");
            const isToday = day.date === new Date().toISOString().slice(0, 10);

            return (
              <Card key={day.date} className={isToday ? "border-green-500/30 shadow-green-500/5 shadow-lg" : ""}>
                <CardContent className="p-0">
                  <button onClick={() => setExpandedDay(isExpanded ? null : day.date)} className="w-full p-4 flex items-center justify-between hover:bg-muted/20 transition-colors rounded-lg">
                    <div className="flex items-center gap-4">
                      <div className="text-center min-w-[50px]">
                        <p className="text-xl font-bold text-foreground">{dayDate.getDate()}</p>
                        <p className="text-[9px] uppercase text-muted-foreground">{dayDate.toLocaleDateString("pt-BR", { weekday: "short" })}</p>
                      </div>
                      <div className="text-left">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-foreground">{day.totalClients} cliente(s) • {day.totalSubs} proxy(s)</span>
                          {isToday && <Badge className="text-[9px] bg-green-500/20 text-green-400 border-green-500/30">Hoje</Badge>}
                        </div>
                        <div className="flex items-center gap-3 mt-0.5">
                          <span className="text-[11px] text-green-400">✅ {day.renewedClients}</span>
                          {day.partialClients > 0 && <span className="text-[11px] text-amber-400">⚠️ {day.partialClients}</span>}
                          <span className="text-[11px] text-red-400">⏳ {day.pendingClients}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="text-sm font-bold text-green-400">{fmt(day.renewed)}</p>
                        <p className="text-[10px] text-muted-foreground">de {fmt(day.expected)}</p>
                      </div>
                      <div className="flex items-center gap-1">
                        <Badge variant="outline" className={`text-[10px] ${day.conversionRate >= 70 ? "text-green-400 border-green-500/30" : day.conversionRate >= 40 ? "text-amber-400 border-amber-500/30" : "text-red-400 border-red-500/30"}`}>
                          {day.conversionRate}%
                        </Badge>
                        {isExpanded ? <ChevronUp className="size-4 text-muted-foreground" /> : <ChevronDown className="size-4 text-muted-foreground" />}
                      </div>
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-4 pb-4 space-y-2 border-t border-border/30 pt-3">
                      {day.entries.map((entry: any) => {
                        const sc = statusConfig[entry.status] || statusConfig.unknown;
                        const StatusIcon = sc.icon;
                        return (
                          <div key={entry.userId} className="rounded-lg border border-border/30 p-3 space-y-2">
                            <div className="flex items-center justify-between gap-3 flex-wrap">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <StatusIcon className={`size-4 shrink-0 ${entry.status === "renewed" ? "text-green-400" : entry.status === "partial" ? "text-amber-400" : entry.status === "pending" ? "text-red-400" : "text-muted-foreground"}`} />
                                <div className="min-w-0">
                                  <p className="text-xs font-medium text-foreground truncate">{entry.clientName}</p>
                                  <p className="text-[10px] text-muted-foreground">{entry.phone}</p>
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="flex items-center gap-1">
                                  {entry.wasDelivered && <span title="Entregue"><CheckCheck className="size-3 text-green-400" /></span>}
                                  {entry.wasRead && <span title="Lido"><Eye className="size-3 text-emerald-400" /></span>}
                                  {entry.wasReplied && <span title="Respondeu"><MessageSquareReply className="size-3 text-purple-400" /></span>}
                                </div>
                                <Badge variant="outline" className={`text-[9px] ${sc.color}`}>{sc.label}</Badge>
                                <div className="text-right">
                                  <p className={`text-xs font-semibold ${entry.status === "renewed" ? "text-green-400" : "text-muted-foreground"}`}>{fmt(entry.renewedRevenue)}</p>
                                  {entry.expectedRevenue !== entry.renewedRevenue && <p className="text-[9px] text-muted-foreground">de {fmt(entry.expectedRevenue)}</p>}
                                </div>
                              </div>
                            </div>
                            {entry.subs?.length > 0 && (
                              <div className="space-y-1 ml-6">
                                {entry.subs.map((s: any) => {
                                  const isActive = s.status === "active" && new Date(s.end_date) > new Date();
                                  return (
                                    <div key={s.id} className="flex items-center justify-between text-[10px] px-2.5 py-1 rounded bg-muted/20">
                                      <div className="flex items-center gap-1.5">
                                        {isActive ? <CheckCircle className="size-2.5 text-green-400" /> : <XCircle className="size-2.5 text-red-400" />}
                                        <span className="text-foreground">{s.name}</span>
                                        <span className="text-muted-foreground uppercase">{s.type}</span>
                                      </div>
                                      <span className={isActive ? "text-green-400" : "text-red-400"}>
                                        {isActive ? "Ativo" : "Expirado"} — {new Date(s.end_date).toLocaleDateString("pt-BR")}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ContactsTab({ logs }: { logs?: any[] }) {
  const qc = useQueryClient();
  const [view, setView] = useState<"lists" | "edit">("lists");
  const [activeListId, setActiveListId] = useState<string | null>(null);
  const [activeListName, setActiveListName] = useState<string>("");
  const [showNewListModal, setShowNewListModal] = useState(false);
  const [newListName, setNewListName] = useState("");
  const [newListDescription, setNewListDescription] = useState("");

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [addedContacts, setAddedContacts] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showCampaignModal, setShowCampaignModal] = useState(false);
   const [selectedTemplateId, setSelectedTemplateId] = useState("");
   const [selectedLabelFilter, setSelectedLabelFilter] = useState("all");
   const [editingLabelId, setEditingLabelId] = useState<string | null>(null);
   const [tempLabel, setTempLabel] = useState("");
   const { data: templates } = useTemplates();

   // Load all saved lists
   const { data: savedLists, isLoading: loadingLists } = useQuery({
     queryKey: ["whatsapp-contact-lists"],
     queryFn: async () => {
       const { data, error } = await supabase
         .from("whatsapp_contact_lists")
         .select("*")
         .order("created_at", { ascending: false });
       if (error) throw error;
       return data || [];
     },
   });

   const createList = useMutation({
     mutationFn: async ({ name, description }: { name: string; description: string }) => {
       const { data: { user } } = await supabase.auth.getUser();
       const { data, error } = await supabase
         .from("whatsapp_contact_lists")
         .insert({ name, description: description || null, contacts: [], created_by: user?.id })
         .select()
         .single();
       if (error) throw error;
       return data;
     },
     onSuccess: (list) => {
       qc.invalidateQueries({ queryKey: ["whatsapp-contact-lists"] });
       toast.success("Lista criada!");
       setShowNewListModal(false);
       setNewListName("");
       setNewListDescription("");
       openList(list);
     },
     onError: (e: Error) => toast.error(e.message),
   });

   const saveListContacts = useMutation({
     mutationFn: async ({ id, contacts }: { id: string; contacts: any[] }) => {
       const { error } = await supabase
         .from("whatsapp_contact_lists")
         .update({ contacts })
         .eq("id", id);
       if (error) throw error;
     },
     onSuccess: () => {
       qc.invalidateQueries({ queryKey: ["whatsapp-contact-lists"] });
       toast.success("Lista salva!");
     },
     onError: (e: Error) => toast.error(e.message),
   });

   const deleteList = useMutation({
     mutationFn: async (id: string) => {
       const { error } = await supabase.from("whatsapp_contact_lists").delete().eq("id", id);
       if (error) throw error;
     },
     onSuccess: () => {
       qc.invalidateQueries({ queryKey: ["whatsapp-contact-lists"] });
       toast.success("Lista excluída");
     },
     onError: (e: Error) => toast.error(e.message),
   });

   const openList = (list: any) => {
     setActiveListId(list.id);
     setActiveListName(list.name);
     setAddedContacts(Array.isArray(list.contacts) ? list.contacts : []);
     setView("edit");
     setSelectedLabelFilter("all");
   };

   const backToLists = () => {
     setView("lists");
     setActiveListId(null);
     setActiveListName("");
     setAddedContacts([]);
     setSearchResults([]);
     setSearch("");
   };
 
   const availableLabels = useMemo(() => {
     const labels = new Set<string>();
     addedContacts.forEach(c => {
       if (c.label) labels.add(c.label);
     });
     return Array.from(labels);
   }, [addedContacts]);
 
   const updateContactLabel = (jid: string, label: string) => {
     setAddedContacts(addedContacts.map(c => c.id === jid ? { ...c, label } : c));
     setEditingLabelId(null);
   };
 
    const filteredContactsForCampaign = useMemo(() => {
      return selectedLabelFilter === "all" 
        ? addedContacts 
        : addedContacts.filter(c => c.label === selectedLabelFilter);
    }, [addedContacts, selectedLabelFilter]);

    const filteredCount = filteredContactsForCampaign.length;

    const alreadySentInThisTemplateCount = useMemo(() => {
      if (!selectedTemplateId || !logs) return 0;
      return filteredContactsForCampaign.filter(c => {
        const phone = c.id.split("@")[0];
        return logs.some(l => l.template_id === selectedTemplateId && l.phone === phone && l.status !== "failed");
      }).length;
    }, [selectedTemplateId, logs, filteredContactsForCampaign]);

  const handleSearch = async () => {
    if (!search.trim()) return;
    setIsSearching(true);
    try {
      const data = await callWapi("check-phone", { phone: search });
      setSearchResults(data.contacts || []);
      if (data.contacts?.length === 0) {
        toast.error("Contato não encontrado");
      }
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setIsSearching(false);
    }
  };

  const addToList = (contact: any) => {
    if (addedContacts.some(c => c.id === contact.id)) {
      toast.error("Contato já está na lista");
      return;
    }
    const updated = [...addedContacts, contact];
    setAddedContacts(updated);
    if (activeListId) {
      saveListContacts.mutate({ id: activeListId, contacts: updated });
    }
    setSearchResults([]);
    setSearch("");
    toast.success("Contato adicionado à lista");
  };

  const removeFromList = (jid: string) => {
    const updated = addedContacts.filter(c => c.id !== jid);
    setAddedContacts(updated);
    if (activeListId) {
      saveListContacts.mutate({ id: activeListId, contacts: updated });
    }
  };

  // Override updateContactLabel to also persist
  const updateContactLabelAndSave = (jid: string, label: string) => {
    const updated = addedContacts.map(c => c.id === jid ? { ...c, label } : c);
    setAddedContacts(updated);
    setEditingLabelId(null);
    if (activeListId) {
      saveListContacts.mutate({ id: activeListId, contacts: updated });
    }
  };

   const sendCampaign = useMutation({
     mutationFn: async () => {
       const filteredContacts = selectedLabelFilter === "all" 
         ? addedContacts 
         : addedContacts.filter(c => c.label === selectedLabelFilter);
 
       const recipients = filteredContacts.map((c: any) => ({
         phone: c.id.split("@")[0],
         variables: {
           nome: c.name || c.verifiedName || c.pushName || "Cliente"
         }
       }));
       return callWapi("send-bulk", { template_id: selectedTemplateId, recipients });
     },
    onSuccess: (data) => {
      if (data.already_sent > 0) {
        toast.success(`Campanha iniciada! ${data.queued} mensagens agendadas. ${data.already_sent} contatos foram ignorados pois já receberam este template.`);
      } else {
        toast.success("Campanha iniciada com sucesso!");
      }
       setShowCampaignModal(false);
       setSelectedLabelFilter("all");
      qc.invalidateQueries({ queryKey: ["whatsapp-logs"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // === LISTS VIEW ===
  if (view === "lists") {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold flex items-center gap-2">
              <Folder className="size-4 text-blue-500" />
              Minhas Listas de Contatos
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Crie listas reutilizáveis para suas campanhas de WhatsApp.
            </p>
          </div>
          <Button onClick={() => setShowNewListModal(true)} className="bg-blue-600 hover:bg-blue-700">
            <FolderPlus className="size-3.5 mr-1.5" /> Nova Lista
          </Button>
        </div>

        {loadingLists ? (
          <Card className="border-dashed">
            <CardContent className="py-12 text-center">
              <RefreshCw className="size-6 mx-auto text-muted-foreground/30 mb-3 animate-spin" />
              <p className="text-sm text-muted-foreground">Carregando listas...</p>
            </CardContent>
          </Card>
        ) : !savedLists || savedLists.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-12 text-center">
              <Folder className="size-10 mx-auto text-muted-foreground/30 mb-3" />
              <p className="text-muted-foreground text-sm">Nenhuma lista criada ainda.</p>
              <Button size="sm" className="mt-4" onClick={() => setShowNewListModal(true)}>
                <FolderPlus className="size-3.5 mr-1.5" /> Criar Primeira Lista
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {savedLists.map((list: any) => {
              const contactsCount = Array.isArray(list.contacts) ? list.contacts.length : 0;
              return (
                <Card key={list.id} className="hover:border-blue-500/40 transition-colors">
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="size-9 rounded-lg bg-blue-500/15 flex items-center justify-center shrink-0">
                          <Folder className="size-4 text-blue-400" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold truncate">{list.name}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {new Date(list.created_at).toLocaleDateString("pt-BR")}
                          </p>
                        </div>
                      </div>
                      <Badge variant="outline" className="text-[10px] bg-green-500/10 text-green-400 border-green-500/20 shrink-0">
                        {contactsCount} {contactsCount === 1 ? "contato" : "contatos"}
                      </Badge>
                    </div>
                    {list.description && (
                      <p className="text-xs text-muted-foreground line-clamp-2 mb-3">{list.description}</p>
                    )}
                    <div className="flex items-center gap-2 mt-3">
                      <Button size="sm" variant="outline" className="flex-1 h-8 text-xs" onClick={() => openList(list)}>
                        <Pencil className="size-3 mr-1" /> Abrir
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 text-xs text-red-400 hover:text-red-300 hover:bg-red-500/10"
                        onClick={() => {
                          if (confirm(`Excluir lista "${list.name}"?`)) deleteList.mutate(list.id);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        <Dialog open={showNewListModal} onOpenChange={setShowNewListModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FolderPlus className="size-5 text-blue-500" /> Nova Lista de Contatos
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Nome da Lista</label>
                <Input
                  placeholder="Ex: Clientes VIPs, Janeiro 2026..."
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Descrição (opcional)</label>
                <Textarea
                  placeholder="Para que essa lista será usada?"
                  value={newListDescription}
                  onChange={(e) => setNewListDescription(e.target.value)}
                  rows={2}
                />
              </div>
              <Button
                className="w-full bg-blue-600 hover:bg-blue-700"
                disabled={!newListName.trim() || createList.isPending}
                onClick={() => createList.mutate({ name: newListName.trim(), description: newListDescription.trim() })}
              >
                {createList.isPending ? "Criando..." : "Criar Lista"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // === EDIT LIST VIEW ===
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-border/40">
        <div className="flex items-center gap-3 min-w-0">
          <Button size="sm" variant="ghost" onClick={backToLists} className="h-8">
            <ArrowLeft className="size-3.5 mr-1" /> Voltar
          </Button>
          <div className="min-w-0">
            <p className="font-semibold flex items-center gap-2">
              <Folder className="size-4 text-blue-500" /> {activeListName}
            </p>
            <p className="text-[11px] text-muted-foreground">{addedContacts.length} contato(s) salvos automaticamente</p>
          </div>
        </div>
      </div>

      {/* Search Section */}
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="relative flex-1">
            <Phone className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input 
              placeholder="Informe o número do WhatsApp (ex: 5511999999999)" 
              value={search} 
              onChange={(e) => setSearch(e.target.value)} 
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              className="pl-8" 
            />
          </div>
          <Button onClick={handleSearch} disabled={isSearching} className="bg-blue-600 hover:bg-blue-700">
            {isSearching ? <RefreshCw className="size-3.5 animate-spin mr-1" /> : <Search className="size-3.5 mr-1" />}
            Buscar
          </Button>
        </div>

        {searchResults.length > 0 && (
          <div className="border border-blue-500/30 rounded-lg p-4 bg-blue-500/5 space-y-3 animate-in fade-in slide-in-from-top-2">
            <p className="text-xs font-medium text-blue-400">Resultado da busca:</p>
            {searchResults.map((c: any) => (
              <div key={c.id} className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="size-10 rounded-full bg-muted flex items-center justify-center border border-border/40 overflow-hidden">
                    {c.profilePicUrl ? <img src={c.profilePicUrl} className="size-full object-cover" /> : <Users className="size-5 text-muted-foreground" />}
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{c.name || c.id.split("@")[0]}</p>
                    <p className="text-[11px] text-muted-foreground font-mono">{c.id.split("@")[0]}</p>
                  </div>
                </div>
                <Button size="sm" onClick={() => addToList(c)} className="bg-green-600 hover:bg-green-700">
                  <Plus className="size-3.5 mr-1" /> Adicionar à lista
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Added List Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Users className="size-4 text-green-500" />
            Lista de Contatos ({addedContacts.length})
          </h3>
          {addedContacts.length > 0 && (
            <Button 
              size="sm" 
              onClick={() => setShowCampaignModal(true)}
              className="bg-green-600 hover:bg-green-700"
            >
              <Zap className="size-3.5 mr-1" />
              Criar Campanha
            </Button>
          )}
        </div>

        {addedContacts.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-12 text-center">
              <Users className="size-10 mx-auto text-muted-foreground/30 mb-3" />
              <p className="text-muted-foreground text-sm">Busque um contato acima para adicioná-lo à sua lista de campanha.</p>
            </CardContent>
          </Card>
        ) : (
          <div className="border border-border/40 rounded-lg overflow-hidden bg-card/30">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 border-b border-border/40">
                <tr>
                   <th className="p-3 text-left">Contato</th>
                   <th className="p-3 text-left">WhatsApp</th>
                   <th className="p-3 text-left">Etiqueta</th>
                   <th className="p-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30">
                {addedContacts.map((c: any) => (
                  <tr key={c.id} className="hover:bg-muted/10 transition-colors">
                    <td className="p-3">
                      <div className="flex items-center gap-3">
                        <div className="size-8 rounded-full bg-muted flex items-center justify-center border border-border/40 overflow-hidden">
                          {c.profilePicUrl ? <img src={c.profilePicUrl} className="size-full object-cover" /> : <Users className="size-4 text-muted-foreground" />}
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium truncate">{c.name || c.id.split("@")[0]}</p>
                          {logs?.some(l => l.phone === c.id.split("@")[0] && l.status === "sent") && (
                            <Badge variant="outline" className="text-[8px] h-3 px-1 py-0 bg-green-500/10 text-green-500 border-green-500/20">
                              Enviado
                            </Badge>
                          )}
                        </div>
                      </div>
                    </td>
                     <td className="p-3 text-muted-foreground font-mono text-[11px]">
                       {c.id.split("@")[0]}
                     </td>
                     <td className="p-3">
                       {editingLabelId === c.id ? (
                         <div className="flex items-center gap-1">
                           <Input 
                             size={10} 
                             className="h-7 text-[10px] w-24" 
                             value={tempLabel} 
                             onChange={(e) => setTempLabel(e.target.value)}
                             onKeyDown={(e) => {
                               if (e.key === 'Enter') updateContactLabelAndSave(c.id, tempLabel);
                               if (e.key === 'Escape') setEditingLabelId(null);
                             }}
                             autoFocus
                           />
                           <Button 
                             size="sm" 
                             className="h-7 w-7 p-0" 
                             onClick={() => updateContactLabelAndSave(c.id, tempLabel)}
                           >
                             <Plus className="size-3" />
                           </Button>
                         </div>
                       ) : (
                         <div 
                           className="flex items-center gap-1 cursor-pointer hover:opacity-80 transition-opacity"
                           onClick={() => {
                             setEditingLabelId(c.id);
                             setTempLabel(c.label || "");
                           }}
                         >
                           {c.label ? (
                             <Badge variant="outline" className="text-[10px] bg-blue-500/10 text-blue-400 border-blue-500/20 gap-1">
                               <Tag className="size-2.5" />
                               {c.label}
                             </Badge>
                           ) : (
                             <span className="text-[10px] text-muted-foreground italic flex items-center gap-1">
                               <Tag className="size-2.5" /> sem etiqueta
                             </span>
                           )}
                         </div>
                       )}
                     </td>
                     <td className="p-3 text-right">
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => removeFromList(c.id)}
                        className="text-red-400 hover:text-red-300 hover:bg-red-500/10 h-8 w-8 p-0"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={showCampaignModal} onOpenChange={setShowCampaignModal}>
        <DialogContent>
          <DialogHeader>
             <DialogTitle className="flex items-center gap-2">
               <Zap className="size-5 text-green-500" />
               Criar Campanha
             </DialogTitle>
          </DialogHeader>
           <div className="space-y-4 py-2">
             {availableLabels.length > 0 && (
               <div className="space-y-1.5">
                 <label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                   <Filter className="size-3" /> Filtrar por Etiqueta
                 </label>
                 <Select value={selectedLabelFilter} onValueChange={setSelectedLabelFilter}>
                   <SelectTrigger>
                     <SelectValue placeholder="Todos os contatos" />
                   </SelectTrigger>
                   <SelectContent>
                     <SelectItem value="all">Todos os contatos ({addedContacts.length})</SelectItem>
                     {availableLabels.map(label => (
                       <SelectItem key={label} value={label}>
                         {label} ({addedContacts.filter(c => c.label === label).length})
                       </SelectItem>
                     ))}
                   </SelectContent>
                 </Select>
               </div>
             )}
 
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Selecione o Template</label>
              <Select value={selectedTemplateId} onValueChange={setSelectedTemplateId}>
                <SelectTrigger>
                  <SelectValue placeholder="Escolha um template..." />
                </SelectTrigger>
                <SelectContent>
                  {templates?.filter(t => t.active).map(t => (
                    <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 p-3 flex gap-3">
              <AlertTriangle className="size-5 text-amber-500 shrink-0" />
              <p className="text-xs text-amber-200/80 leading-relaxed">
                As mensagens serão enviadas com um intervalo aleatório entre 3 e 5 minutos para evitar o bloqueio do seu WhatsApp.
              </p>
            </div>
            <Button 
              className="w-full bg-green-600 hover:bg-green-700" 
              disabled={!selectedTemplateId || sendCampaign.isPending}
              onClick={() => sendCampaign.mutate()}
            >
                {sendCampaign.isPending ? "Iniciando..." : (
                  alreadySentInThisTemplateCount > 0 
                    ? `Enviar para ${filteredCount - alreadySentInThisTemplateCount} novos contatos (${alreadySentInThisTemplateCount} já enviados)`
                    : `Confirmar e Enviar para ${filteredCount} contatos`
                )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
 
export default function AdminWhatsApp() {
  const qc = useQueryClient();
  const { data: templates, isLoading: loadingTemplates } = useTemplates();
  const [logSearch, setLogSearch] = useState("");
  const [logEventFilter, setLogEventFilter] = useState("all");
  const { data: logs, isLoading: loadingLogs, refetch: refetchLogs } = useLogs(logSearch, logEventFilter);

  // Template form
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<any>(null);
  const [tplForm, setTplForm] = useState({ name: "", event_key: "general", message_body: "" });

  // Quick send
  const [showQuickSend, setShowQuickSend] = useState(false);
  const [quickPhone, setQuickPhone] = useState("");
  const [quickMessage, setQuickMessage] = useState("");
  const [quickEventKey, setQuickEventKey] = useState("custom");
  const [quickSendType, setQuickSendType] = useState<"text" | "image" | "button">("text");
  const [quickImageUrl, setQuickImageUrl] = useState("");
  const [quickButtons, setQuickButtons] = useState<Array<{ id: string; text: string }>>([{ id: "1", text: "" }]);

  // Connection status
  const [connectionStatus, setConnectionStatus] = useState<any>(null);

  // Expiring alerts
  const [showExpiringModal, setShowExpiringModal] = useState(false);
  const [expiringDays, setExpiringDays] = useState("0");
  const [expiringResults, setExpiringResults] = useState<any>(null);

  const sendExpiringAlerts = useMutation({
    mutationFn: (dryRun: boolean) =>
      callWapi("send-expiring-alerts", { days_ahead: Number(expiringDays), dry_run: dryRun }),
    onSuccess: (data) => {
      setExpiringResults(data);
      if (!data.dry_run) {
        toast.success(`${data.queued || data.sent} mensagem(ns) enfileirada(s)!`);
        qc.invalidateQueries({ queryKey: ["whatsapp-logs"] });
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveTemplate = useMutation({
    mutationFn: async () => {
      if (editingTemplate) {
        const { error } = await supabase
          .from("whatsapp_templates")
          .update({ name: tplForm.name, event_key: tplForm.event_key, message_body: tplForm.message_body })
          .eq("id", editingTemplate.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("whatsapp_templates").insert(tplForm);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(editingTemplate ? "Template atualizado!" : "Template criado!");
      qc.invalidateQueries({ queryKey: ["whatsapp-templates"] });
      setShowTemplateModal(false);
      setEditingTemplate(null);
      setTplForm({ name: "", event_key: "general", message_body: "" });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const toggleTemplate = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from("whatsapp_templates").update({ active: !active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp-templates"] });
      toast.success("Status atualizado!");
    },
  });

  const deleteTemplate = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("whatsapp_templates").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whatsapp-templates"] });
      toast.success("Template excluído!");
    },
  });

  const sendQuick = useMutation({
    mutationFn: () => {
      if (quickSendType === "image") {
        return callWapi("send-image", { phone: quickPhone, image_url: quickImageUrl, caption: quickMessage, event_key: quickEventKey });
      }
      if (quickSendType === "button") {
        const validButtons = quickButtons.filter((b) => b.text.trim());
        return callWapi("send-button", { phone: quickPhone, message: quickMessage, buttons: validButtons, event_key: quickEventKey });
      }
      return callWapi("send-text", { phone: quickPhone, message: quickMessage, event_key: quickEventKey });
    },
    onSuccess: () => {
      toast.success("Mensagem enviada!");
      setShowQuickSend(false);
      setQuickPhone("");
      setQuickMessage("");
      setQuickImageUrl("");
      qc.invalidateQueries({ queryKey: ["whatsapp-logs"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const checkConnection = useMutation({
    mutationFn: () => callWapi("check-status", {}),
    onSuccess: (data) => {
      setConnectionStatus(data.status);
      toast.success(data.connected ? "WhatsApp conectado!" : "WhatsApp desconectado!");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const openEdit = (tpl: any) => {
    setEditingTemplate(tpl);
    setTplForm({ name: tpl.name, event_key: tpl.event_key, message_body: tpl.message_body });
    setShowTemplateModal(true);
  };

  const openNew = () => {
    setEditingTemplate(null);
    setTplForm({ name: "", event_key: "general", message_body: "" });
    setShowTemplateModal(true);
  };

  // ============= COMPUTED STATS =============
  const stats = useMemo(() => {
    if (!logs) return { total: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, today: 0, byEvent: {} as Record<string, any> };

    const todayStr = new Date().toISOString().slice(0, 10);
    const byEvent: Record<string, { total: number; sent: number; delivered: number; read: number; replied: number; failed: number }> = {};

    for (const l of logs as any[]) {
      const ek = l.event_key || "custom";
      if (!byEvent[ek]) byEvent[ek] = { total: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0 };
      byEvent[ek].total++;
      if (l.status === "failed") byEvent[ek].failed++;
      else byEvent[ek].sent++;
      if (l.delivered_at) byEvent[ek].delivered++;
      if (l.read_at) byEvent[ek].read++;
      if (l.replied_at) byEvent[ek].replied++;
    }

    return {
      total: logs.length,
      sent: logs.filter((l: any) => l.status !== "failed").length,
      delivered: logs.filter((l: any) => l.delivered_at).length,
      read: logs.filter((l: any) => l.read_at).length,
      replied: logs.filter((l: any) => l.replied_at).length,
      failed: logs.filter((l: any) => l.status === "failed").length,
      today: logs.filter((l: any) => l.created_at?.startsWith(todayStr)).length,
      byEvent,
    };
  }, [logs]);

  // Group logs by template for campaign view
  const campaigns = useMemo(() => {
    if (!logs || !templates) return [];
    const map: Record<string, { template: any; logs: any[]; stats: any }> = {};

    for (const l of logs as any[]) {
      const key = l.template_id || "direct";
      if (!map[key]) {
        const tpl = templates?.find((t: any) => t.id === l.template_id);
        map[key] = { template: tpl || { name: "Envio Direto", event_key: l.event_key }, logs: [], stats: {} };
      }
      map[key].logs.push(l);
    }

    return Object.entries(map).map(([id, { template, logs: cLogs }]) => {
      const total = cLogs.length;
      const sent = cLogs.filter((l: any) => l.status !== "failed").length;
      const delivered = cLogs.filter((l: any) => l.delivered_at).length;
      const read = cLogs.filter((l: any) => l.read_at).length;
      const replied = cLogs.filter((l: any) => l.replied_at).length;
      const failed = cLogs.filter((l: any) => l.status === "failed").length;
      const lastSent = cLogs[0]?.created_at;

                       return {
                         id,
                         template,
                         total,
                         sent,
                         delivered,
                         read,
                         replied,
                         failed,
                         lastSent,
                         logs: cLogs,
                         deliveryRate: sent > 0 ? Math.round((delivered / sent) * 100) : 0,
                         readRate: delivered > 0 ? Math.round((read / delivered) * 100) : 0,
                         replyRate: delivered > 0 ? Math.round((replied / delivered) * 100) : 0,
                       };
                     }).sort((a, b) => new Date(b.lastSent || 0).getTime() - new Date(a.lastSent || 0).getTime());
  }, [logs, templates]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center size-10 rounded-xl bg-gradient-to-br from-green-500 to-green-700 shadow-lg shadow-green-500/20">
            <MessageCircle className="text-white size-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-foreground">WhatsApp Automático</h1>
            <p className="text-xs text-muted-foreground">Dashboard completo de envios via W-API</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" variant="outline" onClick={() => checkConnection.mutate()} disabled={checkConnection.isPending}>
            <Zap className="size-3.5 mr-1" />
            {checkConnection.isPending ? "..." : "Conexão"}
          </Button>
          <Button size="sm" onClick={() => { setExpiringResults(null); setShowExpiringModal(true); }} className="gap-1 bg-amber-600 hover:bg-amber-700">
            <Bell className="size-3.5" />
            Avisos Vencimento
          </Button>
          <Button size="sm" onClick={() => setShowQuickSend(true)} className="gap-1 bg-green-600 hover:bg-green-700">
            <Send className="size-3.5" />
            Envio Rápido
          </Button>
        </div>
      </div>

      {/* Connection status */}
      {connectionStatus && (
        <div className={`rounded-lg p-3 border ${connectionStatus.connected ? "bg-green-500/10 border-green-500/20" : "bg-red-500/10 border-red-500/20"}`}>
          <p className="text-xs">
            {connectionStatus.connected ? "✅ WhatsApp conectado" : "❌ WhatsApp desconectado"} — Instância: {connectionStatus.instanceId}
          </p>
        </div>
      )}

      <WhatsAppNewContactNotice />
      <LiaTriageSettings />

      {/* Stats Overview */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        <StatCard label="Total Envios" value={stats.total} icon={Mail} color="bg-blue-600" />
        <StatCard label="Enviados" value={stats.sent} icon={Send} color="bg-sky-600" />
        <StatCard label="Entregues" value={stats.delivered} icon={CheckCheck} color="bg-green-600" subtitle={stats.sent > 0 ? `${Math.round((stats.delivered / stats.sent) * 100)}%` : ""} />
        <StatCard label="Lidos" value={stats.read} icon={Eye} color="bg-emerald-600" subtitle={stats.delivered > 0 ? `${Math.round((stats.read / stats.delivered) * 100)}%` : ""} />
        <StatCard label="Respondidos" value={stats.replied} icon={MessageSquareReply} color="bg-purple-600" subtitle={stats.delivered > 0 ? `${Math.round((stats.replied / stats.delivered) * 100)}%` : ""} />
        <StatCard label="Falhas" value={stats.failed} icon={XCircle} color="bg-red-600" subtitle={stats.total > 0 ? `${Math.round((stats.failed / stats.total) * 100)}%` : ""} />
        <StatCard label="Hoje" value={stats.today} icon={TrendingUp} color="bg-amber-600" />
      </div>

      {/* Funnel Rates */}
      {stats.total > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <BarChart3 className="size-4 text-green-500" />
              Funil de Engajamento
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <RateBar label="📤 Enviados" value={stats.sent} total={stats.total} color="[&>div]:bg-blue-500" />
            <RateBar label="📬 Entregues" value={stats.delivered} total={stats.sent} color="[&>div]:bg-green-500" />
            <RateBar label="👀 Lidos (✓✓)" value={stats.read} total={stats.delivered} color="[&>div]:bg-emerald-500" />
            <RateBar label="💬 Respondidos" value={stats.replied} total={stats.delivered} color="[&>div]:bg-purple-500" />
          </CardContent>
        </Card>
      )}

      <Tabs defaultValue="campaigns" className="space-y-4">
        <TabsList className="bg-card/60 border border-border/40">
          <TabsTrigger value="campaigns">
            <BarChart3 className="size-4 mr-1.5" />Campanhas
          </TabsTrigger>
           <TabsTrigger value="renewals">
             <RotateCw className="size-4 mr-1.5" />Renovações
           </TabsTrigger>
           <TabsTrigger value="flows">
             <Zap className="size-4 mr-1.5" />Fluxos
           </TabsTrigger>
           <TabsTrigger value="contatos">
             <Users className="size-4 mr-1.5" />Contatos
           </TabsTrigger>
          <TabsTrigger value="templates">
            <MessageCircle className="size-4 mr-1.5" />Templates
          </TabsTrigger>
          <TabsTrigger value="logs">
            <Clock className="size-4 mr-1.5" />Histórico
          </TabsTrigger>
        </TabsList>

        {/* CAMPAIGNS TAB */}
        <TabsContent value="campaigns" className="space-y-4">
          {!campaigns.length && (
            <Card>
              <CardContent className="py-12 text-center">
                <BarChart3 className="size-10 mx-auto text-muted-foreground mb-3" />
                <p className="text-muted-foreground">Nenhuma campanha registrada</p>
              </CardContent>
            </Card>
          )}
          {campaigns.length > 0 && (
            <div className="space-y-3">
              {campaigns.map((c) => (
                <Card key={c.id}>
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <h3 className="font-semibold text-sm text-foreground">{c.template.name}</h3>
                        <div className="flex items-center gap-2 mt-1">
                          <Badge variant="secondary" className="text-[10px]">
                            {EVENT_KEYS.find((e) => e.value === c.template.event_key)?.label || c.template.event_key}
                          </Badge>
                          <span className="text-[10px] text-muted-foreground">
                            Último: {c.lastSent ? new Date(c.lastSent).toLocaleString("pt-BR") : "—"}
                          </span>
                        </div>
                      </div>
                       <div className="flex items-center gap-2">
                         {c.failed > 0 && (
                           <Button
                             size="sm"
                             variant="outline"
                             className="h-7 text-[10px] border-red-500/50 text-red-400 hover:bg-red-500/10 gap-1"
                             onClick={() => {
                               const failedRecipients = c.logs
                                 .filter((l: any) => l.status === "failed")
                                 .map((l: any) => ({
                                   phone: l.phone,
                                   variables: l.metadata?.variables || {}
                                 }));
                               
                               if (failedRecipients.length > 0) {
                                 if (confirm(`Reenviar para ${failedRecipients.length} contatos que falharam?`)) {
                                   callWapi("send-bulk", { 
                                     template_id: c.id === "direct" ? undefined : c.id, 
                                     recipients: failedRecipients 
                                   }).then(() => {
                                     toast.success("Reenvio iniciado!");
                                     qc.invalidateQueries({ queryKey: ["whatsapp-logs"] });
                                   }).catch(e => toast.error(e.message));
                                 }
                               }
                             }}
                           >
                             <RefreshCw className="size-3" />
                             Reenviar Falhas ({c.failed})
                           </Button>
                         )}
                         <Badge className="bg-blue-500/20 text-blue-300 border-blue-500/30 text-xs h-7">
                           <Users className="size-3 mr-1" />{c.total} destinatários
                         </Badge>
                       </div>
                    </div>

                    {/* Campaign metrics */}
                    <div className="grid grid-cols-5 gap-3 mb-3">
                      <div className="text-center p-2 rounded-lg bg-muted/30">
                        <p className="text-lg font-bold text-blue-400">{c.sent}</p>
                        <p className="text-[9px] text-muted-foreground uppercase">Enviados</p>
                      </div>
                      <div className="text-center p-2 rounded-lg bg-muted/30">
                        <p className="text-lg font-bold text-green-400">{c.delivered}</p>
                        <p className="text-[9px] text-muted-foreground uppercase">Entregues</p>
                      </div>
                      <div className="text-center p-2 rounded-lg bg-muted/30">
                        <p className="text-lg font-bold text-emerald-400">{c.read}</p>
                        <p className="text-[9px] text-muted-foreground uppercase">Lidos</p>
                      </div>
                      <div className="text-center p-2 rounded-lg bg-muted/30">
                        <p className="text-lg font-bold text-purple-400">{c.replied}</p>
                        <p className="text-[9px] text-muted-foreground uppercase">Respondidos</p>
                      </div>
                      <div className="text-center p-2 rounded-lg bg-muted/30">
                        <p className="text-lg font-bold text-red-400">{c.failed}</p>
                        <p className="text-[9px] text-muted-foreground uppercase">Falhas</p>
                      </div>
                    </div>

                     {/* Rate bars and detail toggler */}
                     <div className="flex flex-col gap-4">
                       <div className="grid grid-cols-3 gap-4">
                         <div>
                           <div className="flex justify-between text-[10px] mb-1">
                             <span className="text-muted-foreground">Entrega</span>
                             <span className="font-medium text-green-400">{c.deliveryRate}%</span>
                           </div>
                           <Progress value={c.deliveryRate} className="h-1.5 [&>div]:bg-green-500" />
                         </div>
                         <div>
                           <div className="flex justify-between text-[10px] mb-1">
                             <span className="text-muted-foreground">Leitura</span>
                             <span className="font-medium text-emerald-400">{c.readRate}%</span>
                           </div>
                           <Progress value={c.readRate} className="h-1.5 [&>div]:bg-emerald-500" />
                         </div>
                         <div>
                           <div className="flex justify-between text-[10px] mb-1">
                             <span className="text-muted-foreground">Resposta</span>
                             <span className="font-medium text-purple-400">{c.replyRate}%</span>
                           </div>
                           <Progress value={c.replyRate} className="h-1.5 [&>div]:bg-purple-500" />
                         </div>
                       </div>
 
                       <div className="pt-2 border-t border-border/20">
                         <details className="group">
                           <summary className="text-[10px] font-medium text-muted-foreground cursor-pointer hover:text-foreground flex items-center gap-1 list-none">
                             <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
                             Ver status detalhado por contato
                           </summary>
                           <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2">
                             {c.logs.map((l: any) => (
                               <div key={l.id} className="p-1.5 rounded bg-muted/20 border border-border/20 text-[9px] flex items-center justify-between gap-1">
                                 <span className="truncate max-w-[60%]">{l.phone}</span>
                                 {l.status === "failed" ? (
                                   <Badge variant="outline" className="text-[8px] h-3 px-1 py-0 bg-red-500/10 text-red-500 border-red-500/20">Erro</Badge>
                                 ) : l.read_at ? (
                                   <Badge variant="outline" className="text-[8px] h-3 px-1 py-0 bg-emerald-500/10 text-emerald-500 border-emerald-500/20">Lido</Badge>
                                 ) : (
                                   <Badge variant="outline" className="text-[8px] h-3 px-1 py-0 bg-green-500/10 text-green-500 border-green-500/20">Enviado</Badge>
                                 )}
                               </div>
                             ))}
                           </div>
                         </details>
                       </div>
                     </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        {/* FLOWS TAB */}
        <TabsContent value="flows">
          <WhatsAppFlows />
        </TabsContent>

         {/* RENEWALS TAB */}
         <TabsContent value="renewals" className="space-y-4">
           <RenewalsTab />
         </TabsContent>
 
          {/* CONTATOS TAB */}
          <TabsContent value="contatos" className="space-y-4">
            <ContactsTab logs={logs} />
          </TabsContent>

        {/* TEMPLATES TAB */}
        <TabsContent value="templates" className="space-y-4">
          <div className="flex justify-between items-center">
            <p className="text-sm text-muted-foreground">
              Placeholders: <code className="text-green-400">{"{{nome}}"}</code>, <code className="text-green-400">{"{{produto}}"}</code>, <code className="text-green-400">{"{{valor}}"}</code>, <code className="text-green-400">{"{{data}}"}</code>, <code className="text-green-400">{"{{link}}"}</code>
            </p>
            <Button size="sm" onClick={openNew} className="gap-1">
              <Plus className="size-3.5" />Novo Template
            </Button>
          </div>

          {loadingTemplates ? (
            <div className="text-center text-muted-foreground py-8">Carregando...</div>
          ) : !templates?.length ? (
            <Card>
              <CardContent className="py-12 text-center">
                <MessageCircle className="size-10 mx-auto text-muted-foreground mb-3" />
                <p className="text-muted-foreground">Nenhum template criado ainda</p>
                <Button size="sm" className="mt-3" onClick={openNew}>Criar Primeiro Template</Button>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {templates.map((tpl: any) => {
                // Count logs for this template
                const tplLogs = logs?.filter((l: any) => l.template_id === tpl.id) || [];
                const tplSent = tplLogs.filter((l: any) => l.status !== "failed").length;
                const tplDelivered = tplLogs.filter((l: any) => l.delivered_at).length;
                const tplRead = tplLogs.filter((l: any) => l.read_at).length;

                return (
                  <Card key={tpl.id} className={!tpl.active ? "opacity-50" : ""}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-sm">{tpl.name}</CardTitle>
                        <div className="flex items-center gap-1">
                          <Badge variant="secondary" className="text-[10px]">
                            {EVENT_KEYS.find((e) => e.value === tpl.event_key)?.label || tpl.event_key}
                          </Badge>
                          <Badge variant={tpl.active ? "default" : "secondary"} className="text-[10px]">
                            {tpl.active ? "Ativo" : "Inativo"}
                          </Badge>
                        </div>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <p className="text-xs text-muted-foreground whitespace-pre-wrap bg-muted/30 rounded p-2 max-h-24 overflow-y-auto">
                        {tpl.message_body}
                      </p>

                      {/* Template mini stats */}
                      {tplLogs.length > 0 && (
                        <div className="flex gap-3 text-[10px]">
                          <span className="text-blue-400">📤 {tplSent} enviados</span>
                          <span className="text-green-400">📬 {tplDelivered} entregues</span>
                          <span className="text-emerald-400">👀 {tplRead} lidos</span>
                        </div>
                      )}

                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => openEdit(tpl)}>
                          <Eye className="size-3 mr-1" />Editar
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => toggleTemplate.mutate({ id: tpl.id, active: tpl.active })}>
                          {tpl.active ? <ToggleRight className="size-3 mr-1" /> : <ToggleLeft className="size-3 mr-1" />}
                          {tpl.active ? "Desativar" : "Ativar"}
                        </Button>
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-red-400 hover:text-red-300" onClick={() => { if (confirm("Excluir template?")) deleteTemplate.mutate(tpl.id); }}>
                          <Trash2 className="size-3 mr-1" />Excluir
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* LOGS TAB */}
        <TabsContent value="logs" className="space-y-4">
          <div className="flex gap-2 items-center">
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
              <Input placeholder="Buscar telefone ou mensagem..." value={logSearch} onChange={(e) => setLogSearch(e.target.value)} className="pl-8 h-8 text-xs" />
            </div>
            <Select value={logEventFilter} onValueChange={setLogEventFilter}>
              <SelectTrigger className="w-48 h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os eventos</SelectItem>
                {EVENT_KEYS.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button size="sm" variant="ghost" className="h-8" onClick={() => refetchLogs()}>
              <RefreshCw className="size-3.5" />
            </Button>
          </div>

          {loadingLogs ? (
            <div className="text-center text-muted-foreground py-8">Carregando...</div>
          ) : !logs?.length ? (
            <Card>
              <CardContent className="py-12 text-center">
                <Clock className="size-10 mx-auto text-muted-foreground mb-3" />
                <p className="text-muted-foreground">Nenhum envio registrado</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-2">
              {logs.map((log: any) => (
                <Card key={log.id}>
                  <CardContent className="p-3 flex items-center gap-3">
                    <div className="shrink-0">
                      {log.status === "failed" ? <XCircle className="size-5 text-red-400" /> :
                       log.status === "replied" ? <MessageSquareReply className="size-5 text-purple-400" /> :
                       log.read_at ? <CheckCheck className="size-5 text-emerald-400" /> :
                       log.delivered_at ? <CheckCheck className="size-5 text-green-400" /> :
                       <CheckCircle className="size-5 text-blue-400" />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-0.5">
                        <span className="text-xs font-medium text-foreground flex items-center gap-1">
                          <Phone className="size-3" />{log.phone}
                        </span>
                        <Badge className={`text-[9px] ${STATUS_COLORS[log.status] || ""}`}>
                          {STATUS_LABELS[log.status] || log.status}
                        </Badge>
                        {log.message_type && log.message_type !== "text" && (
                          <Badge variant="outline" className="text-[9px]">
                            {log.message_type === "image" ? <Image className="size-2.5 mr-0.5" /> : <MousePointerClick className="size-2.5 mr-0.5" />}
                            {log.message_type}
                          </Badge>
                        )}
                        <Badge variant="secondary" className="text-[9px]">
                          {EVENT_KEYS.find((e) => e.value === log.event_key)?.label || log.event_key}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-muted-foreground truncate">{log.message_sent}</p>

                      {/* Status timeline */}
                      <div className="flex gap-2 mt-1">
                        {log.delivered_at && <span className="text-[9px] text-green-400">📬 {new Date(log.delivered_at).toLocaleTimeString("pt-BR")}</span>}
                        {log.read_at && <span className="text-[9px] text-emerald-400">👀 {new Date(log.read_at).toLocaleTimeString("pt-BR")}</span>}
                        {log.replied_at && <span className="text-[9px] text-purple-400">💬 {new Date(log.replied_at).toLocaleTimeString("pt-BR")}</span>}
                      </div>

                      {log.reply_message && (
                        <p className="text-[10px] text-purple-300 bg-purple-500/10 rounded px-2 py-1 mt-1 truncate">↩ {log.reply_message}</p>
                      )}
                      {log.error_message && <p className="text-[10px] text-red-400 truncate mt-0.5">{log.error_message}</p>}
                    </div>
                    <span className="text-[10px] text-muted-foreground shrink-0">
                      {new Date(log.created_at).toLocaleString("pt-BR")}
                    </span>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Template Modal */}
      <Dialog open={showTemplateModal} onOpenChange={setShowTemplateModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingTemplate ? "Editar Template" : "Novo Template"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-xs font-medium text-muted-foreground">Nome do Template</label>
              <Input value={tplForm.name} onChange={(e) => setTplForm((f) => ({ ...f, name: e.target.value }))} placeholder="Ex: Aviso vencimento proxy" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Tipo de Evento</label>
              <Select value={tplForm.event_key} onValueChange={(v) => setTplForm((f) => ({ ...f, event_key: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EVENT_KEYS.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground">Mensagem</label>
              <Textarea value={tplForm.message_body} onChange={(e) => setTplForm((f) => ({ ...f, message_body: e.target.value }))} placeholder={"Olá {{nome}}, seu proxy {{produto}} vence em {{data}}. Renove agora!"} rows={5} />
              <p className="text-[10px] text-muted-foreground mt-1">
                Placeholders: {"{{nome}}"}, {"{{produto}}"}, {"{{valor}}"}, {"{{data}}"}, {"{{link}}"}, {"{{email}}"}
              </p>
            </div>
            <Button onClick={() => saveTemplate.mutate()} disabled={!tplForm.name || !tplForm.message_body || saveTemplate.isPending} className="w-full">
              {saveTemplate.isPending ? "Salvando..." : editingTemplate ? "Salvar Alterações" : "Criar Template"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Quick Send Modal */}
      <Dialog open={showQuickSend} onOpenChange={setShowQuickSend}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="size-4 text-green-500" />
              Envio Rápido de WhatsApp
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {/* Send type selector */}
            <div className="flex gap-1">
              {[
                { val: "text" as const, label: "Texto", icon: MessageCircle },
                { val: "image" as const, label: "Imagem", icon: Image },
                { val: "button" as const, label: "Botões", icon: MousePointerClick },
              ].map((t) => (
                <Button key={t.val} size="sm" variant={quickSendType === t.val ? "default" : "outline"} onClick={() => setQuickSendType(t.val)} className="flex-1 gap-1 text-xs">
                  <t.icon className="size-3" />{t.label}
                </Button>
              ))}
            </div>

            <div>
              <label className="text-xs font-medium text-muted-foreground">Telefone (com DDD)</label>
              <Input value={quickPhone} onChange={(e) => setQuickPhone(e.target.value)} placeholder="11999999999" />
            </div>

            <div>
              <label className="text-xs font-medium text-muted-foreground">Tipo de Evento</label>
              <Select value={quickEventKey} onValueChange={setQuickEventKey}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EVENT_KEYS.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {quickSendType === "image" && (
              <div>
                <label className="text-xs font-medium text-muted-foreground">URL da Imagem</label>
                <Input value={quickImageUrl} onChange={(e) => setQuickImageUrl(e.target.value)} placeholder="https://..." />
              </div>
            )}

            <div>
              <label className="text-xs font-medium text-muted-foreground">
                {quickSendType === "image" ? "Legenda (opcional)" : "Mensagem"}
              </label>
              <Textarea value={quickMessage} onChange={(e) => setQuickMessage(e.target.value)} placeholder="Digite a mensagem..." rows={4} />
            </div>

            {quickSendType === "button" && (
              <div className="space-y-2">
                <label className="text-xs font-medium text-muted-foreground">Botões (máx 3)</label>
                {quickButtons.map((btn, i) => (
                  <div key={i} className="flex gap-2">
                    <Input
                      value={btn.text}
                      onChange={(e) => {
                        const nb = [...quickButtons];
                        nb[i] = { ...nb[i], text: e.target.value };
                        setQuickButtons(nb);
                      }}
                      placeholder={`Texto do botão ${i + 1}`}
                      className="text-xs"
                    />
                    {quickButtons.length > 1 && (
                      <Button size="sm" variant="ghost" className="shrink-0" onClick={() => setQuickButtons(quickButtons.filter((_, j) => j !== i))}>
                        <Trash2 className="size-3" />
                      </Button>
                    )}
                  </div>
                ))}
                {quickButtons.length < 3 && (
                  <Button size="sm" variant="outline" className="text-xs w-full" onClick={() => setQuickButtons([...quickButtons, { id: String(quickButtons.length + 1), text: "" }])}>
                    <Plus className="size-3 mr-1" />Adicionar Botão
                  </Button>
                )}
              </div>
            )}

            <Button
              onClick={() => sendQuick.mutate()}
              disabled={!quickPhone || (!quickMessage && quickSendType !== "image") || (quickSendType === "image" && !quickImageUrl) || sendQuick.isPending}
              className="w-full bg-green-600 hover:bg-green-700 gap-1"
            >
              <Send className="size-3.5" />
              {sendQuick.isPending ? "Enviando..." : "Enviar Mensagem"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Expiring Alerts Modal */}
      <Dialog open={showExpiringModal} onOpenChange={setShowExpiringModal}>
        <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bell className="size-4 text-amber-500" />
              Disparar Avisos de Vencimento
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <label className="text-xs font-medium text-muted-foreground">Vencimento em quantos dias?</label>
              <Select value={expiringDays} onValueChange={setExpiringDays}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">Hoje</SelectItem>
                  <SelectItem value="1">Amanhã</SelectItem>
                  <SelectItem value="2">Em 2 dias</SelectItem>
                  <SelectItem value="3">Em 3 dias</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => sendExpiringAlerts.mutate(true)} disabled={sendExpiringAlerts.isPending} className="flex-1">
                <Eye className="size-3.5 mr-1" />
                {sendExpiringAlerts.isPending ? "Buscando..." : "Pré-visualizar"}
              </Button>
              <Button
                onClick={() => {
                  if (confirm(`Confirma o envio dos avisos?`)) sendExpiringAlerts.mutate(false);
                }}
                disabled={sendExpiringAlerts.isPending}
                className="flex-1 bg-amber-600 hover:bg-amber-700"
              >
                <Send className="size-3.5 mr-1" />Enviar Agora
              </Button>
            </div>

            {expiringResults && (
              <div className="space-y-3">
                <div className="rounded-lg bg-muted/50 p-3 space-y-1">
                  <p className="text-xs font-medium text-foreground">
                    📅 Data: {expiringResults.date} | {expiringResults.dry_run ? "🔍 Pré-visualização" : "✅ Enfileirado"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {expiringResults.total_subs} assinatura(s) • {expiringResults.total_users || expiringResults.results?.length} cliente(s)
                    {expiringResults.queued != null && ` • ${expiringResults.queued} enfileirado(s)`}
                    {expiringResults.no_phone != null && Number(expiringResults.no_phone) > 0 && ` • ${expiringResults.no_phone} sem telefone`}
                  </p>
                </div>

                {expiringResults.results?.length > 0 ? (
                  <div className="space-y-2">
                    {expiringResults.results.map((r: any, i: number) => (
                      <div key={i} className="rounded-lg border border-border/40 p-2.5 space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-foreground flex items-center gap-1.5">
                            {r.success !== false ? <CheckCircle className="size-3.5 text-green-400" /> : <XCircle className="size-3.5 text-red-400" />}
                            {r.name}
                          </span>
                          <span className="text-[10px] text-muted-foreground">{r.phone || "sem telefone"}</span>
                        </div>
                        {r.message_preview && (
                          <p className="text-[11px] text-muted-foreground whitespace-pre-wrap bg-muted/30 rounded p-2 max-h-20 overflow-y-auto">
                            {r.message_preview}
                          </p>
                        )}
                        {r.error && <p className="text-[10px] text-red-400">{r.error}</p>}
                      </div>
                    ))}
                  </div>
                ) : !expiringResults.dry_run ? null : (
                  <div className="text-center py-4">
                    <AlertTriangle className="size-8 mx-auto text-muted-foreground mb-2" />
                    <p className="text-xs text-muted-foreground">{expiringResults.message || "Nenhum cliente para notificar"}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
