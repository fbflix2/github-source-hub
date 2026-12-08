import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";

export function SafeBMPriceNotice() {
  const [uid, setUid] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user || cancelled) return;
      const { data, error } = await (supabase as any).from("safebm_price_notice_20261208").select("user_id").eq("user_id", user.id).is("acknowledged_at", null).maybeSingle();
      if (!cancelled && !error && data) setUid(user.id);
    }
    void load();
    return () => { cancelled = true; };
  }, []);
  async function acknowledge() {
    if (!uid || saving) return;
    setSaving(true);
    try {
      const { error } = await (supabase as any).from("safebm_price_notice_20261208").update({ acknowledged_at: new Date().toISOString() }).eq("user_id", uid).is("acknowledged_at", null);
      if (error) throw error;
      setUid(null);
    } catch {
      toast.error("Não foi possível registrar a confirmação. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }
  return <Dialog open={!!uid}>
    <DialogContent className="max-w-md" onEscapeKeyDown={e => e.preventDefault()} onPointerDownOutside={e => e.preventDefault()} onInteractOutside={e => e.preventDefault()} >
      <DialogHeader>
        <div className="mb-2 flex items-center justify-center"><ShieldCheck className="h-10 w-10 text-primary" /></div>
        <DialogTitle>SafeBM — encerramento do período beta</DialogTitle>
        <DialogDescription>O período beta do SafeBM foi concluído. Agradecemos por fazer parte dessa etapa!</DialogDescription>
      </DialogHeader>
      <div className="rounded-lg border bg-muted/50 p-4 text-center">
        <p className="text-sm text-muted-foreground">Novo valor mensal</p>
        <p className="text-3xl font-bold">R$ 39,90</p>
        <p className="text-sm text-muted-foreground">por BM protegida</p>
      </div>
      <p className="text-sm">O novo valor será aplicado na próxima renovação da sua assinatura. Os períodos já pagos não serão reajustados.</p>
      <DialogFooter><Button className="w-full" disabled={saving} onClick={acknowledge}>{saving ? "Salvando..." : "Entendi"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
