import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2, ArrowRightLeft } from "lucide-react";

const FBFLIX_ADMIN_ID = "51d84540-066d-4f6d-b06b-a4c6156474c3";
const ADMIN_DESTINATION = "__fbflix_admin__";

type Department = { id: string; name: string };
type Member = { user_id: string; full_name: string | null; department_id: string | null };

interface Props {
  open: boolean;
  onClose: () => void;
  kind: "ticket" | "whatsapp";
  ticketId?: string;
  conversationPhone?: string;
  currentAssignee?: string | null;
  currentDepartmentId?: string | null;
  onTransferred?: (toUserId: string | null, toDepartmentId: string | null) => void;
}

export function ConversationTransferModal({
  open,
  onClose,
  kind,
  ticketId,
  conversationPhone,
  currentAssignee,
  currentDepartmentId,
  onTransferred,
}: Props) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [adminAvailable,setAdminAvailable] = useState(false);
  const [toDepartmentId, setToDepartmentId] = useState<string>("__keep__");
  const [toUserId, setToUserId] = useState<string>("__keep__");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setToDepartmentId(currentDepartmentId ?? "__keep__");
    setToUserId(kind === "whatsapp" ? "__choose__" : currentAssignee ?? "__keep__");
    setNote("");
    setLoading(true);
    (async () => {
      const [{ data: deps }, { data: roles }] = await Promise.all([
        supabase.from("departments" as any).select("id, name").eq("active", true).order("sort_order"),
        supabase.from("user_roles").select("user_id,role").in("role", ["admin", "moderator"]),
      ]);
      const userIds = Array.from(new Set((roles ?? []).map((r: any) => r.user_id)));
      let profs: any[] = [];
      if (userIds.length > 0) {
        const { data } = await supabase
          .from("profiles")
          .select("user_id, full_name, department_id")
          .in("user_id", userIds);
        profs = data ?? [];
      }
      setDepartments((deps as any) ?? []);
      setMembers(profs);
      setAdminAvailable((roles ?? []).some((r:any) => r.user_id === FBFLIX_ADMIN_ID && r.role === "admin") && profs.some(p => p.user_id === FBFLIX_ADMIN_ID && !p.department_id));
      setLoading(false);
    })();
  }, [open, kind, currentAssignee, currentDepartmentId]);

  const finalDeptId = toDepartmentId === "__keep__" ? (currentDepartmentId ?? null) : (toDepartmentId === "__any__" || toDepartmentId === ADMIN_DESTINATION) ? null : toDepartmentId;
  const finalUserId = toUserId === "__keep__" ? (currentAssignee ?? null) : toUserId === "__none__" || toUserId === "__choose__" ? null : toUserId;
  const filteredByDept = kind === "whatsapp"
    ? members.filter(m => !!finalDeptId && m.department_id === finalDeptId)
    : toDepartmentId === "__keep__" || toDepartmentId === "__any__" ? members : members.filter(m => m.department_id === toDepartmentId);
  const filteredMembers = kind === "whatsapp" ? filteredByDept.filter(m => m.user_id !== currentAssignee || finalDeptId !== (currentDepartmentId ?? null)) : filteredByDept.length > 0 ? filteredByDept : members;
  const currentMember = members.find(m => m.user_id === currentAssignee);
  const currentDepartment = departments.find(d => d.id === currentDepartmentId);
  const sameDestination = finalUserId === (currentAssignee ?? null) && finalDeptId === (currentDepartmentId ?? null);
  const adminTarget = kind === "whatsapp" && toDepartmentId === ADMIN_DESTINATION && adminAvailable && finalUserId === FBFLIX_ADMIN_ID;
  const validDestination = kind !== "whatsapp" || (!sameDestination && (adminTarget || (!!finalDeptId && toUserId !== "__choose__" && (!finalUserId || filteredMembers.some(m => m.user_id === finalUserId)))));

  const handleSubmit = async () => {
    if (!validDestination || submitting || loading) return;
    setSubmitting(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Não autenticado");

      if (kind === "whatsapp") {
        if (!conversationPhone || (!finalDeptId && !adminTarget)) throw new Error("Selecione um destino válido");
        const { error } = await supabase.rpc("crm_wa_transfer" as any, { p_phone: conversationPhone, p_department: finalDeptId, p_user: finalUserId, p_note: note.trim(), p_expected_user: currentAssignee ?? null, p_expected_department: currentDepartmentId ?? null });
        if (error) throw error;
        toast.success("Atendimento transferido");
        onTransferred?.(finalUserId, finalDeptId);
        onClose();
        return;
      }
      // 1) Log the transfer
      const { error: logErr } = await supabase.from("conversation_transfers" as any).insert({
        kind,
        ticket_id: kind === "ticket" ? ticketId ?? null : null,
        conversation_phone: kind === "whatsapp" ? conversationPhone ?? null : null,
        from_user_id: currentAssignee ?? null,
        to_user_id: finalUserId,
        from_department_id: currentDepartmentId ?? null,
        to_department_id: finalDeptId,
        note: note.trim() || null,
        created_by: user.id,
      });
      if (logErr) throw logErr;

      // 2) Update the target record
      if (kind === "ticket" && ticketId) {
        const { error } = await supabase
          .from("tickets")
          .update({ assigned_to: finalUserId, department_id: finalDeptId } as any)
          .eq("id", ticketId);
        if (error) throw error;
      } else if (conversationPhone) {
        const { error } = await supabase
          .from("whatsapp_conversations")
          .update({ assigned_to: finalUserId, department_id: finalDeptId } as any)
          .eq("phone", conversationPhone);
        if (error) throw error;
      }

      toast.success("Atendimento transferido");
      onTransferred?.(finalUserId, finalDeptId);
      onClose();
    } catch (e: any) {
      toast.error("Erro: " + (e.message || e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="size-4 text-primary" />
            Transferir Atendimento
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            {kind === "whatsapp" && <div className="rounded-lg border bg-muted/30 p-3 text-xs space-y-1"><p className="text-muted-foreground">Responsável atual</p><p className="font-medium">{currentMember?.full_name || (currentAssignee ? "Atendente atribuído" : "Sem atendente")} {currentDepartment ? `| ${currentDepartment.name}` : ""}</p></div>}
            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Departamento</label>
              <Select value={toDepartmentId} onValueChange={(v) => { setToDepartmentId(v); setToUserId(v === ADMIN_DESTINATION ? FBFLIX_ADMIN_ID : kind === "whatsapp" ? "__choose__" : "__keep__"); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__keep__">Manter atual</SelectItem>
                  {kind !== "whatsapp" && <SelectItem value="__any__">Sem departamento</SelectItem>}
                  {kind === "whatsapp" && adminAvailable && <SelectItem value={ADMIN_DESTINATION}>Fabrício | Fbflix (Administrador)</SelectItem>}
                  {departments.map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-xs text-muted-foreground mb-1 block">{kind === "whatsapp" ? "Novo atendente" : "Atendente"}</label>
              <Select value={toUserId} onValueChange={setToUserId} disabled={toDepartmentId === ADMIN_DESTINATION}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {toDepartmentId === ADMIN_DESTINATION && <SelectItem value={FBFLIX_ADMIN_ID}>Fabrício | Fbflix</SelectItem>}
                  {kind === "whatsapp" ? <SelectItem value="__choose__" disabled>Selecione o destino</SelectItem> : <SelectItem value="__keep__">Manter atual</SelectItem>}
                  <SelectItem value="__none__" disabled={kind === "whatsapp" && !currentAssignee && finalDeptId === (currentDepartmentId ?? null)}>{kind === "whatsapp" ? "Fila do departamento (sem atendente)" : "Sem atribuição"}</SelectItem>
                  {filteredMembers.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {m.full_name || m.user_id.slice(0, 8)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {filteredMembers.length === 0 && toDepartmentId !== ADMIN_DESTINATION && toDepartmentId !== "__keep__" && toDepartmentId !== "__any__" && (
                <p className="text-[11px] text-amber-500 mt-1">
                  Nenhum outro atendente disponível neste departamento.
                </p>
              )}
            </div>

            <div>
              <label className="text-xs text-muted-foreground mb-1 block">Observação (opcional)</label>
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Motivo da transferência, contexto..."
                rows={3}
              />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancelar</Button>
          <Button onClick={handleSubmit} disabled={submitting || loading || !validDestination}>
            {submitting && <Loader2 className="size-4 animate-spin mr-1" />}
            Transferir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}