import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Activity, Loader2, Sparkles, AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

interface SystemHealth {
  level: "ok" | "warning" | "critical";
  logs_mb: number;
  cron_logs_mb: number;
  http_logs_mb: number;
  database_mb: number;
  checked_at: string;
  last_cleanup_at: string | null;
  last_alert_at: string | null;
}

const levelConfig = {
  ok: { label: "Sistema leve", color: "text-emerald-400", bg: "bg-emerald-500/10", ring: "ring-emerald-500/30", Icon: CheckCircle2 },
  warning: { label: "Ficando pesado", color: "text-amber-400", bg: "bg-amber-500/10", ring: "ring-amber-500/30", Icon: AlertTriangle },
  critical: { label: "Sistema pesado", color: "text-red-400", bg: "bg-red-500/10", ring: "ring-red-500/30", Icon: AlertTriangle },
} as const;

const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export function SystemHealthCard() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-system-health"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("admin_get_system_health" as any);
      if (error) throw error;
      return data as unknown as SystemHealth;
    },
    staleTime: 60 * 1000,
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
  });

  const { data: canCleanup } = useQuery({
    queryKey: ["system-health-cleanup-permission"],
    queryFn: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return false;
      const { data, error } = await supabase.rpc("has_role", { _user_id: user.id, _role: "admin" });
      return !error && data === true;
    },
    staleTime: 0,
  });
  const cleanup = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("admin_run_system_cleanup" as any);
      if (error) throw error;
      return data as any;
    },
    onSuccess: (res) => {
      const freed = Math.max(0, Number(res?.before?.logs_mb || 0) - Number(res?.after?.logs_mb || 0));
      toast.success(`Limpeza concluída · ${freed.toFixed(1)} MB liberados`);
      qc.invalidateQueries({ queryKey: ["admin-system-health"] });
      qc.invalidateQueries({ queryKey: ["admin-system-health-events"] });
    },
    onError: (e: any) => toast.error("Falha na limpeza: " + (e?.message || "erro desconhecido")),
  });

  const cfg = levelConfig[data?.level || "ok"];

  return (
    <section className="bg-[rgba(20,20,20,0.6)] backdrop-blur-xl border border-white/[0.08] rounded-2xl p-6 md:p-8">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-primary/10 text-primary">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-white">Saúde do Sistema</h2>
            <p className="text-sm text-gray-400 max-w-xl">
              Limpa os registros internos acumulados que deixam a plataforma lenta. A verificação também roda sozinha a
              cada 6 horas e avisa os administradores quando o sistema estiver ficando pesado.
            </p>
          </div>
        </div>
        <Button
          onClick={() => { if (canCleanup && window.confirm("Executar a limpeza dos registros internos agora?")) cleanup.mutate(); }}
          disabled={cleanup.isPending || !canCleanup || !!error || !data}
          className="bg-primary hover:bg-red-700 text-white font-bold py-3 px-6 rounded-xl flex items-center gap-2 shadow-lg shadow-primary/20"
        >
          {cleanup.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <Sparkles className="w-5 h-5" />}
          Limpar sistema agora
        </Button>
      </div>

      <div className="mt-6">
        {isLoading ? (
          <div className="flex items-center gap-2 text-gray-400 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Verificando…
          </div>
        ) : error ? (
          <p className="text-sm text-red-400">Não foi possível verificar a saúde do sistema.</p>
        ) : data ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className={`rounded-xl p-4 ring-1 ${cfg.bg} ${cfg.ring}`}>
              <div className={`flex items-center gap-2 font-bold ${cfg.color}`}>
                <cfg.Icon className="w-4 h-4" /> {cfg.label}
              </div>
              <p className="text-xs text-gray-400 mt-1">Verificado {fmtDate(data.checked_at)}</p>
            </div>
            <div className="rounded-xl p-4 bg-white/[0.03] ring-1 ring-white/[0.06]">
              <p className="text-xs text-gray-400">Registros internos acumulados</p>
              <p className="text-2xl font-black text-white">{Number(data.logs_mb).toFixed(1)} MB</p>
            </div>
            <div className="rounded-xl p-4 bg-white/[0.03] ring-1 ring-white/[0.06]">
              <p className="text-xs text-gray-400">Tamanho total dos dados</p>
              <p className="text-2xl font-black text-white">{Number(data.database_mb).toFixed(0)} MB</p>
            </div>
            <div className="rounded-xl p-4 bg-white/[0.03] ring-1 ring-white/[0.06]">
              <p className="text-xs text-gray-400">Última limpeza</p>
              <p className="text-base font-bold text-white">{fmtDate(data.last_cleanup_at)}</p>
              <p className="text-xs text-gray-500 mt-1">Último alerta: {fmtDate(data.last_alert_at)}</p>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
