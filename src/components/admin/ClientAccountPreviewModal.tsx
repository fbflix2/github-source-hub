import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { Loader2, ShieldCheck } from "lucide-react";

interface Preview {
  target_user_id: string;
  profile: { full_name: string; created_at: string; status: string; balance: number | null };
  subscriptions: { id: string; name: string; type: string; status: string; start_date: string | null; end_date: string | null }[];
  total: number;
  active: number;
  page: number;
  page_size: number;
}
const date = (value: string | null) => value ? new Date(value).toLocaleDateString("pt-BR") : "—";
const labels: Record<string, string> = {
  active: "Ativa", cancelled: "Cancelada", expired: "Expirada", blocked: "Bloqueado",
  inactive: "Inativo", unknown: "Sem perfil", migrated: "Migrada",
};

export default function ClientAccountPreviewModal({ targetUserId, onClose }: { targetUserId: string | null; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!targetUserId) return;
    let mounted = true;
    setLoading(true);
    setPreview(null);
    setMessage(null);
    void (async () => {
      try {
        const { data, error } = await supabase.functions.invoke<Preview>("impersonate-user", {
          body: { action: "preview", target_user_id: targetUserId, page },
        });
        if (!mounted) return;
        if (error || !data || data.target_user_id !== targetUserId || data.page !== page) {
          setMessage("Não foi possível validar os dados deste cliente. Nenhuma informação foi exibida.");
          return;
        }
        setPreview(data);
      } catch {
        if (mounted) setMessage("Consulta indisponível. Tente novamente.");
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [targetUserId, page]);

  // Never render a previous customer's response while the next lookup is pending.
  const current = preview?.target_user_id === targetUserId && preview.page === page ? preview : null;
  return (
    <Dialog open={!!targetUserId} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="size-5" /> Consulta de cliente</DialogTitle>
          <DialogDescription>Somente leitura. Sua sessão atual não é alterada e a conta do cliente não é desbloqueada.</DialogDescription>
        </DialogHeader>
        {loading || (!current && !message) ? <div className="flex justify-center py-12"><Loader2 className="size-6 animate-spin" /></div>
          : message ? <div role="alert" className="rounded border border-amber-500/30 p-4 text-sm text-amber-500">{message}</div>
          : current && <>
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
              <div className="text-xs font-semibold uppercase text-amber-500">Visualizando cliente selecionado</div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold break-all">{current.profile.full_name}</h2>
                  <p className="text-xs text-muted-foreground break-all">ID: {current.target_user_id}</p>
                  <p className="text-xs text-muted-foreground">Cadastro: {date(current.profile.created_at)}</p>
                </div>
                <Badge variant="outline">{labels[current.profile.status] || current.profile.status}</Badge>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {current.profile.balance !== null && <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Saldo do cliente</p>
                <strong>{current.profile.balance.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong>
              </div>}
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Registros de assinatura</p>
                <strong>{current.total}</strong>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Status ativo no banco</p>
                <strong>{current.active}</strong>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">Contagem de assinaturas cadastradas; uma assinatura pode conter vários proxies. As credenciais dos serviços não são exibidas nesta consulta.</p>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50"><tr>
                  <th className="text-left p-2">Assinatura</th><th className="text-left p-2">Tipo</th><th className="text-left p-2">Status</th><th className="text-left p-2">Início</th><th className="text-left p-2">Vencimento</th>
                </tr></thead>
                <tbody>
                  {current.subscriptions.map(sub => <tr key={sub.id} className="border-t">
                    <td className="p-2">{sub.name}</td><td className="p-2">{sub.type}</td>
                    <td className="p-2">{labels[sub.status] || sub.status}</td>
                    <td className="p-2 whitespace-nowrap">{date(sub.start_date)}</td><td className="p-2 whitespace-nowrap">{date(sub.end_date)}</td>
                  </tr>)}
                  {!current.subscriptions.length && <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">Nenhuma assinatura vinculada a este cliente.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between items-center gap-2">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(p => Math.max(0, p - 1))}>Anterior</Button>
              <span className="text-xs text-muted-foreground">Página {page + 1} de {Math.max(1, Math.ceil(current.total / current.page_size))}</span>
              <Button variant="outline" size="sm" disabled={(page + 1) * current.page_size >= current.total} onClick={() => setPage(p => p + 1)}>Próxima</Button>
            </div>
          </>}
      </DialogContent>
    </Dialog>
  );
}
