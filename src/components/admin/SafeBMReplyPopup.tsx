import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { useState } from "react";

type ReplyAlert = { alert_id: string; conversation_phone: string | null; contact_name: string | null };

export function SafeBMReplyPopup() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  const { data: user } = useQuery({
    queryKey: ["safebm-reply-operator"],
    queryFn: async () => (await supabase.auth.getUser()).data.user?.id ?? null,
    staleTime: 0,
  });
  const key = ["safebm-reply-alerts", user];
  const { data: alerts } = useQuery({
    queryKey: key,
    enabled: user === "8deff1ff-830d-4c61-92d2-35f2b2656779",
    queryFn: async () => {
      const { data,error } = await supabase.rpc("safebm_reply_inbox" as any, {});
      if (error) throw error;
      return (data ?? []) as unknown as ReplyAlert[];
    },
    refetchInterval: 15000,
    refetchOnWindowFocus: true,
    retry: false,
  });
  const alert = alerts?.[0];
  if (!alert || user !== "8deff1ff-830d-4c61-92d2-35f2b2656779") return null;
  async function dismiss() {
    setBusy(true);
    try {
      const { data,error } = await supabase.rpc("safebm_reply_inbox" as any, { p_ack: alert!.alert_id });
      if (error) throw error;
      qc.setQueryData(key, data ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside role="status" className="fixed bottom-24 right-4 z-[80] w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-4 text-foreground shadow-xl md:bottom-6">
      <p className="font-semibold">Resposta a um aviso do Safe BM</p>
      <p className="mt-1 text-sm text-muted-foreground">{alert.conversation_phone ? (alert.contact_name ? alert.contact_name + " respondeu no WhatsApp." : "Um cliente respondeu no WhatsApp.") : "A conversa está em outro atendimento ou ainda não está disponível."}</p>
      {failed && <p className="mt-1 text-sm text-destructive">Não foi possível marcar como visto. Tente novamente.</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {alert.conversation_phone && <Button size="sm" onClick={() => navigate("/admin/whatsapp-crm", { state: { safeBMReplyPhone: alert.conversation_phone } })}>Abrir conversa</Button>}
        <Button variant="outline" size="sm" disabled={busy} onClick={dismiss}>Marcar como visto</Button>
      </div>
    </aside>
  );
}
