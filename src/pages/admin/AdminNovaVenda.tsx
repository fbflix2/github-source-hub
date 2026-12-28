import { whatsappE164 } from "@/lib/whatsapp-phone";
import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import {
  User,
   Calendar,
   Layers,
   Shield,
   ShoppingCart,
  DollarSign,
  Wallet,
  Trash2,
  Save,
  ChevronDown,
  Tag,
  Search,
  Plus,
  X,
  FileText,
  Package,
  Copy,
  QrCode,
  Loader2,
  CheckCircle,
  XCircle,
  Clock,
  MessageCircle
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

const paymentMethods = [
  { value: "", label: "Selecione..." },
  { value: "pix", label: "PIX" },
  { value: "saldo", label: "Saldo em Carteira" },
  { value: "dinheiro", label: "Dinheiro" },
  { value: "transferencia", label: "Transferência" },
  { value: "cortesia", label: "🎁 Cortesia (Grátis)" },
  { value: "outro", label: "Outro" },
];

const deliveryMethods = [
   { value: "manual", label: "Entrega Manual" },
   { value: "automatica", label: "Entrega Automática (Estoque)" },
   { value: "proxy", label: "Proxy" },
   { value: "assinatura", label: "Assinatura" },
];

interface SaleItem {
  id: string;
  name: string;
  quantity: number;
  price: number;
  productId: string | null;
  manualStockItemId?: string | null;
  manualStockItemName?: string | null;
  customName?: boolean;
  manualFiles?: { name: string; content: string }[];
  manualBmLink?: string;
}

export default function AdminNovaVenda() {
  const navigate = useNavigate();
  const [clientSearch, setClientSearch] = useState("");
  const [clients, setClients] = useState<any[]>([]);
  const [selectedClient, setSelectedClient] = useState<any>(null);
  const [showClientDropdown, setShowClientDropdown] = useState(false);
  const [saleDate, setSaleDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState("");
  const [deliveryMethod, setDeliveryMethod] = useState("manual");
  const [notes, setNotes] = useState("");
  const [items, setItems] = useState<SaleItem[]>([
    { id: crypto.randomUUID(), name: "", quantity: 1, price: 0, productId: null, manualStockItemId: null, manualStockItemName: null, customName: false },
  ]);
   const [products, setProducts] = useState<any[]>([]);
   const [ctPlans, setCtPlans] = useState<any[]>([]);
   const [saleType, setSaleType] = useState<"product" | "subscription">("product");
   const [selectedCtPlanId, setSelectedCtPlanId] = useState("");
   const [recurrenceDate, setRecurrenceDate] = useState(new Date(new Date().setMonth(new Date().getMonth() + 1)).toISOString().slice(0, 10));
   const [submitting, setSubmitting] = useState(false);

  // Stock item selection state
  const [stockItemModal, setStockItemModal] = useState<{ itemId: string; productId: string } | null>(null);
  const [stockSearch, setStockItemSearch] = useState("");
  const [stockItems, setStockItems] = useState<any[]>([]);
  const [loadingStock, setLoadingStock] = useState(false);
  
  // PIX generation state
  const [pixQrCode, setPixQrCode] = useState<string | null>(null);
  const [pixCopyPaste, setPixCopyPaste] = useState<string | null>(null);
  const [generatingPix, setGeneratingPix] = useState(false);
  const [pixGenerated, setPixGenerated] = useState(false);
  const [pixPaymentId, setPixPaymentId] = useState<string | null>(null);
  const [pixOrderId, setPixOrderId] = useState<string | null>(null);
  const [pixStatus, setPixStatus] = useState<string | null>(null);
  const [pollingPix, setPollingPix] = useState(false);
  const [pixShareLink, setPixShareLink] = useState<string | null>(null);

  // Load products for selection
   useEffect(() => {
     const loadData = async () => {
       const [productsRes, ctPlansRes] = await Promise.all([
         supabase
           .from("products")
           .select("id, name, price, external_id, icon_type")
           .eq("status", "active")
           .order("name"),
         supabase
           .from("ct_plans")
           .select("*")
           .eq("active", true)
           .order("price")
       ]);
       setProducts(productsRes.data || []);
       setCtPlans(ctPlansRes.data || []);
     };
     loadData();
   }, []);

  // Search clients
  useEffect(() => {
    if (clientSearch.length < 2) {
      setClients([]);
      return;
    }
    const timeout = setTimeout(async () => {
      const { data } = await supabase
        .from("profiles")
        .select("user_id, full_name, phone, cpf")
        .or(`full_name.ilike.%${clientSearch}%,phone.ilike.%${clientSearch}%,cpf.ilike.%${clientSearch}%`)
        .order("created_at", { ascending: false })
        .limit(20);
      setClients(data || []);
      setShowClientDropdown(true);
    }, 300);
    return () => clearTimeout(timeout);
  }, [clientSearch]);

  // Search stock items when modal is open
  useEffect(() => {
    if (!stockItemModal) {
      setStockItems([]);
      return;
    }

    const fetchStock = async () => {
      setLoadingStock(true);
      try {
        let query = supabase
          .from("stock_items")
          .select("id, name, identification, status, created_at, data")
          .eq("product_id", stockItemModal.productId)
          .eq("status", "revisado")
          .is("deleted_at", null)
          .order("created_at", { ascending: false });

        if (stockSearch.trim()) {
          query = query.or(`name.ilike.%${stockSearch}%,identification.ilike.%${stockSearch}%`);
        }

        const { data, error } = await query.limit(20);
        if (error) throw error;
        setStockItems(data || []);
      } catch (err) {
        console.error("Error fetching stock:", err);
      } finally {
        setLoadingStock(false);
      }
    };

    const timeout = setTimeout(fetchStock, 300);
    return () => clearTimeout(timeout);
  }, [stockItemModal, stockSearch]);

  // Poll for PIX payment status
  useEffect(() => {
    if (!pixPaymentId || pixStatus === "completed") return;
    setPollingPix(true);
    const interval = setInterval(async () => {
      const { data } = await supabase
        .from("payments")
        .select("status")
        .eq("id", pixPaymentId)
        .single();
      if (data?.status === "completed") {
        setPixStatus("completed");
        setPollingPix(false);
        clearInterval(interval);
        toast.success("Pagamento PIX confirmado! Venda registrada automaticamente.");
      } else if (data?.status === "failed" || data?.status === "expired") {
        setPixStatus(data.status);
        setPollingPix(false);
        clearInterval(interval);
        toast.error("Pagamento PIX " + (data.status === "failed" ? "recusado" : "expirado"));
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [pixPaymentId, pixStatus]);

  const totalValue = items.reduce((sum, item) => sum + item.quantity * item.price, 0);

  const addItem = () => {
    setItems((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name: "", quantity: 1, price: 0, productId: null, manualStockItemId: null, manualStockItemName: null, customName: false },
    ]);
  };

  const removeItem = (id: string) => {
    if (items.length <= 1) return;
    setItems((prev) => prev.filter((i) => i.id !== id));
  };

  const updateItem = (id: string, field: keyof SaleItem, value: any) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, [field]: value } : i))
    );
  };

  const selectProduct = (itemId: string, productId: string) => {
    const product = products.find((p) => p.id === productId);
    if (product) {
      setItems((prev) =>
        prev.map((i) =>
          i.id === itemId
            ? { ...i, productId: product.id, name: product.name, price: product.price, customName: false, manualStockItemId: null, manualStockItemName: null }
            : i
        )
      );
    }
  };

  const handleGeneratePix = async () => {
    if (!selectedClient) {
      toast.error("Selecione um cliente primeiro");
      return;
    }
    if (totalValue < 1) {
      toast.error("O valor mínimo para PIX é R$ 1,00");
      return;
    }
     if (saleType === "product" && items.some((i) => !i.name.trim() || !Number.isFinite(i.price) || i.price <= 0 || i.quantity < 1)) {
       const invalidIndex = items.findIndex(i => !i.name.trim() || !Number.isFinite(i.price) || i.price <= 0 || i.quantity < 1);
       const invalid = items[invalidIndex];
       const reason = !invalid.name.trim() ? "nome do produto vazio" : invalid.price <= 0 || !Number.isFinite(invalid.price) ? "preço unitário não informado" : "quantidade inválida";
       toast.error(`Item ${invalidIndex + 1}: ${reason}. Verifique em Itens da Venda.`);
       return;
     }
     if (saleType === "subscription" && !selectedCtPlanId) {
       toast.error("Selecione um plano de contingência");
       return;
     }

    setGeneratingPix(true);
    try {
      // 1. Create order with pending_payment status
      const code = generateCode();
      const subtotal = totalValue;

      const { data: order, error: orderError } = await supabase
        .from("orders")
        .insert({
          code,
          user_id: selectedClient.user_id,
          subtotal,
          total: subtotal,
          discount: 0,
          status: "pending_payment",
          payment_method: "pix",
        })
        .select("id")
        .single();

      if (orderError) throw orderError;

       // 2. Create order items
       let orderItemsData;
       if (saleType === "product") {
         orderItemsData = items.map((item) => ({
           order_id: order.id,
           name: item.name,
           price: item.price,
           quantity: item.quantity,
           product_id: item.productId || null,
           ...(deliveryMethod === "manual" && ((item.manualFiles?.length || 0) > 0 || item.manualBmLink?.trim()) ? {
             delivery_data: {
               _manual_delivery: true,
               manualFiles: item.manualFiles || [],
               ...(item.manualBmLink?.trim() ? { manualBmLink: item.manualBmLink.trim() } : {}),
             },
           } : {}),
           description: `${notes ? notes + " | " : ""}Entrega: ${deliveryMethods.find(d => d.value === deliveryMethod)?.label || deliveryMethod}`,
         }));
       } else {
         const plan = ctPlans.find(p => p.id === selectedCtPlanId);
         orderItemsData = [{
           order_id: order.id,
           name: `Assinatura Scale Pro — ${plan?.name}`,
           price: plan?.price || 0,
           quantity: 1,
           product_id: null,
           description: `${notes ? notes + " | " : ""}Plano: ${plan?.name} | Início Recorrência: ${recurrenceDate}`,
         }];
       }

      const { error: itemsError } = await supabase
        .from("order_items")
        .insert(orderItemsData);

      if (itemsError) throw itemsError;

      // 3. Generate PIX payment linked to the order
      const { data, error } = await supabase.functions.invoke("create-pix-payment", {
        body: { amount: subtotal, order_id: order.id },
      });

      if (error) throw new Error(error.message || "Erro ao gerar PIX");
      if (data?.error) throw new Error(data.error);

      const pixCode = data.qr_code || null;
      setPixCopyPaste(pixCode);
      
      // If we have a base64 or URL from the gateway, use it, otherwise use a fallback generator API
      const qrImage = data.qr_code_base64 || (pixCode ? `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(pixCode)}` : null);
      setPixQrCode(qrImage);
      
      setPixPaymentId(data.payment_id || null);
      setPixOrderId(order.id);
      setPixStatus("pending");
      setPixGenerated(true);

      // Create a public invoice link so admin can share payment URL with the client
      try {
        const productName = saleType === "subscription"
          ? `Assinatura Scale Pro — ${ctPlans.find(p => p.id === selectedCtPlanId)?.name || ""}`
          : (items[0]?.name || "Cobrança");
        const invoiceCode = `INV-${Date.now().toString(36).toUpperCase()}`;
        const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        const { data: authData } = await supabase.auth.getUser();
        const { data: inv, error: invErr } = await supabase
          .from("invoice_links" as any)
          .insert({
            code: invoiceCode,
            client_user_id: selectedClient.user_id,
            client_name: selectedClient.full_name || null,
            client_email: selectedClient.email || null,
            product_name: productName,
            amount: subtotal,
            reference_date: new Date().toISOString().split("T")[0],
            description: notes || null,
            status: "pending",
            payment_id: data.payment_id,
            mp_payment_id: data.openpix_charge_id || null,
            qr_code: data.qr_code || null,
            qr_code_base64: data.qr_code_base64 || null,
            expires_at: expiresAt,
            created_by: authData.user?.id,
          })
          .select("code")
          .single();
        // Determine origin for the link
        const origin = window.location.origin.includes("lovable") || window.location.origin.includes("supabase.co")
          ? "https://fbflix.com.br"
          : window.location.origin;

        if (!invErr && inv) {
          setPixShareLink(`${origin}/pagar/${(inv as any).code}`);
        } else {
          // Fallback to OpenPix payment link if custom invoice fails
          console.warn("Invoice link insert error, using gateway link:", invErr);
          setPixShareLink(data.payment_link || null);
          if (invErr) toast.error("Usando link de contingência: " + (invErr.message || ""));
        }
      } catch (e) {
        console.warn("Could not create share link:", e);
      }

      toast.success("Código PIX gerado! Aguardando pagamento...");
    } catch (err: any) {
      console.error(err);
      toast.error("Erro ao gerar PIX: " + (err.message || ""));
    } finally {
      setGeneratingPix(false);
    }
  };

  const handleCopyPix = () => {
    if (pixCopyPaste) {
      navigator.clipboard.writeText(pixCopyPaste);
      toast.success("Código PIX copiado!");
    }
  };

  const generateCode = () => {
    const now = new Date();
    return `VND-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedClient) {
      toast.error("Selecione um cliente");
      return;
    }
    if (!paymentMethod) {
      toast.error("Selecione o método de pagamento");
      return;
    }
     if (saleType === "product" && items.some((i) => !i.name.trim() || !Number.isFinite(i.price) || i.price <= 0 || i.quantity < 1)) {
       const invalidIndex = items.findIndex(i => !i.name.trim() || !Number.isFinite(i.price) || i.price <= 0 || i.quantity < 1);
       const invalid = items[invalidIndex];
       const reason = !invalid.name.trim() ? "nome do produto vazio" : invalid.price <= 0 || !Number.isFinite(invalid.price) ? "preço unitário não informado" : "quantidade inválida";
       toast.error(`Item ${invalidIndex + 1}: ${reason}. Verifique em Itens da Venda.`);
       return;
     }
     if (saleType === "subscription" && !selectedCtPlanId) {
       toast.error("Selecione um plano de contingência");
       return;
     }

    if (saleType === "product") {
      for (const item of items) {
        if (item.manualFiles?.some(file => file.content.length > 100000)) {
          toast.error("Cada TXT deve ter no máximo 100 KB."); return;
        }
        if (item.manualBmLink?.trim()) {
          try {
            const url = new URL(item.manualBmLink.trim());
            if (!["https:", "http:"].includes(url.protocol)) throw new Error("Protocolo inválido");
          } catch {
            toast.error(`Link de BM inválido no item: ${item.name}`); return;
          }
        }
      }
    }
    setSubmitting(true);

    const isCourtesy = paymentMethod === "cortesia";

    try {
      const code = generateCode();
      const subtotal = totalValue;

      // Create order — courtesy: total=0, discount=subtotal (tracks market value)
      const { data: order, error: orderError } = await supabase
        .from("orders")
        .insert({
          code,
          user_id: selectedClient.user_id,
          subtotal,
          total: isCourtesy ? 0 : subtotal,
          discount: isCourtesy ? subtotal : 0,
          status: "completed",
          payment_method: isCourtesy ? "courtesy" : paymentMethod,
        })
        .select("id")
        .single();

      if (orderError) throw orderError;

       // Create order items
       let orderItemsData;
       if (saleType === "product") {
         orderItemsData = items.map((item) => ({
           order_id: order.id,
           name: item.name,
           price: item.price,
           quantity: item.quantity,
           product_id: item.productId || null,
           description: `${isCourtesy ? "[Cortesia] " : ""}${notes ? notes + " | " : ""}Entrega: ${deliveryMethods.find(d => d.value === deliveryMethod)?.label || deliveryMethod}`,
         }));
       } else {
         const plan = ctPlans.find(p => p.id === selectedCtPlanId);
         orderItemsData = [{
           order_id: order.id,
           name: `Assinatura Scale Pro — ${plan?.name}`,
           price: plan?.price || 0,
           quantity: 1,
           product_id: null,
           description: `${isCourtesy ? "[Cortesia] " : ""}${notes ? notes + " | " : ""}Plano: ${plan?.name} | Início Recorrência: ${recurrenceDate}`,
         }];
       }

       const { data: insertedItems, error: itemsError } = await supabase
         .from("order_items")
         .insert(orderItemsData)
         .select("id, product_id, quantity");
       // Subscription specific logic
       if (saleType === "subscription" && selectedCtPlanId) {
         const plan = ctPlans.find(p => p.id === selectedCtPlanId);
         if (plan) {
           const { data: ctClient, error: ctError } = await supabase
             .from("ct_clients")
             .insert({
               user_id: selectedClient.user_id,
               plan_id: plan.id,
               monthly_value: plan.price,
               next_billing: recurrenceDate,
               status: "ativo",
               notes: notes || null,
             } as any)
             .select("id")
             .single();
 
           if (ctError) throw ctError;
 
           // Auto-create items based on plan
           const ctItems: any[] = [];
           for (let i = 0; i < plan.profiles_qty; i++) ctItems.push({ ct_client_id: ctClient.id, type: "perfil" });
           for (let i = 0; i < (plan.proxies_qty || 0); i++) ctItems.push({ ct_client_id: ctClient.id, type: "proxy" });
           for (let i = 0; i < (plan.bms_qty || 0); i++) ctItems.push({ ct_client_id: ctClient.id, type: "bm" });
           for (let i = 0; i < (plan.accounts_qty || 0); i++) ctItems.push({ ct_client_id: ctClient.id, type: "conta" });
           if (ctItems.length) await supabase.from("ct_items").insert(ctItems);
         }
       }
 

      if (itemsError) throw itemsError;

      // Link manual stock items whenever admin picked one (regardless of delivery method).
      // Also run automatic fulfill (RPC) only when delivery method is "automatica".
      const hasManualLinks = items.some(i => i.manualStockItemId);
      if ((deliveryMethod === "automatica" || hasManualLinks) && insertedItems) {
        let fulfillFailed = false;
        for (const oi of insertedItems) {
          if (!oi.product_id) continue;

          // Find if there's a manual stock item selected for this product
          const itemData = items.find(i => i.productId === oi.product_id);
          const manualStockId = itemData?.manualStockItemId;

          if (manualStockId) {
            // Manual assignment of stock item
            console.log(`[admin-sale] Assigning manual stock item ${manualStockId} to order item ${oi.id}`);
            const { data: result, error: assignErr } = await supabase
              .from("stock_items")
              .update({ 
                order_item_id: oi.id, 
                status: "vendido", 
                updated_at: new Date().toISOString() 
              })
              .eq("id", manualStockId)
              .select()
              .single();

            if (assignErr) {
              console.error("Manual assign error:", assignErr);
              fulfillFailed = true;
            } else {
              // Success manual assign
              const { data: userProfile } = await supabase
                 .from("profiles")
                 .select("lauth_email, lauth_enabled")
                 .eq("user_id", selectedClient.user_id)
                 .maybeSingle();
               
               if (userProfile?.lauth_enabled && userProfile?.lauth_email) {
                 const profileId = (result.data as any)?.idPerfil;
                 if (profileId) {
                   console.log(`[admin-sale] Triggering Lauth transfer for profile ${profileId}`);
                   supabase.functions.invoke('lauth-transfer', {
                     body: { profileId, email: userProfile.lauth_email, itemId: oi.id }
                   });
                 }
               }
            }
          } else if (deliveryMethod === "automatica") {
            // Standard automatic fulfillment
            const { data: result, error: fulfillErr } = await supabase.rpc("fulfill_order_item", {
              p_order_item_id: oi.id,
              p_product_id: oi.product_id,
            });
            if (fulfillErr) {
              console.error("Fulfill error:", fulfillErr);
              fulfillFailed = true;
            } else if (result && !(result as any).success) {
               console.error("Fulfill failed:", result);
               fulfillFailed = true;
             } else if (result && (result as any).success) {
               // Check for Lauth transfer
               const { data: userProfile } = await supabase
                 .from("profiles")
                 .select("lauth_email, lauth_enabled")
                 .eq("user_id", selectedClient.user_id)
                 .maybeSingle();
               
               if (userProfile?.lauth_enabled && userProfile?.lauth_email) {
                 const profileId = (result as any).data?.idPerfil;
                 if (profileId) {
                   console.log(`[admin-sale] Triggering Lauth transfer for profile ${profileId}`);
                   supabase.functions.invoke('lauth-transfer', {
                     body: { profileId, email: userProfile.lauth_email, itemId: oi.id }
                   });
                 }
               }
             }
          }
        }
        if (fulfillFailed) {
          // Mark as pending_fulfillment so admin knows to intervene
          await supabase.from("orders").update({ status: "pending_fulfillment" }).eq("id", order.id);
          toast.warning("Pedido criado, mas houve falha no fulfillment automático. Verifique o estoque.");
        }
      }

      // Auto-fulfill proxy when delivery method is "proxy" or "automatica" for proxy products
      if ((deliveryMethod === "proxy" || deliveryMethod === "automatica") && insertedItems) {
        for (const oi of insertedItems) {
          if (!oi.product_id) continue;
          const product = products.find((p: any) => p.id === oi.product_id);
          if (!product || product.icon_type !== "proxy") continue;

          try {
            if (product.external_id) {
              // ProxyBR fulfillment
              const { data: fulfillData, error: fulfillErr } = await supabase.functions.invoke("proxybr-api", {
                body: {
                  action: "admin-fulfill-proxybr",
                  order_item_id: oi.id,
                  user_id: selectedClient.user_id,
                  external_id: product.external_id,
                },
              });
              if (fulfillErr) throw fulfillErr;
              if (fulfillData?.error) throw new Error(fulfillData.error);
              console.log("[proxy-fulfill] ProxyBR fulfilled:", fulfillData);
            } else {
              // ProxyFbflix fulfillment
              const { data: fulfillData, error: fulfillErr } = await supabase.functions.invoke("proxyfbflix-api", {
                body: {
                  action: "admin-allocate-proxy",
                  target_user_id: selectedClient.user_id,
                  quantity: oi.quantity || 1,
                  product_id: oi.product_id,
                  order_id: order.id,
                },
              });
              if (fulfillErr) throw fulfillErr;
              if (fulfillData?.error) throw new Error(fulfillData.error);
              console.log("[proxy-fulfill] ProxyFbflix fulfilled:", fulfillData);
            }
          } catch (proxyErr: any) {
            console.error("[proxy-fulfill] Error:", proxyErr);
            toast.warning(`Pedido criado, mas falha ao alocar proxy: ${proxyErr.message}`);
          }
        }
      }

      // Register wallet transaction for client history (no balance impact for courtesy)
      const { data: profile } = await supabase
        .from("profiles")
        .select("balance")
        .eq("user_id", selectedClient.user_id)
        .single();

      const currentBalance = profile?.balance || 0;

      // If payment is from wallet balance, deduct it from profile
      if (!isCourtesy && paymentMethod === "saldo") {
        const newBalance = Number(currentBalance) - Number(subtotal);
        const { error: balErr } = await supabase
          .from("profiles")
          .update({ balance: newBalance })
          .eq("user_id", selectedClient.user_id);
        if (balErr) {
          console.error("Erro ao debitar saldo:", balErr);
          toast.warning("Venda registrada, mas falha ao debitar saldo. Verifique manualmente.");
        }
      }

      await supabase.from("wallet_transactions").insert({
        user_id: selectedClient.user_id,
        type: isCourtesy ? "info" : "debit",
        amount: isCourtesy ? 0 : -subtotal,
        title: isCourtesy
          ? `🎁 Cortesia — ${code} (valor: R$ ${subtotal.toFixed(2)})`
          : `Compra via ${paymentMethods.find(m => m.value === paymentMethod)?.label || paymentMethod} — ${code}`,
        reference_id: order.id,
        balance_after: !isCourtesy && paymentMethod === "saldo"
          ? Number(currentBalance) - Number(subtotal)
          : currentBalance,
      });

      toast.success(isCourtesy
        ? `🎁 Cortesia ${code} registrada! Valor estimado: R$ ${subtotal.toFixed(2)}`
        : `Venda ${code} registrada com sucesso!`
      );
      navigate("/admin/pedidos");
    } catch (err: any) {
      console.error(err);
      toast.error("Erro ao registrar venda: " + (err.message || ""));
    } finally {
      setSubmitting(false);
    }
  };

  const handleClear = () => {
    setSelectedClient(null);
    setClientSearch("");
    setSaleDate(new Date().toISOString().slice(0, 10));
    setPaymentMethod("");
    setDeliveryMethod("manual");
    setNotes("");
     setItems([{ id: crypto.randomUUID(), name: "", quantity: 1, price: 0, productId: null, manualStockItemId: null, manualStockItemName: null }]);
     setSaleType("product");
     setSelectedCtPlanId("");
     setRecurrenceDate(new Date(new Date().setMonth(new Date().getMonth() + 1)).toISOString().slice(0, 10));
    setPixQrCode(null);
    setPixCopyPaste(null);
    setPixGenerated(false);
    setPixPaymentId(null);
    setPixOrderId(null);
    setPixStatus(null);
    setPollingPix(false);
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-80px)] -mx-6 -mt-6 p-6 lg:p-12 gap-8 relative">
      {/* Background Effects */}
      <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden">
        <div className="absolute top-[-20%] left-[-10%] w-[600px] h-[600px] bg-primary/20 rounded-full blur-[120px] mix-blend-screen opacity-40" />
        <div className="absolute bottom-[-10%] right-[-5%] w-[500px] h-[500px] bg-primary/10 rounded-full blur-[100px] mix-blend-screen opacity-30" />
      </div>

      <div className="relative z-10 w-full max-w-4xl mx-auto flex flex-col gap-8">
        {/* Header */}
        <header className="flex flex-col gap-2">
          <div className="flex items-center gap-3 mb-2">
            <span className="px-2 py-1 rounded-md bg-white/5 border border-white/10 text-xs font-mono text-gray-400">AUDITORIA</span>
            <span className="h-px w-8 bg-white/10" />
            <span className="text-xs font-mono text-primary">NOVA VENDA</span>
          </div>
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-white leading-tight">
            Registrar Nova <span className="text-transparent bg-clip-text bg-gradient-to-r from-primary to-red-400">Venda Manual</span>
          </h1>
          <p className="text-gray-400 text-sm md:text-base font-light max-w-2xl">
            Lance uma venda manualmente para manter o histórico financeiro atualizado.
          </p>
        </header>

        {/* Form Card */}
        <div className="bg-white/[0.03] backdrop-blur-2xl border border-white/10 rounded-2xl p-6 md:p-10 relative overflow-hidden">
          <div className="absolute top-0 right-0 w-64 h-64 bg-gradient-to-br from-white/5 to-transparent rounded-bl-full pointer-events-none opacity-50" />

           <form className="flex flex-col gap-8 relative z-10" onSubmit={handleSubmit}>
             {/* Tipo de Venda */}
             <div className="flex p-1 bg-black/40 rounded-xl border border-white/5 self-start">
               <button
                 type="button"
                 onClick={() => setSaleType("product")}
                 className={`px-6 py-2 rounded-lg text-sm font-medium transition-all ${
                   saleType === "product"
                     ? "bg-primary text-white shadow-lg"
                     : "text-gray-400 hover:text-white"
                 }`}
               >
                 📦 Produtos / Proxies
               </button>
               <button
                 type="button"
                 onClick={() => {
                   setSaleType("subscription");
                   setDeliveryMethod("assinatura");
                 }}
                 className={`px-6 py-2 rounded-lg text-sm font-medium transition-all ${
                   saleType === "subscription"
                     ? "bg-primary text-white shadow-lg"
                     : "text-gray-400 hover:text-white"
                 }`}
               >
                 🛡️ Scale Pro
               </button>
             </div>
 
            {/* Cliente */}
            <div className="space-y-6">
              <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider flex items-center gap-2">
                <User className="size-5 text-primary" />
                Cliente
              </h2>

              <div className="relative">
                {selectedClient ? (
                  <div className="flex items-center gap-3 p-3 rounded-lg bg-white/5 border border-white/10">
                    <User className="size-5 text-primary" />
                    <div className="flex-1">
                      <p className="text-sm text-white font-medium">{selectedClient.full_name || "Sem nome"}</p>
                      <p className="text-xs text-gray-400">{selectedClient.phone || "Sem telefone"}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setSelectedClient(null); setClientSearch(""); }}
                      className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                ) : (
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Search className="size-5 text-gray-500" />
                    </div>
                    <input
                      type="text"
                      value={clientSearch}
                      onChange={(e) => setClientSearch(e.target.value)}
                      onFocus={() => clients.length > 0 && setShowClientDropdown(true)}
                      placeholder="Buscar cliente por nome, telefone ou CPF..."
                      className="w-full rounded-lg py-3 pl-10 pr-4 text-sm placeholder-gray-600 bg-black/20 border border-white/10 text-white focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all"
                    />
                    {showClientDropdown && clients.length > 0 && (
                      <div className="absolute top-full left-0 right-0 mt-1 bg-gray-900 border border-white/10 rounded-lg shadow-2xl z-50 max-h-48 overflow-y-auto">
                        {clients.map((c) => (
                          <button
                            key={c.user_id}
                            type="button"
                            onClick={() => {
                              setSelectedClient(c);
                              setClientSearch(c.full_name || "");
                              setShowClientDropdown(false);
                            }}
                            className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-white/5 text-left transition-colors"
                          >
                            <User className="size-4 text-gray-500" />
                            <div>
                              <p className="text-sm text-white">{c.full_name || "Sem nome"}</p>
                              <p className="text-xs text-gray-500">{c.phone || c.cpf || ""}</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Divider */}
            <div className="h-px w-full bg-white/5" />

             {/* Detalhes */}
            <div className="space-y-6">
              <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider flex items-center gap-2">
                <FileText className="size-5 text-primary" />
                Detalhes da Venda
              </h2>

               <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {/* Data */}
                <div className="space-y-2">
                  <label className="text-sm text-gray-400 font-medium ml-1">Data da Venda</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Calendar className="size-5 text-gray-500" />
                    </div>
                    <input
                      type="date"
                      value={saleDate}
                      onChange={(e) => setSaleDate(e.target.value)}
                      className="w-full rounded-lg py-3 pl-10 pr-4 text-sm bg-black/20 border border-white/10 text-gray-300 focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all [color-scheme:dark]"
                    />
                  </div>
                </div>

                 {/* Payment Method */}
                <div className="space-y-2">
                  <label className="text-sm text-gray-400 font-medium ml-1">Método de Pagamento</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Wallet className="size-5 text-gray-500" />
                    </div>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full rounded-lg py-3 pl-10 pr-10 text-sm appearance-none cursor-pointer bg-black/20 border border-white/10 text-white focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all"
                    >
                      {paymentMethods.map((m) => (
                        <option key={m.value} value={m.value} className="bg-gray-900">{m.label}</option>
                      ))}
                    </select>
                    <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                      <ChevronDown className="size-5 text-gray-500" />
                    </div>
                  </div>
                </div>
                 {/* Delivery Method */}
                <div className="space-y-2">
                  <label className="text-sm text-gray-400 font-medium ml-1">Forma de Entrega</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Package className="size-5 text-gray-500" />
                    </div>
                    <select
                      value={deliveryMethod}
                      onChange={(e) => setDeliveryMethod(e.target.value)}
                      className="w-full rounded-lg py-3 pl-10 pr-10 text-sm appearance-none cursor-pointer bg-black/20 border border-white/10 text-white focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all"
                    >
                      {deliveryMethods.map((d) => (
                        <option key={d.value} value={d.value} className="bg-gray-900">{d.label}</option>
                      ))}
                    </select>
                    <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                      <ChevronDown className="size-5 text-gray-500" />
                    </div>
                  </div>
                </div>

                 {saleType === "subscription" && (
                   <div className="space-y-2">
                     <label className="text-sm text-gray-400 font-medium ml-1">Próxima Cobrança (Recorrência)</label>
                     <div className="relative">
                       <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                         <Clock className="size-5 text-gray-500" />
                       </div>
                       <input
                         type="date"
                         value={recurrenceDate}
                         onChange={(e) => setRecurrenceDate(e.target.value)}
                         className="w-full rounded-lg py-3 pl-10 pr-4 text-sm bg-black/20 border border-white/10 text-gray-300 focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all [color-scheme:dark]"
                       />
                     </div>
                   </div>
                 )}
 
                 <div className="md:col-span-2 space-y-2">
                  <label className="text-sm text-gray-400 font-medium ml-1">Observações</label>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Observações sobre a venda..."
                    rows={2}
                    className="w-full rounded-lg py-3 px-4 text-sm placeholder-gray-600 bg-black/20 border border-white/10 text-white focus:bg-black/40 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary transition-all resize-none"
                  />
                </div>
              </div>
            </div>

            {/* Divider */}
            <div className="h-px w-full bg-white/5" />

             {/* Items or Subscription Plan */}
             <div className="space-y-6">
               {saleType === "product" ? (
                 <>
                   <div className="flex items-center justify-between">
                     <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider flex items-center gap-2">
                       <Layers className="size-5 text-primary" />
                       Itens da Venda
                     </h2>
                     <button
                       type="button"
                       onClick={addItem}
                       className="flex items-center gap-1.5 text-xs font-medium text-primary hover:text-primary/80 transition-colors"
                     >
                       <Plus className="size-4" />
                       Adicionar Item
                     </button>
                   </div>
 
                   <div className="space-y-4">
                     {items.map((item, idx) => (
                       <div key={item.id} className={`grid grid-cols-12 gap-3 items-end p-4 rounded-xl bg-white/[0.02] border ${!item.name.trim() || item.price <= 0 || item.quantity < 1 ? "border-amber-500/30" : "border-white/5"}`}>
                         {/* ... (existing item fields) ... */}
                         <div className="col-span-12 md:col-span-5 space-y-1.5">
                           <label className="text-xs text-gray-500 font-medium">Produto / Nome</label>
                           <div className="flex flex-col gap-1.5">
                             <select
                               value={item.customName ? "custom" : item.productId || ""}
                               onChange={(e) => {
                                 if (e.target.value === "custom") {
                                   setItems(prev => prev.map(i => i.id === item.id
                                     ? { ...i, customName: true, productId: null, name: "", manualStockItemId: null, manualStockItemName: null }
                                     : i));
                                 } else if (!e.target.value) {
                                   setItems(prev => prev.map(i => i.id === item.id
                                     ? { ...i, customName: false, productId: null, name: "" }
                                     : i));
                                 } else {
                                   selectProduct(item.id, e.target.value);
                                 }
                               }}
                               className="w-full rounded-lg py-2.5 px-3 text-sm bg-black/20 border border-white/10 text-white focus:border-primary focus:outline-none transition-all appearance-none"
                             >
                               <option value="" className="bg-gray-900">Selecione um produto...</option>
                               <option value="custom" className="bg-gray-900">✏️ Produto personalizado / Combo</option>
                               {products.map((p) => (
                                 <option key={p.id} value={p.id} className="bg-gray-900">{p.name} — R$ {Number(p.price).toFixed(2)}</option>
                               ))}
                             </select>
                             
                             {item.productId && (
                               <div className="flex items-center gap-2">
                                 <button
                                   type="button"
                                   onClick={() => setStockItemModal({ itemId: item.id, productId: item.productId! })}
                                   className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-white/5 border border-white/10 text-[11px] font-medium text-primary hover:bg-white/10 transition-all"
                                 >
                                   <Search className="size-3" />
                                   {item.manualStockItemName ? `Perfil: ${item.manualStockItemName}` : "Escolher Perfil Específico"}
                                 </button>
                                 {item.manualStockItemId && (
                                   <button
                                     type="button"
                                     onClick={() => {
                                       updateItem(item.id, "manualStockItemId", null);
                                       updateItem(item.id, "manualStockItemName", null);
                                     }}
                                     className="p-1.5 rounded hover:bg-red-500/10 text-gray-500 hover:text-red-400 transition-colors"
                                   >
                                     <X className="size-3" />
                                   </button>
                                 )}
                               </div>
                             )}
 
                             {item.customName && (
                               <p className="text-[11px] text-gray-500">O nome digitado será o título do produto no pedido do cliente.</p>
                             )}
                             {item.customName && (
                               <input
                                 type="text"
                                 value={item.name}
                                 onChange={(e) => updateItem(item.id, "name", e.target.value)}
                                 placeholder="Ex.: Combo Perfil P24 + BM 2024"
                                 className="w-full rounded-lg py-2.5 px-3 text-sm bg-black/20 border border-white/10 text-white focus:border-primary focus:outline-none transition-all mt-1.5"
                               />
                             )}
                           </div>
                         </div>
 
                         {deliveryMethod === "manual" && (
                           <div className="col-span-12 rounded-lg border border-white/10 p-3 space-y-2">
                             <p className="text-xs font-medium text-gray-300">Entrega do item {idx + 1}: {item.name || "Sem nome"} (opcional)</p>
                             <input type="file" multiple accept=".txt,text/plain" className="block w-full text-xs text-gray-300" onChange={async (e) => {
                               const files = Array.from(e.target.files || []);
                               if (files.some(file => file.size > 100000 || !file.name.toLowerCase().endsWith(".txt"))) {
                                 toast.error("Selecione somente arquivos TXT de até 100 KB."); e.target.value = ""; return;
                               }
                               const next = await Promise.all(files.map(async file => ({ name: file.name, content: await file.text() })));
                               setItems(prev => prev.map(i => i.id === item.id ? { ...i, manualFiles: [...(i.manualFiles || []), ...next] } : i));
                               e.target.value = "";
                             }} />
                             {(item.manualFiles || []).map((file, fileIndex) => (
                               <div key={fileIndex} className="flex items-center justify-between text-xs text-emerald-400">
                                 <span className="truncate">{file.name}</span>
                                 <button type="button" className="text-red-400 px-2" onClick={() => setItems(prev => prev.map(i => i.id === item.id ? { ...i, manualFiles: (i.manualFiles || []).filter((_, n) => n !== fileIndex) } : i))}>Remover</button>
                               </div>
                             ))}
                             <Input value={item.manualBmLink || ""} onChange={(e) => updateItem(item.id, "manualBmLink", e.target.value)} placeholder="Link da BM deste item (opcional) — https://..." />
                           </div>
                         )}
                         <div className="col-span-4 md:col-span-2 space-y-1.5">
                           <label className="text-xs text-gray-500 font-medium">Qtd</label>
                           <input
                             type="number"
                             min="1"
                             value={item.quantity}
                             onChange={(e) => updateItem(item.id, "quantity", parseInt(e.target.value) || 1)}
                             className="w-full rounded-lg py-2.5 px-3 text-sm bg-black/20 border border-white/10 text-white focus:border-primary focus:outline-none transition-all"
                           />
                         </div>
 
                         <div className="col-span-5 md:col-span-3 space-y-1.5">
                           <label className="text-xs text-gray-500 font-medium">Preço Unit. (R$)</label>
                           <input
                             type="number"
                             step="0.01"
                             min="0"
                             value={item.price}
                             onChange={(e) => updateItem(item.id, "price", parseFloat(e.target.value) || 0)}
                             className="w-full rounded-lg py-2.5 px-3 text-sm bg-black/20 border border-white/10 text-white focus:border-primary focus:outline-none transition-all"
                           />
                         </div>
 
                         <div className="col-span-3 md:col-span-2 flex items-end gap-2">
                           <div className="flex-1 text-right">
                             <p className="text-xs text-gray-500 mb-1.5">Subtotal</p>
                             <p className="text-sm font-bold text-white">
                               {(item.quantity * item.price).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
                             </p>
                           </div>
                           {items.length > 1 && (
                             <button
                               type="button"
                               onClick={() => removeItem(item.id)}
                               className="p-2 rounded-lg hover:bg-red-500/10 text-gray-500 hover:text-red-400 transition-colors mb-0.5"
                             >
                               <Trash2 className="size-4" />
                             </button>
                           )}
                         </div>
                       </div>
                     ))}
                   </div>
                 </>
               ) : (
                 <div className="space-y-6">
                   <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider flex items-center gap-2">
                     <Shield className="size-5 text-primary" />
                     Plano de Contingência
                   </h2>
                   
                   <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-end p-6 rounded-xl bg-white/[0.02] border border-white/5">
                     <div className="space-y-1.5">
                       <label className="text-xs text-gray-500 font-medium">Selecione o Plano</label>
                       <select
                         value={selectedCtPlanId}
                         onChange={(e) => {
                           setSelectedCtPlanId(e.target.value);
                           const plan = ctPlans.find(p => p.id === e.target.value);
                           if (plan) {
                             setItems([{
                               id: crypto.randomUUID(),
                               name: `Scale Pro — ${plan.name}`,
                               quantity: 1,
                               price: plan.price,
                               productId: null
                             }]);
                           }
                         }}
                         className="w-full rounded-lg py-3 px-3 text-sm bg-black/20 border border-white/10 text-white focus:border-primary focus:outline-none transition-all appearance-none"
                       >
                         <option value="" className="bg-gray-900">Selecione um plano...</option>
                         {ctPlans.map((p) => (
                           <option key={p.id} value={p.id} className="bg-gray-900">{p.tier?.toUpperCase()} - {p.name} — R$ {Number(p.price).toFixed(2)}</option>
                         ))}
                       </select>
                     </div>
 
                     <div className="text-right">
                       <p className="text-xs text-gray-500 mb-1.5">Valor Total</p>
                       <p className="text-2xl font-bold text-primary">
                         {totalValue.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
                       </p>
                     </div>
                   </div>
                 </div>
               )}
             </div>

              {/* Total */}
              <div className="flex justify-end items-center gap-4 pt-2">
                <span className="text-sm text-gray-400 font-medium">
                  {paymentMethod === "cortesia" ? "Valor de Mercado:" : "Total da Venda:"}
                </span>
                <div className="text-right">
                  {paymentMethod === "cortesia" && (
                    <span className="text-xs text-amber-400 block mb-1">🎁 Cortesia — R$ 0,00 cobrado</span>
                  )}
                  <span className={`text-2xl font-black ${paymentMethod === "cortesia" ? "text-gray-500 line-through" : "text-white"}`}>
                    {totalValue.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
                   </span>
                 </div>
               </div>

            {/* PIX Generation Section */}
            {paymentMethod === "pix" && totalValue >= 1 && (
              <>
                <div className="h-px w-full bg-white/5" />
                <div className="space-y-4">
                  <h2 className="text-sm font-semibold text-gray-300 uppercase tracking-wider flex items-center gap-2">
                    <QrCode className="size-5 text-primary" />
                    Cobrança PIX
                  </h2>

                  {!pixGenerated ? (
                    <button
                      type="button"
                      onClick={handleGeneratePix}
                      disabled={generatingPix}
                      className="flex items-center gap-2 px-5 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold disabled:opacity-50 transition-all w-full justify-center"
                    >
                      {generatingPix ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <QrCode className="size-4" />
                      )}
                      {generatingPix ? "Gerando..." : `Gerar Código PIX — ${totalValue.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`}
                    </button>
                  ) : (
                    <div className="space-y-4 p-4 rounded-xl bg-white/[0.03] border border-white/10">
                      <div className="flex flex-col items-center justify-center gap-4 py-2">
                        {pixQrCode ? (
                          <div className="relative group p-3 bg-white rounded-2xl shadow-xl shadow-emerald-500/10">
                            <img
                              src={
                                pixQrCode.startsWith('http')
                                  ? pixQrCode
                                  : pixQrCode.startsWith('data:')
                                    ? pixQrCode
                                    : `data:image/png;base64,${pixQrCode}`
                              }
                              alt="QR Code PIX"
                              className="w-48 h-48 rounded-lg object-contain"
                              onError={(e) => {
                                // Fallback if image fails to load (CORS or broken link)
                                if (pixCopyPaste) {
                                  (e.target as HTMLImageElement).src = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(pixCopyPaste)}`;
                                }
                              }}
                            />
                          </div>
                        ) : (
                          pixCopyPaste && (
                            <div className="p-3 bg-white rounded-2xl">
                              <img 
                                src={`https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=${encodeURIComponent(pixCopyPaste)}`}
                                alt="QR Code PIX"
                                className="w-48 h-48 rounded-lg"
                              />
                            </div>
                          )
                        )}
                        <p className="text-[10px] text-gray-500 uppercase tracking-widest font-bold">Escaneie o QR Code acima</p>
                      </div>
                      {pixCopyPaste && (
                        <div className="space-y-2">
                          <label className="text-xs text-primary font-bold uppercase tracking-wider">Código Copia e Cola PIX</label>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              readOnly
                              value={pixCopyPaste}
                              className="flex-1 rounded-lg py-2.5 px-3 text-xs bg-black/30 border border-white/10 text-gray-300 font-mono truncate"
                            />
                            <button
                              type="button"
                              onClick={handleCopyPix}
                              className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-primary hover:bg-primary/90 text-white text-xs font-bold transition-all whitespace-nowrap"
                            >
                              <Copy className="size-3.5" />
                              Copiar
                            </button>
                          </div>
                        </div>
                      )}
                      {pixShareLink && (
                        <div className="p-4 rounded-xl bg-primary/5 border border-primary/20 space-y-3">
                          <div className="flex items-center justify-between">
                            <label className="text-xs text-primary font-bold uppercase tracking-wider flex items-center gap-2">
                              <FileText className="size-3.5" />
                              Link para o Cliente Pagar
                            </label>
                            <Badge variant="outline" className="text-[10px] bg-primary/10 text-primary border-primary/20">Link Público</Badge>
                          </div>
                          
                          <div className="flex flex-col gap-2">
                            <div className="relative group">
                              <input
                                type="text"
                                readOnly
                                value={pixShareLink}
                                className="w-full rounded-lg py-3 px-4 text-xs bg-black/40 border border-white/10 text-gray-300 font-mono pr-24 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => { navigator.clipboard.writeText(pixShareLink); toast.success("Link copiado!"); }}
                                className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-1.5 rounded-md bg-primary/20 hover:bg-primary/30 text-primary text-[10px] font-bold transition-all border border-primary/30"
                              >
                                COPIAR
                              </button>
                            </div>
                            
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => { navigator.clipboard.writeText(pixShareLink); toast.success("Link copiado!"); }}
                                className="flex items-center justify-center gap-2 py-3 rounded-lg bg-primary hover:bg-primary/90 text-white text-xs font-bold transition-all shadow-lg shadow-primary/20"
                              >
                                <Copy className="size-4" />
                                Copiar Link
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const phone = whatsappE164(selectedClient?.phone || "");
                                  const msg = encodeURIComponent(
                                    `Olá ${selectedClient?.full_name || ""}! 👋\n\nSegue o link para efetuar o pagamento via PIX:\n${pixShareLink}\n\nValor: ${totalValue.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}\n\nQualquer dúvida estamos à disposição! ✅`
                                  );
                                  const url = phone ? `https://wa.me/${phone}?text=${msg}` : `https://wa.me/?text=${msg}`;
                                  window.open(url, "_blank");
                                }}
                                className="flex items-center justify-center gap-2 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-lg shadow-emerald-600/20"
                              >
                                <MessageCircle className="size-4" />
                                WhatsApp
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                      {/* Payment status indicator */}
                      {pixStatus === "completed" ? (
                        <div className="flex items-center justify-center gap-2 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
                          <CheckCircle className="size-5 text-emerald-400" />
                          <span className="text-sm font-bold text-emerald-400">Pagamento confirmado! Venda registrada.</span>
                        </div>
                      ) : pixStatus === "failed" || pixStatus === "expired" ? (
                        <div className="flex items-center justify-center gap-2 p-3 rounded-lg bg-red-500/10 border border-red-500/20">
                          <XCircle className="size-5 text-red-400" />
                          <span className="text-sm font-bold text-red-400">Pagamento {pixStatus === "failed" ? "recusado" : "expirado"}.</span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-2 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                          <Loader2 className="size-4 animate-spin text-yellow-400" />
                          <span className="text-sm font-medium text-yellow-400">Aguardando pagamento...</span>
                        </div>
                      )}
                      <p className="text-xs text-gray-500 text-center">Envie o QR Code ou código acima para o cliente efetuar o pagamento.</p>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Divider */}
            <div className="h-px w-full bg-white/5" />

            {/* Actions */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              <button
                type="button"
                onClick={handleClear}
                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-sm font-medium hover:bg-white/10 transition-all"
              >
                <Trash2 className="size-4" />
                Limpar Campos
              </button>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => navigate("/admin/pedidos")}
                  className="px-5 py-2.5 rounded-lg bg-white/5 border border-white/10 text-gray-300 text-sm font-medium hover:bg-white/10 transition-all"
                >
                  {pixStatus === "completed" ? "Voltar à Auditoria" : "Cancelar"}
                </button>
                {/* Hide submit when PIX flow is active */}
                {!(paymentMethod === "pix" && pixGenerated) && (
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-primary text-white text-sm font-bold shadow-lg shadow-primary/20 hover:bg-primary/90 disabled:opacity-50 transition-all"
                  >
                    <Save className="size-4" />
                    {submitting ? "Salvando..." : paymentMethod === "cortesia" ? "🎁 Registrar Cortesia" : "Registrar Venda"}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>

      <Dialog open={!!stockItemModal} onOpenChange={(v) => !v && setStockItemModal(null)}>
        <DialogContent className="max-w-2xl bg-gray-900 border-white/10 text-white">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Package className="size-5 text-primary" />
            Escolher Perfil Específico
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-gray-500" />
            <Input
              placeholder="Buscar por nome ou ID do perfil..."
              value={stockSearch}
              onChange={(e) => setStockItemSearch(e.target.value)}
              className="pl-10 bg-black/40 border-white/10 text-white"
            />
          </div>

          <div className="rounded-md border border-white/10 overflow-hidden">
            <Table>
              <TableHeader className="bg-white/5">
                <TableRow className="hover:bg-transparent border-white/10">
                  <TableHead className="text-gray-400 text-xs">Perfil</TableHead>
                  <TableHead className="text-gray-400 text-xs">Identificação</TableHead>
                  <TableHead className="text-gray-400 text-xs">Status</TableHead>
                  <TableHead className="text-right text-gray-400 text-xs">Ação</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loadingStock ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8">
                      <Loader2 className="size-6 animate-spin text-primary mx-auto" />
                    </TableCell>
                  </TableRow>
                ) : stockItems.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8 text-gray-500 text-sm">
                      Nenhum perfil disponível encontrado.
                    </TableCell>
                  </TableRow>
                ) : (
                  stockItems.map((si) => (
                    <TableRow key={si.id} className="hover:bg-white/5 border-white/5">
                      <TableCell className="text-sm font-medium py-3">{si.name}</TableCell>
                      <TableCell className="text-xs text-gray-400 font-mono py-3">{si.identification || "—"}</TableCell>
                      <TableCell className="py-3">
                        <Badge variant="outline" className="text-[10px] uppercase border-purple-500/30 text-purple-400 bg-purple-500/5">
                          Disponível
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right py-3">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (stockItemModal) {
                              updateItem(stockItemModal.itemId, "manualStockItemId", si.id);
                              updateItem(stockItemModal.itemId, "manualStockItemName", si.name);
                              setStockItemModal(null);
                              setStockItemSearch("");
                            }
                          }}
                          className="text-primary hover:text-primary hover:bg-primary/10 h-7 px-3 text-xs"
                        >
                          Selecionar
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setStockItemModal(null)} className="border-white/10 text-gray-400 hover:text-white">
            Fechar
          </Button>
        </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
