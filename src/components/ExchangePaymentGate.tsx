import { useState, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

interface PendingPayment {
  amount: number;
  original_product: string;
  created_at: string;
  ready?: boolean;
}

// Also used for locked sibling items
export type ExchangeLockType = "pending_payment" | "locked";

interface Props {
  itemId: string;
  orderId: string;
  orderCode: string;
  pendingPayment: PendingPayment;
  lockType?: ExchangeLockType;
  onPaymentComplete: () => void;
}

export default function ExchangePaymentGate({ itemId, orderId, orderCode, pendingPayment, lockType = "pending_payment", onPaymentComplete }: Props) {
  const [balance, setBalance] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [pixData, setPixData] = useState<{ qr_code: string; qr_code_base64: string } | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [pixCopied, setPixCopied] = useState(false);
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    fetchBalance();
    return () => {
      if (pollingRef.current) clearInterval(pollingRef.current);
    };
  }, []);

  async function fetchBalance() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    const { data: profile } = await supabase
      .from("profiles")
      .select("balance")
      .eq("user_id", user.id)
      .single();
    setBalance(profile?.balance ?? 0);
  }

  // The server determines the price and performs one debit and one scoped unlock.
  async function settleExchange() {
    const {data,error}=await (supabase as any).rpc("asset_pay_exchange",{
      p_item_id:itemId,p_exchange_stamp:pendingPayment.created_at
    });
    if(error || !data?.success) throw new Error(error?.message || "Pagamento não confirmado");
    toast.success("Pagamento confirmado! Acesso liberado.");
    onPaymentComplete();
  }

  async function handlePayWithBalance() {
    setLoading(true);
    try { await settleExchange(); } catch(err:any) {
      toast.error(err.message || "Erro ao pagar");
    } finally { setLoading(false); }
  }

  async function handlePayWithPix() {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-pix-payment", {
        body: { amount: pendingPayment.amount },
      });

      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      setPixData({
        qr_code: data.qr_code,
        qr_code_base64: data.qr_code_base64,
      });
      setPaymentId(data.payment_id || null);

      // Start polling for payment confirmation
      if (data.payment_id) {
        pollingRef.current = setInterval(async () => {
          const { data: payment } = await supabase
            .from("payments")
            .select("status")
            .eq("id", data.payment_id)
            .single();

          if (payment?.status === "completed") {
            if (pollingRef.current) clearInterval(pollingRef.current);
            try { await settleExchange(); } catch(err:any) {
              await fetchBalance();
              setPixData(null);
              setPaymentId(null);
              toast.error("Recarga confirmada. Use o saldo para concluir a troca; se já pagou a diferença, fale com o suporte.");
            }
          }
        }, 5000);
      }
    } catch (err: any) {
      toast.error(err.message || "Erro ao gerar PIX");
    } finally {
      setLoading(false);
    }
  }

  const canPayWithBalance = balance !== null && balance >= pendingPayment.amount;

  return (
    <div className="rounded-xl border border-primary/30 bg-primary/5 p-5 space-y-4">
      <div className="text-center space-y-2">
        <span className="material-symbols-outlined text-primary text-[40px]">lock</span>
        <h3 className="text-base font-bold text-foreground">Pagamento Pendente</h3>
        <p className="text-sm text-muted-foreground">
          Seu item foi trocado com sucesso, mas há uma diferença de valor a ser paga antes de acessar as credenciais.
        </p>
      </div>

      <div className="rounded-lg bg-muted/50 border border-border p-3 text-center">
        <p className="text-xs text-muted-foreground">Valor da diferença</p>
        <p className="text-2xl font-black text-primary">
          R$ {pendingPayment.amount.toFixed(2).replace(".", ",")}
        </p>
        <p className="text-[10px] text-muted-foreground mt-1">
          Troca de "{pendingPayment.original_product}"
        </p>
      </div>

      {!pendingPayment.ready ? (
        <div className="text-center text-sm text-muted-foreground">Esta troca precisa ser conferida pelo suporte antes de um novo pagamento. Se você já pagou, não pague novamente.</div>
      ) : !pixData ? (
        <div className="space-y-2">
          {/* Pay with balance */}
          <Button
            onClick={handlePayWithBalance}
            disabled={loading || !canPayWithBalance}
            className="w-full"
            variant={canPayWithBalance ? "default" : "outline"}
          >
            {loading ? <Loader2 className="size-4 animate-spin mr-2" /> : (
              <span className="material-symbols-outlined text-[16px] mr-2">account_balance_wallet</span>
            )}
            Pagar com Saldo
            {balance !== null && (
              <span className="ml-2 text-xs opacity-70">
                (R$ {balance.toFixed(2).replace(".", ",")})
              </span>
            )}
          </Button>

          {!canPayWithBalance && balance !== null && (
            <p className="text-[10px] text-muted-foreground text-center">
              Saldo insuficiente. {pendingPayment.amount<1 ? "Recarregue a carteira (mínimo de R$ 1,00)." : "Use o PIX abaixo."}
            </p>
          )}

          {/* Pay with PIX */}
          <Button
            onClick={handlePayWithPix}
            disabled={loading || pendingPayment.amount<1}
            variant="outline"
            className="w-full"
          >
            {loading ? <Loader2 className="size-4 animate-spin mr-2" /> : (
              <span className="material-symbols-outlined text-[16px] mr-2">pix</span>
            )}
            Pagar via PIX
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground text-center font-medium">
            Escaneie o QR Code ou copie o código PIX abaixo:
          </p>

          {pixData.qr_code_base64 && (
            <div className="flex justify-center">
              <img
                src={pixData.qr_code_base64.startsWith('data:') ? pixData.qr_code_base64 : `data:image/png;base64,${pixData.qr_code_base64}`}
                alt="QR Code PIX"
                className="w-48 h-48 rounded-lg border border-border bg-white p-2 object-contain"
              />
            </div>
          )}

          <button
            onClick={() => {
              navigator.clipboard.writeText(pixData.qr_code);
              setPixCopied(true);
              toast.success("Código PIX copiado!");
              setTimeout(() => setPixCopied(false), 3000);
            }}
            className="w-full py-2.5 rounded-lg bg-muted/50 border border-border text-foreground font-semibold text-xs flex items-center justify-center gap-1.5 hover:bg-muted transition-colors"
          >
            <span className="material-symbols-outlined text-[14px]">
              {pixCopied ? "check" : "content_copy"}
            </span>
            {pixCopied ? "Copiado!" : "Copiar Copia e Cola"}
          </button>

          <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" />
            Aguardando confirmação do pagamento...
          </div>
        </div>
      )}
    </div>
  );
}
