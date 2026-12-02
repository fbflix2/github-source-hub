import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FileText, Check, Copy, ExternalLink, Loader2, X, Bell, Link2Off } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface PageRequest {
  id: string;
  order_item_id: string;
  order_code: string;
  user_id: string;
  client_name: string | null;
  product_name: string;
  profile_links: string[];
  all_on_one_profile: boolean;
  quantity: number;
  status: string;
  created_at: string;
}

export function PageRequestNotification() {
  const [requests, setRequests] = useState<PageRequest[]>([]);
  const [open, setOpen] = useState(false);
  const [selectedRequest, setSelectedRequest] = useState<PageRequest | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [flagging, setFlagging] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [clientEmails, setClientEmails] = useState<Record<string, string>>({});
  const [pageNames, setPageNames] = useState<Record<string, string>>({});
  const { toast } = useToast();

  const fetchRequests = useCallback(async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;

      const { data, error } = await supabase
        .from("page_requests")
        .select("*")
        .eq("status", "pending")
        .order("created_at", { ascending: false });
      if (error) {
        console.error("Error fetching page_requests:", error);
        return;
      }
      if (data) setRequests(data as unknown as PageRequest[]);
    } catch (err) {
      console.error("Error fetching page_requests:", err);
    }
  }, []);

  // Initial fetch + polling fallback (realtime handles instant updates;
  // this safety net runs every 60s and pauses when the tab is hidden)
  useEffect(() => {
    fetchRequests();
    const interval = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      fetchRequests();
    }, 60000);
    return () => clearInterval(interval);
  }, [fetchRequests]);

  // Real-time subscription
  useEffect(() => {
    const channel = supabase
      .channel("page-requests-admin")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "page_requests" },
        (payload) => {
          const newReq = payload.new as unknown as PageRequest;
          setRequests(prev => [newReq, ...prev]);
          // Auto-open the modal with the new request
          setSelectedRequest(newReq);
          setOpen(true);
          // Play sound
          try {
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.type = "sine";
            osc.frequency.setValueAtTime(880, ctx.currentTime);
            osc.frequency.setValueAtTime(1100, ctx.currentTime + 0.1);
            gain.gain.setValueAtTime(0.15, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
            osc.start(ctx.currentTime);
            osc.stop(ctx.currentTime + 0.3);
            osc.onended = () => ctx.close();
          } catch {}
        }
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "page_requests" },
        () => fetchRequests()
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [fetchRequests]);

  // Fetch email for selected request
  useEffect(() => {
    if (!selectedRequest) return;
    const userId = selectedRequest.user_id;
    if (clientEmails[userId]) return;
    (async () => {
      try {
        const { data } = await supabase.functions.invoke("list-user-emails", {
          body: { user_ids: [userId] },
        });
        if (data?.emails) {
          setClientEmails(prev => ({ ...prev, ...data.emails }));
        }
      } catch {}
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRequest?.user_id]);

  const handleConfirm = async (req: PageRequest) => {
    const pageName = pageNames[req.id]?.trim();
    if (!pageName) {
      toast({ title: "Informe o nome da página enviada", variant: "destructive" });
      return;
    }
    setConfirming(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      await supabase
        .from("page_requests")
        .update({
          status: "confirmed",
          confirmed_at: new Date().toISOString(),
          confirmed_by: user?.id || null,
        })
        .eq("id", req.id);

      // Update delivery_data on order_item with page name
      const { data: item } = await supabase
        .from("order_items")
        .select("delivery_data")
        .eq("id", req.order_item_id)
        .single();

      if (item) {
        await supabase
          .from("order_items")
          .update({
            delivery_data: {
              ...(item.delivery_data as any || {}),
              pageConfirmedAt: new Date().toISOString(),
              pageName: pageName,
            },
          })
          .eq("id", req.order_item_id);
      }

      // WhatsApp notification to the client (fire & forget)
      try {
        const { data: profile } = await supabase
          .from("profiles")
          .select("phone, full_name")
          .eq("user_id", req.user_id)
          .maybeSingle();

        const phone = (profile as any)?.phone as string | undefined;
        if (phone) {
          const firstName = ((req.client_name || (profile as any)?.full_name || "") as string)
            .trim()
            .split(" ")[0] || "cliente";
          const perfis = (req.profile_links || []).filter(Boolean);
          const perfilLinha = perfis.length
            ? perfis.map((l) => `• ${l}`).join("\n")
            : "—";

          const message =
            `Olá, ${firstName}! 👋\n\n` +
            `Acabamos de enviar sua página para o perfil:\n${perfilLinha}\n\n` +
            `📄 *Página enviada:* ${pageName}\n` +
            `🧾 *Pedido:* ${req.order_code}\n\n` +
            `Qualquer dúvida é só chamar por aqui. Obrigado pela preferência! 🚀`;

          supabase.functions.invoke("wapi-send", {
            body: {
              action: "send-text",
              phone,
              message,
              user_id: req.user_id,
              event_key: "page_delivered",
              metadata: {
                order_code: req.order_code,
                order_item_id: req.order_item_id,
                page_name: pageName,
              },
            },
          }).catch(() => {});
        }
      } catch {}

      toast({ title: "Página confirmada!", description: `Pedido ${req.order_code} — Página: ${pageName}` });
      setRequests(prev => prev.filter(r => r.id !== req.id));
      setSelectedRequest(null);
      setOpen(false);
    } catch (err) {
      toast({ title: "Erro ao confirmar", variant: "destructive" });
    } finally {
      setConfirming(false);
    }
  };

  const handleInvalidLink = async (req: PageRequest) => {
    setFlagging(req.id);
    try {
      await supabase
        .from("page_requests")
        .update({ status: "invalid_link" })
        .eq("id", req.id);

      const { data: item } = await supabase
        .from("order_items")
        .select("delivery_data")
        .eq("id", req.order_item_id)
        .single();

      if (item) {
        const dd: any = { ...((item.delivery_data as any) || {}) };
        delete dd.pageRequestedAt;
        await supabase
          .from("order_items")
          .update({
            delivery_data: {
              ...dd,
              pageLinkInvalid: true,
              pageLinkInvalidAt: new Date().toISOString(),
              pageLinkInvalidReason:
                "O link do perfil informado está incorreto ou inacessível. Por favor, confira e envie o link correto para recebermos sua página.",
            },
          })
          .eq("id", req.order_item_id);
      }

      await supabase.from("notifications").insert({
        user_id: req.user_id,
        title: "⚠️ Link do perfil inválido",
        message: `O link enviado para receber a página "${req.product_name}" está incorreto. Acesse o pedido e informe o link correto do seu perfil.`,
        type: "warning",
        global: false,
      });

      // Also notify via WhatsApp when the client's phone is available.
      // Await the provider response so an in-app notification is not mistaken for WhatsApp delivery.
      let whatsappSent = false;
      try {
        const { data: profile, error: profileError } = await supabase
          .from("profiles")
          .select("phone, full_name")
          .eq("user_id", req.user_id)
          .maybeSingle();
        if (profileError) throw profileError;
        const phone = (profile as any)?.phone as string | undefined;
        if (phone) {
          const firstName = ((req.client_name || (profile as any)?.full_name || "") as string)
            .trim().split(" ")[0] || "cliente";
          const message =
            `Olá, ${firstName}! 👋\\n\\n` +
            `⚠️ Identificamos que o link do perfil enviado para receber sua página está incorreto ou inacessível.\\n\\n` +
            `📄 *Produto:* ${req.product_name}\\n` +
            `🧾 *Pedido:* ${req.order_code}\\n\\n` +
            `Por favor, acesse seu pedido na FBFLIX e atualize o link do perfil do Facebook para que possamos prosseguir com a entrega da página.\\n\\n` +
            `Assim que corrigir, poderemos continuar o atendimento. Obrigado!`;
          const { data: waResult, error: waError } = await supabase.functions.invoke("wapi-send", {
            body: {
              action: "send-text",
              phone,
              message,
              user_id: req.user_id,
              event_key: "page_invalid_profile_link",
              metadata: { order_code: req.order_code, order_item_id: req.order_item_id },
            },
          });
          if (waError) throw waError;
          whatsappSent = waResult?.success === true || waResult?.sent === true;
        }
      } catch (waError) {
        console.error("Failed to notify invalid page profile link via WhatsApp:", waError);
      }

      toast({
        title: whatsappSent ? "Cliente notificado por WhatsApp e na plataforma" : "Notificação interna enviada",
        description: whatsappSent
          ? "O cliente recebeu a solicitação de correção pelo WhatsApp."
          : "A solicitação de correção foi registrada na plataforma; envio pelo WhatsApp não confirmado.",
      });
      setRequests(prev => prev.filter(r => r.id !== req.id));
      setSelectedRequest(null);
    } catch {
      toast({ title: "Erro ao notificar cliente", variant: "destructive" });
    } finally {
      setFlagging(null);
    }
  };

  const copyLink = (link: string, key: string) => {
    navigator.clipboard.writeText(link);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  };

  const formatDate = (d: string) =>
    new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  if (requests.length === 0) return null;

  return (
    <>
      {/* Floating badge */}
      <button
        onClick={() => { setOpen(true); setSelectedRequest(requests[0] || null); }}
        className="fixed bottom-6 right-6 z-50 flex items-center gap-2 px-4 py-3 rounded-xl bg-primary text-primary-foreground font-bold shadow-lg shadow-primary/30 hover:scale-105 transition-transform animate-pulse"
      >
        <Bell className="size-5" />
        <span>{requests.length} Solicitação{requests.length > 1 ? "ões" : ""} de Página</span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-2xl max-h-[85vh] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="size-5 text-primary" />
              Solicitações de Página ({requests.length})
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 min-w-0">
            {requests.map((req) => {
              const isSelected = selectedRequest?.id === req.id;
              const email = clientEmails[req.user_id] || "";
              return (
                <div
                  key={req.id}
                  className={`rounded-lg border p-3 cursor-pointer transition-colors min-w-0 ${
                    isSelected ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
                  }`}
                  onClick={() => setSelectedRequest(req)}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-primary">{req.order_code}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-muted-foreground">{formatDate(req.created_at)}</span>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleInvalidLink(req); }}
                        disabled={flagging === req.id}
                        title="Link do perfil inválido — pedir correção ao cliente"
                        className="p-1.5 rounded-md border border-destructive/40 text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50"
                      >
                        {flagging === req.id ? <Loader2 className="size-3.5 animate-spin" /> : <Link2Off className="size-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground w-16 shrink-0">Cliente:</span>
                      <span className="font-medium text-foreground">{req.client_name || "Sem nome"}</span>
                    </div>
                    {email && (
                      <div className="flex items-center gap-2">
                        <span className="text-muted-foreground w-16 shrink-0">Email:</span>
                        <span className="text-foreground break-all">{email}</span>
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground w-16 shrink-0">Produto:</span>
                        <span className="text-foreground break-words">{req.product_name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground w-16 shrink-0">Qtd:</span>
                      <span className="text-foreground">{req.quantity} página{req.quantity > 1 ? "s" : ""}</span>
                    </div>
                    {req.all_on_one_profile && (
                      <span className="text-[10px] text-yellow-400 font-medium">⚠ Todas em um único perfil</span>
                    )}
                  </div>

                  {/* Profile Links */}
                  <div className="mt-2 pt-2 border-t border-border space-y-1.5">
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold">
                      Links do Perfil
                    </span>
                    {req.profile_links.map((link, i) => (
                      <div key={i} className="flex items-center gap-1 min-w-0">
                        <span className="text-[10px] text-muted-foreground w-20 shrink-0">
                          {req.profile_links.length > 1 ? `Página ${i + 1}:` : "Perfil:"}
                        </span>
                        <code className="flex-1 min-w-0 bg-muted/50 px-2 py-1 rounded text-[11px] font-mono text-foreground truncate">
                          {link}
                        </code>
                        <button
                          onClick={(e) => { e.stopPropagation(); copyLink(link, `${req.id}-${i}`); }}
                          className="p-1 rounded hover:bg-muted transition-colors"
                          title="Copiar link"
                        >
                          {copied === `${req.id}-${i}` ? <Check className="size-3 text-green-400" /> : <Copy className="size-3 text-muted-foreground" />}
                        </button>
                        <a
                          href={link}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="p-1 rounded hover:bg-muted transition-colors"
                          title="Abrir link"
                        >
                          <ExternalLink className="size-3 text-muted-foreground" />
                        </a>
                      </div>
                    ))}
                  </div>

                  {/* Page Name Input */}
                  <div className="mt-2 pt-2 border-t border-border">
                    <label className="text-[10px] uppercase tracking-wider text-muted-foreground font-bold mb-1 block">
                      Nome da Página Enviada *
                    </label>
                    <input
                      type="text"
                      placeholder="Ex: Página Loja do João"
                      value={pageNames[req.id] || ""}
                      onChange={(e) => setPageNames(prev => ({ ...prev, [req.id]: e.target.value }))}
                      onClick={(e) => e.stopPropagation()}
                      className="w-full px-3 py-2 rounded-md bg-muted/50 border border-border text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>

                  {/* Confirm Button */}
                  <Button
                    onClick={(e) => { e.stopPropagation(); handleConfirm(req); }}
                    disabled={confirming || !pageNames[req.id]?.trim()}
                    className="w-full mt-3"
                    size="sm"
                  >
                    {confirming && selectedRequest?.id === req.id ? (
                      <Loader2 className="size-4 animate-spin mr-1" />
                    ) : (
                      <Check className="size-4 mr-1" />
                    )}
                    Confirmar Envio da Página
                  </Button>
                </div>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
