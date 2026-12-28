import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MessageCircle, Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { storedWhatsappPhone, WHATSAPP_EXAMPLE } from "@/lib/whatsapp-phone";

interface WhatsAppRequiredPopupProps {
  open: boolean;
  onClose: () => void;
  onSaved: (phone: string) => void;
  userId: string;
}

export function WhatsAppRequiredPopup({ open, onClose, onSaved, userId }: WhatsAppRequiredPopupProps) {
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  const canonical = storedWhatsappPhone(phone);
  const isValid = canonical !== null;

  const handleSave = async () => {
    if (!canonical) {
      toast.error("Informe um número válido com DDD ou +DDI");
      return;
    }
    setSaving(true);
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ phone: canonical })
        .eq("user_id", userId);

      if (error) throw error;

      toast.success("WhatsApp salvo com sucesso!");
      onSaved(canonical);
    } catch {
      toast.error("Erro ao salvar. Tente novamente.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-3 mb-1">
            <div className="w-10 h-10 rounded-full bg-green-500/20 flex items-center justify-center">
              <MessageCircle className="w-5 h-5 text-green-500" />
            </div>
            <DialogTitle className="text-lg">Informe seu WhatsApp</DialogTitle>
          </div>
          <DialogDescription className="text-muted-foreground text-sm">
            Para finalizar sua compra, precisamos do seu número de WhatsApp. Ele será usado para envio de informações importantes sobre seu pedido.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          <div className="space-y-2">
            <Label htmlFor="whatsapp-phone">WhatsApp (DDD ou DDI)</Label>
            <Input
              id="whatsapp-phone"
              type="tel"
              placeholder={WHATSAPP_EXAMPLE}
              maxLength={32}
              autoComplete="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="text-base"
              autoFocus
            />
            <p className="text-xs text-muted-foreground">Brasil: informe DDD e número. Outros países: digite + e o código do país, por exemplo +351 (Portugal).</p>
          </div>

          <Button
            onClick={handleSave}
            disabled={!isValid || saving}
            className="w-full bg-green-600 hover:bg-green-700 text-white"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <MessageCircle className="w-4 h-4 mr-2" />}
            Salvar e continuar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
