import { useQuery } from "@tanstack/react-query";
import { Activity, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SystemHealthCard } from "@/components/admin/SystemHealthCard";
import { supabase } from "@/integrations/supabase/client";

type Health = { level: string; database_mb?: number; cron_logs_mb?: number; http_logs_mb?: number; db_size_bytes?: number; cron_log_bytes?: number; http_log_bytes?: number; last_cleanup_at?: string | null; last_alert_at?: string | null };
const size = (bytes?: number, mb?: number) => {
  const n = bytes == null ? mb : bytes / 1048576;
  return n == null || !Number.isFinite(Number(n)) ? "—" : Number(n) >= 1024 ? (Number(n) / 1024).toFixed(2) + " GB" : Number(n).toFixed(1) + " MB";
};
const date = (value?: string | null) => value ? new Date(value).toLocaleString("pt-BR") : "—";

export default function AdminSaudeSistema() {
  const health = useQuery({
    queryKey: ["admin-system-health"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_get_system_health");
      if (error) throw error;
      return data as unknown as Health;
    },
    staleTime: 60000, refetchInterval: 60000, refetchIntervalInBackground: false,
  });
  const events = useQuery({
    queryKey: ["admin-system-health-events"],
    queryFn: async () => {
      const { data, error } = await supabase.from("system_health_events").select("id,kind,level,details,created_at").order("created_at", { ascending: false }).limit(30);
      if (error) throw error;
      return data;
    },
    staleTime: 60000, refetchInterval: 60000, refetchIntervalInBackground: false,
  });
  const h = health.data;
  const status = health.isError ? ["Indisponível", "text-red-400"] : h?.level === "ok" ? ["Sistema Leve", "text-emerald-400"] : h?.level === "warning" ? ["Atenção", "text-amber-400"] : h?.level === "critical" ? ["Pesado", "text-red-400"] : ["Verificando", "text-muted-foreground"];
  return <div className="space-y-6">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><h1 className="text-3xl font-bold tracking-tight flex items-center gap-3"><Activity className="text-primary" /> Saúde do Sistema</h1><p className="text-muted-foreground mt-1">Acompanhe o armazenamento, as limpezas internas e os alertas do banco de dados.</p></div>
      <div className="flex items-center gap-3"><span className={`rounded-full border border-current px-3 py-1 text-sm font-semibold ${status[1]}`}>{status[0]}</span><Button variant="outline" disabled={health.isFetching || events.isFetching} onClick={() => { void health.refetch(); void events.refetch(); }}><RefreshCw className={`mr-2 size-4 ${health.isFetching || events.isFetching ? "animate-spin" : ""}`} /> Atualizar</Button></div>
    </header>
    <SystemHealthCard />
    <section className="glass-panel rounded-xl p-5 space-y-4">
      <h2 className="text-lg font-semibold">Detalhamento do banco</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {[["Tamanho total do banco", size(h?.db_size_bytes,h?.database_mb)], ["Logs de tarefas automáticas", size(h?.cron_log_bytes,h?.cron_logs_mb)], ["Respostas HTTP internas", size(h?.http_log_bytes,h?.http_logs_mb)], ["Última limpeza registrada", date(h?.last_cleanup_at)], ["Último alerta", date(h?.last_alert_at)]].map(([label,value]) => <div key={label} className="rounded-xl border border-white/10 bg-white/5 p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-2 text-xl font-bold">{health.isError ? "—" : value}</p></div>)}
      </div>
      <p className="text-xs text-muted-foreground">Atualização a cada 60 segundos enquanto a aba estiver visível. O tamanho dos logs não representa, isoladamente, o consumo de CPU ou disco.</p>
    </section>
    <section className="glass-panel rounded-xl p-5 space-y-4">
      <h2 className="text-lg font-semibold">Histórico de limpezas e alertas</h2>
      {events.isLoading ? <p>Carregando histórico…</p> : events.isError ? <p className="text-red-400">Não foi possível carregar o histórico. Verifique a conexão e as permissões.</p> : !events.data?.length ? <p className="text-muted-foreground">Nenhum evento disponível.</p> : <div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead className="text-muted-foreground"><tr><th className="p-3">Tipo</th><th className="p-3">Nível</th><th className="p-3">Detalhes</th><th className="p-3">Data</th></tr></thead><tbody>{events.data.map(e => <tr key={e.id} className="border-t border-white/10"><td className="p-3">{e.kind}</td><td className="p-3">{e.level}</td><td className="p-3 break-all whitespace-pre-wrap">{typeof e.details === "string" ? e.details : JSON.stringify(e.details, null, 2)}</td><td className="p-3 whitespace-nowrap">{date(e.created_at)}</td></tr>)}</tbody></table></div>}
    </section>
  </div>;
}
