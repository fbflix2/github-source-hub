import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";

type Alert = { phone: string; contact_name: string | null; lia_summary: string; lia_routed_at: string };

export function LiaTriagePopup() {
  const nav = useNavigate(), qc = useQueryClient();
  const [dismissed, setDismissed] = useState<string[]>([]);
  const { data: operator } = useQuery({
    queryKey: ["lia-operator"],
    queryFn: async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return null;
      const { data, error } = await supabase.from("profiles").select("department_id").eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      return { id: user.id, department: data?.department_id };
    },
    retry: false,
  });
  const key = ["lia-routed", operator?.id, operator?.department];
  const { data: alerts = [] } = useQuery({
    queryKey: key,
    enabled: !!operator?.id && !!operator.department,
    queryFn: async () => {
      const { data, error } = await supabase.from("whatsapp_conversations")
        .select("phone,contact_name,lia_summary,lia_routed_at" as any)
        .eq("department_id", operator!.department!)
        .is("assigned_to", null).eq("status","open").eq("crm_transfer_pending",true)
        .eq("lia_routed_department_id" as any, operator!.department!).not("lia_routed_at" as any,"is",null).order("lia_routed_at",{ ascending: false }).limit(30);
      if (error) throw error;
      return (data ?? []) as unknown as Alert[];
    },
    refetchInterval: () => document.visibilityState === "visible" ? 30000 : false,
    refetchOnWindowFocus: true,
    retry: false,
  });
  useEffect(() => {
    if (!operator?.id || !operator.department) return;
    try { setDismissed(JSON.parse(sessionStorage.getItem("lia-seen-"+operator.id) || "[]")); } catch { setDismissed([]); }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase.channel("lia-triage-"+operator.id)
      .on("postgres_changes", { event:"UPDATE", schema:"public", table:"whatsapp_conversations", filter:"department_id=eq."+operator.department }, () => {
        clearTimeout(timer); timer=setTimeout(() => qc.invalidateQueries({queryKey:["lia-routed",operator.id]}), 4000);
      }).subscribe();
    return () => { clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [operator?.id,operator?.department,qc]);
  const alert = alerts.find(a => !dismissed.includes(a.phone+":"+a.lia_routed_at));
  if (!alert || !operator?.department) return null;
  const dismiss = () => {
    const next = [...dismissed, alert.phone+":"+alert.lia_routed_at].slice(-250);
    setDismissed(next);
    try { sessionStorage.setItem("lia-seen-"+operator.id,JSON.stringify(next)); } catch { /* local session fallback */ }
  };
  return <aside role="status" className="fixed bottom-24 left-4 z-[80] w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-primary/40 bg-background text-foreground p-4 shadow-xl md:bottom-6 md:left-64">
    <p className="font-semibold">Lia encaminhou um atendimento</p>
    <p className="mt-1 text-sm">{alert.contact_name || "Novo contato"}</p>
    <p className="mt-1 text-sm text-muted-foreground">{alert.lia_summary}</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <Button size="sm" onClick={() => { dismiss(); nav("/admin/whatsapp-crm",{ state:{safeBMReplyPhone:alert.phone} }); }}>Abrir conversa</Button>
      <Button size="sm" variant="outline" onClick={dismiss}>Marcar como visto</Button>
    </div>
  </aside>;
}
