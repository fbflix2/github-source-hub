import { useState, useEffect, useLayoutEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Loader2, Copy } from "lucide-react";
import { isImpersonationTab, getStoredAdminAccessToken } from "@/lib/admin-session";
import { computeSpend, unlinkedWalletPurchases, type SpendWalletTx } from "@/lib/client-spend";

type OrderStatus = "completed" | "processing" | "cancelled";

interface ComboProfile {
  id: string;
  name: string;
  identification: string | null;
  identificationLink: string | null;
  isReplaced?: boolean;
  type?: string | null;
  parentStockItemId?: string;
}

interface OrderItem {
  id: string;
  name: string;
  product_id?: string;
  description: string | null;
  price: number;
  quantity: number;
  isBlocked?: boolean;
  iconType?: string;
  isReplaced?: boolean;
  replacedAt?: string;
  comboProfiles?: ComboProfile[];
  unitStocks?: {id:string;name:string;status:string}[];
}

interface Order {
  id: string;
  code: string;
  status: string;
  total: number;
  subtotal: number;
  discount: number;
  payment_method: string | null;
  payment_last4: string | null;
  payment_expiry: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItem[];
}

const filters = [
  { key: "all", label: "Todos" },
  { key: "completed", label: "Concluídos" },
  { key: "processing", label: "Processando" },
];

const statusConfig: Record<string, { label: string; className: string; badgeClassName: string }> = {
  completed: { label: "Concluído", className: "border-l-emerald-500 bg-muted/50", badgeClassName: "bg-emerald-500/20 text-emerald-400 border-emerald-500/20" },
  courtesy: { label: "Cortesia", className: "border-l-violet-500 bg-muted/50", badgeClassName: "bg-violet-500/20 text-violet-400 border-violet-500/20" },
  processing: { label: "Pendente", className: "opacity-80 hover:opacity-100", badgeClassName: "bg-yellow-500/10 text-yellow-400 border-yellow-500/20" },
  cancelled: { label: "Cancelado", className: "opacity-60", badgeClassName: "bg-destructive/10 text-destructive border-destructive/20" },
};

const getEffectiveStatus = (order: Order) => {
  if (order.status === "completed" && order.payment_method === "cortesia") return "courtesy";
  return order.status;
};

const formatDate = (dateString: string) => {
  const date = new Date(dateString);
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
};

const formatDateFull = (dateString: string) => {
  const date = new Date(dateString);
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

export default function Orders() {
  const navigate = useNavigate();
  const [activeFilter, setActiveFilter] = useState<string>("all");
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [invoiceAdmin, setInvoiceAdmin] = useState(false);
  const [invoiceMonth, setInvoiceMonth] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).slice(0, 7));
  const [invoiceCopied, setInvoiceCopied] = useState(false);
  const [renewalTxs, setRenewalTxs] = useState<SpendWalletTx[]>([]);
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        if (isImpersonationTab()) {
          const admin = await getStoredAdminAccessToken();
          if (!admin) return;
          const base = import.meta.env.VITE_SUPABASE_URL as string;
          const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;
          const response = await fetch(base + "/auth/v1/user", { headers: { apikey: key, Authorization: "Bearer " + admin.token } });
          if (!response.ok) return;
          const adminUser = await response.json();
          const check = await fetch(base + "/rest/v1/rpc/is_staff", {
            method: "POST",
            headers: { apikey: key, Authorization: "Bearer " + admin.token, "Content-Type": "application/json" },
            body: JSON.stringify({ _user_id: adminUser.id }),
          });
          if (mounted && check.ok && (await check.json()) === true) setInvoiceAdmin(true);
        } else {
          const { data: { user } } = await supabase.auth.getUser();
          if (!user) return;
          const { data } = await supabase.rpc("is_staff", { _user_id: user.id });
          if (mounted && data === true) setInvoiceAdmin(true);
        }
      } catch (error) { console.error("Invoice admin check failed:", error); }
    })();
    return () => { mounted = false; };
  }, []);
  const copyInvoiceMonth = async () => {
    const matching = invoiceSpend.orders as Order[];
    if (!matching.length && !invoiceSpend.renewals.length) return;
    const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    // Keep the copied invoice summary to at most 20 lines without dropping products.
    // Aggregate identical products and distribute entries across up to 14 detail lines.
    const grouped = new Map<string, { name: string; description: string; price: number; quantity: number; subtotal: number }>();
    for (const order of matching) {
      for (const item of order.items) {
        const key = JSON.stringify([item.name, item.description || "", item.price]);
        const existing = grouped.get(key);
        if (existing) {
          existing.quantity += item.quantity;
          existing.subtotal += item.price * item.quantity;
        } else {
          grouped.set(key, { name: item.name, description: item.description || "", price: item.price, quantity: item.quantity, subtotal: item.price * item.quantity });
        }
      }
    }
    for (const t of invoiceSpend.renewals) {
      const price = Math.abs(Number(t.amount));
      const name = "Renovação de Proxy";
      const key = JSON.stringify([name, "", price]);
      const existing = grouped.get(key);
      if (existing) { existing.quantity += 1; existing.subtotal += price; }
      else grouped.set(key, { name, description: "", price, quantity: 1, subtotal: price });
    }
    const total = invoiceSpend.total;
    const discount = matching.reduce((sum, order) => sum + order.discount, 0);
    const entries = Array.from(grouped.values()).map(item =>
      item.name + (item.description ? " — " + item.description : "") +
      " (Qtd. " + item.quantity + " × " + brl(item.price) + " = " + brl(item.subtotal) + ")"
    );
    const lines = [
      "RESUMO PARA NOTA FISCAL — " + invoiceMonth.slice(5) + "/" + invoiceMonth.slice(0, 4),
      "Compras do mês selecionado: " + (matching.length + invoiceSpend.renewals.length) + (invoiceSpend.renewals.length ? " (" + matching.length + " pedidos + " + invoiceSpend.renewals.length + " renovações de proxy)" : ""),
      "Itens adquiridos (agrupados por produto e preço):",
    ];
    const detailLines = Math.min(14, entries.length);
    for (let i = 0; i < detailLines; i++) {
      const start = Math.floor(i * entries.length / detailLines);
      const end = Math.floor((i + 1) * entries.length / detailLines);
      lines.push((i + 1) + ". " + entries.slice(start, end).join(" ; "));
    }
    if (discount) lines.push("Descontos aplicados: -" + brl(discount));
    lines.push("VALOR TOTAL DO MÊS: " + brl(total));
    lines.push("Conferir recebimentos, estornos e data fiscal antes da emissão.");
    try { await navigator.clipboard.writeText(lines.join("\n")); setInvoiceCopied(true); }
    catch (error) { console.error("Erro ao copiar resumo fiscal:", error); }
  };

  // Lock parent overflow to prevent page scroll - only left cards scroll
  useLayoutEffect(() => {
    const main = document.querySelector('main');
    if (main) {
      main.style.overflow = 'hidden';
      main.style.height = 'calc(100vh - 7rem)';
      main.style.paddingBottom = '0';
    }
    return () => {
      if (main) {
        main.style.overflow = '';
        main.style.height = '';
        main.style.paddingBottom = '';
      }
    };
  }, []);

  useEffect(() => {
    async function fetchOrders() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { setLoading(false); return; }

      // Paginate orders: Supabase/PostgREST otherwise truncates at the configured row limit.
      const ordersData: any[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase
          .from("orders")
          .select("*")
          .eq("user_id", user.id)
          .not("status", "in", '("abandoned","cancelled")')
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(offset, offset + 499);
        if (error) { console.error("Erro ao carregar pedidos:", error); setLoading(false); return; }
        ordersData.push(...(data ?? []));
        if (!data || data.length < 500) break;
      }

      const orderIds = ordersData.map(o => o.id);
      const itemsData: any[] = [];
      // Avoid overly large IN clauses and the default 1,000-row query cap.
      for (let i = 0; i < orderIds.length; i += 100) {
        const batch = orderIds.slice(i, i + 100);
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await (supabase as any)
            .rpc("asset_list_order_items", { p_order_ids: batch })
            .select("*")
            .order("id", { ascending: true })
            .range(offset, offset + 499);
          if (error) { console.error("Erro ao carregar itens:", error); setLoading(false); return; }
          itemsData.push(...(data ?? []));
          if (!data || data.length < 500) break;
        }
      }

      // Resolve product badges separately so the restricted RPC does not depend on
      // inferred PostgREST FK embedding relationships.
      const productIds=Array.from(new Set<string>(itemsData.map(i=>i.product_id).filter(Boolean)));
      const productIcons=new Map<string,string>();
      for(let i=0;i<productIds.length;i+=100) {
        const {data}=await supabase.from("products").select("id,icon_type").in("id",productIds.slice(i,i+100));
        (data??[]).forEach(p=>productIcons.set(p.id,p.icon_type));
      }
      itemsData.forEach(i=>i.products={icon_type:productIcons.get(i.product_id)});
      
      // Fetch ALL stock_items linked to order_items
      const itemIds = (itemsData || []).map((i) => i.id);
      const allStockItems: any[] = [];
      for (let i=0; i<itemIds.length; i+=500) {
        for(let offset=0;;offset+=500) {
          const {data,error}=await (supabase as any).rpc("asset_list_stock_items",{p_order_item_ids:itemIds.slice(i,i+500)})
            .select("id, order_item_id, status, type, parent_id, name, identification, identification_link, created_at")
            .order("id").range(offset,offset+499);
          if(error){console.error("Erro ao carregar estoque:",error);setLoading(false);return;}
          allStockItems.push(...(data??[]));
          if(!data||data.length<500) break;
        }
      }

      // Separate parents (no parent_id) and children (have parent_id)
      const parentStockItems = (allStockItems || []).filter((s: any) => !s.parent_id).sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))||a.id.localeCompare(b.id));
      const childStockItems = (allStockItems || []).filter((s: any) => !!s.parent_id);

      // Only include children allocated to this exact order item and parent.
      const orderByParent = new Map(parentStockItems.map(p => [p.id,p.order_item_id]));
      const allChildren = childStockItems.filter(c => orderByParent.has(c.parent_id!) && orderByParent.get(c.parent_id!) === c.order_item_id);

      const blockedItemIds = new Set(
        parentStockItems
          .filter((s: any) => s.status === "bloqueado")
          .map((s: any) => s.order_item_id)
          .filter(Boolean)
      );

      const comboProfilesByOrderItemId = new Map<string, ComboProfile[]>();
      parentStockItems.forEach((parent: any) => {
        if (!parent.order_item_id) return;

        // Look up the order item's delivery_data to find which child stock_items have been replaced
        const ownerOrderItem = (itemsData || []).find((oi: any) => oi.id === parent.order_item_id);
        const ownerDelivery = (ownerOrderItem?.delivery_data ?? null) as any;
        const replacedStockItemIds = Array.isArray(ownerDelivery?._replaced_stock_item_ids)
          ? new Set<string>(ownerDelivery._replaced_stock_item_ids.filter(Boolean))
          : new Set<string>();

        const children = allChildren
          .filter((child: any) => child.parent_id === parent.id)
          .map((child: any) => ({
            id: child.id,
            parentStockItemId: parent.id,
            name: child.name || "Perfil",
            identification: child.identification || null,
            identificationLink: child.identification_link || null,
            isReplaced: replacedStockItemIds.has(child.id),
            type: child.type || null,
          }));

        if (children.length > 0 || parent.type === "combo") {
          comboProfilesByOrderItemId.set(parent.order_item_id, [...(comboProfilesByOrderItemId.get(parent.order_item_id)||[]), ...children]);
        }
      });

      // Filter out proxy-only orders and duplicate processing orders
      // If a "processing" order has the same items as a "completed" order, hide the processing one
      const completedItemKeys = new Set<string>();
      ordersData
        .filter(o => o.status === "completed")
        .forEach(order => {
          const items = (itemsData || []).filter((i: any) => i.order_id === order.id);
          const key = items.map((i: any) => i.product_id).sort().join("|");
          if (key) completedItemKeys.add(key);
        });

      const SAFEBM_PRODUCT_ID = "e5118c63-ed52-4f4e-8983-f44c1ba0d17b";

      const nonProxyOrders = ordersData.filter((order) => {
        const items = (itemsData || []).filter((i: any) => i.order_id === order.id);
        
        // Hide processing orders that have a completed equivalent
        if (order.status === "processing") {
          const key = items.map((i: any) => i.product_id).sort().join("|");
          if (key && completedItemKeys.has(key)) return false;
        }

        return true;
      });

      const enriched: Order[] = nonProxyOrders.map((order) => ({
        ...order,
        items: (itemsData || [])
          .filter((i: any) => i.order_id === order.id)
          .map((i: any) => ({
            ...i,
            isBlocked: blockedItemIds.has(i.id),
            iconType: i.products?.icon_type,
            isReplaced: !!(i.delivery_data as any)?._replaced,
            replacedAt: (i.delivery_data as any)?._replaced_at || null,
            comboProfiles: comboProfilesByOrderItemId.get(i.id) || [],
            unitStocks: parentStockItems.filter(s=>s.order_item_id===i.id).map(s=>({id:s.id,name:s.name||"",status:s.status})),
          })),
      })).filter(o => o.items.length > 0);

      // Proxy renewals are wallet purchases without an orders row: load them separately.
      const allIds = new Set<string>();
      const allCodes = new Set<string>();
      for (let offset = 0; ; offset += 1000) {
        const { data } = await supabase.from("orders").select("id, code").eq("user_id", user.id).order("id").range(offset, offset + 999);
        (data ?? []).forEach((o: any) => { allIds.add(o.id); if (o.code) allCodes.add(o.code); });
        if (!data || data.length < 1000) break;
      }
      const walletTxs: SpendWalletTx[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from("wallet_transactions").select("id, type, amount, reference_id, created_at, title").eq("user_id", user.id).eq("type", "purchase").order("id").range(offset, offset + 999);
        if (error) { console.error("Erro ao carregar carteira:", error); break; }
        walletTxs.push(...((data ?? []) as any));
        if (!data || data.length < 1000) break;
      }
      setRenewalTxs(unlinkedWalletPurchases(walletTxs, allIds, allCodes));

      setOrders(enriched);
      if (enriched.length > 0) setSelectedOrder(enriched[0]);
      setLoading(false);
    }
    fetchOrders();
  }, []);

  const invoiceSpend = computeSpend(orders, renewalTxs, invoiceMonth);
  const invoiceMonthTotal = invoiceSpend.total;
  const lifetimeTotal = computeSpend(orders, renewalTxs).total;

  const filteredOrders = orders.filter((order) => {
    if (activeFilter === "all") return true;
    return order.status === activeFilter;
  });

  const effectiveStatus = selectedOrder ? getEffectiveStatus(selectedOrder) : null;
  const status = selectedOrder ? (statusConfig[effectiveStatus!] || statusConfig.processing) : null;
  const subtotal = selectedOrder ? selectedOrder.items.reduce((acc, item) => acc + item.price * item.quantity, 0) : 0;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-8 text-primary animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full animate-fade-in overflow-hidden">
      {/* Page Header - compact */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-3 shrink-0">
        <div>
          <div className="flex items-center gap-1.5 text-muted-foreground text-xs mb-1">
            <a className="hover:text-foreground transition-colors cursor-pointer">Dashboard</a>
            <span className="material-symbols-outlined text-[10px]">chevron_right</span>
            <span className="text-foreground">Meus Pedidos</span>
          </div>
          <h1 className="text-xl font-bold text-foreground tracking-tight">Histórico de Pedidos</h1>
        </div>
        {invoiceAdmin && (
          <div className="flex items-center flex-wrap gap-2">
            <span className="text-xs text-muted-foreground">Resumo para NF (somente mês selecionado)</span>
            <input type="month" aria-label="Mês da nota fiscal" value={invoiceMonth} onChange={e => { setInvoiceMonth(e.target.value); setInvoiceCopied(false); }} className="h-8 rounded-lg border border-border bg-background px-2 text-xs" />
            <span className="text-xs text-muted-foreground">Total do mês: <strong className="text-foreground">{invoiceMonthTotal.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong></span>
            <span className="text-xs text-muted-foreground">Gasto total (todo o período): <strong className="text-foreground">{lifetimeTotal.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong></span>
            <button type="button" onClick={copyInvoiceMonth} disabled={!invoiceSpend.orders.length && !invoiceSpend.renewals.length} className="flex items-center gap-1 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs disabled:opacity-50">
              <Copy size={14} /> {invoiceCopied ? "Copiado!" : "Copiar compras do mês"}
            </button>
          </div>
        )}
        <div className="flex gap-1.5">
          {filters.map((f) => (
            <button
              key={f.key}
              onClick={() => setActiveFilter(f.key)}
              className={`px-3 py-1.5 rounded-lg font-medium text-xs transition whitespace-nowrap ${
                activeFilter === f.key
                  ? "bg-primary text-primary-foreground font-bold shadow-glow"
                  : "glass-panel text-muted-foreground hover:text-foreground hover:bg-muted border border-transparent hover:border-border"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {orders.length === 0 ? (
        <div className="text-center py-20">
          <span className="material-symbols-outlined text-[48px] text-muted-foreground mb-4">inbox</span>
          <p className="text-muted-foreground text-lg">Você ainda não tem pedidos.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-4 flex-1 min-h-0">
          {/* Orders List - scrollable */}
          <div className="flex flex-col gap-2 overflow-y-auto pr-1 custom-scrollbar min-w-0">
            {filteredOrders.map((order) => {
              const effectiveSt = getEffectiveStatus(order);
              const st = statusConfig[effectiveSt] || statusConfig.processing;
              const isSelected = selectedOrder?.id === order.id;
              return (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className={`glass-panel p-4 pb-5 rounded-xl cursor-pointer group border-l-[3px] hover:bg-muted transition-all relative ${
                    isSelected ? st.className : "border-l-transparent opacity-80 hover:opacity-100"
                  }`}
                >
                  {isSelected && (
                    <div className="absolute inset-0 rounded-xl bg-gradient-to-r from-primary/5 to-transparent pointer-events-none"></div>
                  )}
                  <div className="relative z-10 flex flex-col gap-3 min-h-[72px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="text-[10px] text-muted-foreground font-mono leading-normal">{order.code}</p>
                        <h3 className="text-foreground font-semibold text-sm leading-tight">
                          {order.items.length > 0 ? order.items[0].name : "Pedido"}
                          {order.items.length > 1 && ` +${order.items.length - 1}`}
                        </h3>
                        {order.items.some((i) => i.isReplaced) && (
                          <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[9px] font-bold uppercase w-fit mt-0.5">
                            <span className="material-symbols-outlined text-[10px]">swap_horiz</span>
                            Reposto
                          </span>
                        )}
                        {order.items.some((i) => i.isBlocked) && !order.items.some((i) => i.isReplaced) && (
                          <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-destructive/20 text-destructive border border-destructive/30 text-[9px] font-bold uppercase w-fit mt-0.5">
                            <span className="material-symbols-outlined text-[10px]">block</span>
                            Bloqueado
                          </span>
                        )}
                      </div>
                      <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border shrink-0 ${st.badgeClassName}`}>
                        {st.label}
                      </span>
                    </div>
                    <div className="flex justify-between items-center mt-auto">
                      <span className="flex items-center gap-1 text-muted-foreground text-xs leading-normal">
                        <span className="material-symbols-outlined text-[13px]">calendar_today</span>
                        {formatDate(order.created_at)}
                      </span>
                      <p className="text-foreground font-bold text-base leading-normal">R$ {order.total.toFixed(2).replace(".", ",")}</p>
                    </div>
                  </div>
                </div>
              );
            })}

            {filteredOrders.length === 0 && (
              <div className="text-center py-12">
                <span className="material-symbols-outlined text-[48px] text-muted-foreground mb-4">inbox</span>
                <p className="text-muted-foreground">Nenhum pedido encontrado.</p>
              </div>
            )}
          </div>

          {/* Order Details - fixed, no scroll */}
          {selectedOrder && status && (
            <div className="min-w-0 overflow-y-auto">
              <div className="glass-panel rounded-xl flex flex-col overflow-hidden border border-border">
                <div className="px-4 py-3 border-b border-border flex flex-wrap gap-3 justify-between items-center bg-muted/50">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg font-bold text-foreground">Pedido {selectedOrder.code}</h3>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                        effectiveStatus === "courtesy"
                          ? "bg-violet-500 text-white"
                          : selectedOrder.status === "completed"
                          ? "bg-emerald-500 text-white"
                          : selectedOrder.status === "processing"
                          ? "bg-yellow-500 text-background"
                          : "bg-destructive text-destructive-foreground"
                      }`}>
                        {status.label}
                      </span>
                      {effectiveStatus === "courtesy" && (
                        <span className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-400 border border-violet-500/30 text-[9px] font-bold">
                          <span className="material-symbols-outlined text-[10px]">card_giftcard</span>
                          Presente
                        </span>
                      )}
                    </div>
                    <p className="text-muted-foreground text-xs">{formatDateFull(selectedOrder.created_at)}</p>
                  </div>
                </div>

                <div className="p-4 space-y-4">
                  <h4 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-primary text-[16px]">shopping_bag</span> Itens do Pedido
                  </h4>

                    <div className="flex flex-col gap-2">
                      {(() => {
                        // Group items by product_id to show them as single rows (like 5 BMs, 5 Profiles, etc.)
                        const SAFEBM_PRODUCT_ID = "e5118c63-ed52-4f4e-8983-f44c1ba0d17b";
                        const rows: { key: string; name: string; subtitle: string; price: number; totalPrice: number; itemId: string; isBlocked: boolean; isReplaced: boolean; replacedAt: string | null; isBm: boolean; isPage: boolean; isProxy: boolean; isSafeBm?: boolean; hidePrice?: boolean; comboStockItemId?: string; stockItemId?: string; unitNumber?: number }[] = [];
                        
                        // Separate products into groups
                        const groupedItems = new Map<string, OrderItem[]>();
                        selectedOrder.items.forEach(item => {
                          const key = item.product_id || item.id;
                          if (!groupedItems.has(key)) groupedItems.set(key, []);
                          groupedItems.get(key)!.push(item);
                        });

                        groupedItems.forEach((items, productId) => {
                          const item = items[0];
                          const totalQty = items.reduce((sum, i) => sum + i.quantity, 0);
                          const totalPrice = items.reduce((sum, i) => sum + i.price * i.quantity, 0);
                          const isBm = item.iconType === 'bm';
                          const isPage = item.iconType === 'page';
                          const isProxy = item.iconType === 'proxy';
                          const isSafeBm = item.product_id === SAFEBM_PRODUCT_ID;

                          if (isSafeBm) {
                            rows.push({
                              key: `safebm-${item.id}`,
                              name: item.name,
                              subtitle: totalQty > 1 ? `${totalQty} BMs protegidas — gerencie em Safe BM` : 'Proteção ativa — gerencie em Safe BM',
                              price: totalPrice,
                              totalPrice: totalPrice,
                              itemId: item.id,
                              isBlocked: false,
                              isReplaced: false,
                              replacedAt: null,
                              isBm: false,
                              isPage: false,
                              isProxy: false,
                              isSafeBm: true,
                            });
                            return;
                          }

                          // If it has combo profiles, expand them individually as they have distinct child profiles
                          if (items.some(it => it.comboProfiles?.length)) {
                            items.forEach(it => {
                              const profiles = it.comboProfiles || [];
                              for(let q=0;q<it.quantity;q++){
                                const parent = it.unitStocks?.[q];
                                const children = profiles.filter(profile => profile.parentStockItemId === parent?.id);
                                if(children.length && children.some(profile=>profile.type!=="bm")){
                                  children.forEach((profile,idx)=>rows.push({
                                    key: `combo-${profile.id}`, name: `${it.name} • Unidade ${q+1} / Item ${idx+1}`,
                                    subtitle: profile.name, price: it.price, totalPrice: it.price, itemId: it.id,
                                    stockItemId: parent?.id, unitNumber:q+1, comboStockItemId:profile.id,
                                    isBlocked: parent?.status==="bloqueado", isReplaced:!!profile.isReplaced,
                                    replacedAt:profile.isReplaced?(it.replacedAt||null):null, isBm:profile.type==="bm", isPage:false,isProxy:false,hidePrice:true,
                                  }));
                                } else {
                                  rows.push({
                                    key:`combo-unit-${it.id}-${q}`,name:`${it.name} • Unidade ${q+1}`,subtitle:children.length?`${children.length} BMs neste combo`:`Unidade ${q+1} de ${it.quantity}`,
                                    price:it.price,totalPrice:it.price,itemId:it.id,stockItemId:parent?.id,unitNumber:q+1,
                                    isBlocked:parent?.status==="bloqueado",isReplaced:!!it.isReplaced,replacedAt:it.replacedAt||null,isBm,isPage,isProxy,
                                  });
                                }
                              }
                            });
                          } else if (isProxy) {
                            // Proxies: grouped row linking to subscriptions
                            rows.push({
                              key: `proxy-group`,
                              name: item.name,
                              subtitle: totalQty > 1 ? `${totalQty} proxies — ver em Assinaturas` : 'Gerenciar em Assinaturas',
                              price: totalPrice,
                              totalPrice: totalPrice,
                              itemId: item.id,
                              isBlocked: false,
                              isReplaced: false,
                              replacedAt: null,
                              isBm: false,
                              isPage: false,
                              isProxy: true,
                            });
                          } else {
                            // Expand normal items (BMs, Pages, Profiles, etc.) — one row per unit so each has its own "Detalhes"
                            const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
                            let unitIndex = 0;
                            items.forEach(it => {
                              if(it.quantity>1 && !it.unitStocks?.length){
                                unitIndex+=it.quantity;
                                rows.push({key:`legacy-${it.id}`,name:it.name,subtitle:`${it.quantity} unidades • entrega do pedido`,price:it.price,totalPrice:it.price*it.quantity,itemId:it.id,isBlocked:!!it.isBlocked,isReplaced:!!it.isReplaced,replacedAt:it.replacedAt||null,isBm,isPage,isProxy});
                                return;
                              }
                              for (let q = 0; q < it.quantity; q++) {
                                unitIndex += 1;
                                rows.push({
                                  key: `unit-${it.id}-${q}`,
                                  stockItemId: it.unitStocks?.[q]?.id,
                                  unitNumber: q+1,
                                  name: totalUnits > 1 ? `${it.name} • Item ${unitIndex}` : it.name,
                                  subtitle: totalUnits > 1
                                    ? `Unidade ${unitIndex} de ${totalUnits}`
                                    : (it.description || 'Unidade 1 de 1'),
                                  price: it.price,
                                  totalPrice: it.price,
                                  itemId: it.id,
                                  isBlocked: it.unitStocks?.[q] ? it.unitStocks[q].status==="bloqueado" : !!it.isBlocked,
                                  isReplaced: !!it.isReplaced,
                                  replacedAt: it.replacedAt || null,
                                  isBm,
                                  isPage,
                                  isProxy,
                                });
                              }
                            });
                          }
                        });

                        return rows.map(row => (
                          <div
                            key={row.key}
                            className="flex items-center gap-3 p-3 rounded-lg bg-muted/50 border border-border hover:border-primary/20 transition-colors"
                          >
                            <div className="w-10 h-10 rounded-lg shrink-0 flex items-center justify-center border bg-blue-500/10 border-blue-500/20">
                              <span className="material-symbols-outlined text-lg text-blue-400">inventory_2</span>
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <h5 className="text-foreground font-bold text-sm truncate">{row.name}</h5>
                                {row.isReplaced && (
                                  <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[8px] font-bold uppercase">
                                    <span className="material-symbols-outlined text-[9px]">swap_horiz</span>
                                    Reposto
                                  </span>
                                )}
                                {row.isBlocked && !row.isReplaced && (
                                  <span className="flex items-center gap-0.5 px-1 py-0.5 rounded bg-destructive/20 text-destructive border border-destructive/30 text-[8px] font-bold uppercase">
                                    <span className="material-symbols-outlined text-[9px]">block</span>
                                    Bloqueado
                                  </span>
                                )}
                              </div>
                              <p className="text-muted-foreground text-xs">
                                {row.isReplaced ? "Item reposto — verifique os novos dados em Detalhes" : row.subtitle}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-foreground font-bold text-sm">{row.hidePrice ? '' : `R$ ${row.price.toFixed(2).replace(".", ",")}`}</span>
                              {selectedOrder.status === "completed" && (
                                row.isSafeBm ? null : row.isProxy ? (
                                  <button
                                    onClick={() => navigate("/subscriptions")}
                                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-500 text-white font-semibold hover:bg-emerald-600 transition-colors text-xs shadow-sm"
                                  >
                                    <span className="material-symbols-outlined text-[14px]">wifi</span>
                                    Ver Assinatura
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => { const params = new URLSearchParams(); if(row.comboStockItemId) params.set("profile",row.comboStockItemId); if(row.stockItemId) params.set("stock_item_id",row.stockItemId); if(row.unitNumber) params.set("unit",String(row.unitNumber)); navigate(`/item-details/${encodeURIComponent(selectedOrder.code)}/${row.itemId}?${params.toString()}`); }}
                                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white text-black font-semibold hover:bg-white/90 transition-colors text-xs shadow-sm"
                                  >
                                    <span className="material-symbols-outlined text-[14px]">visibility</span>
                                    Detalhes
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        ));
                      })()}
                    </div>

                  {/* Payment & Summary */}
                  <div className="flex flex-col md:flex-row gap-4 pt-3 border-t border-border">
                    <div className="flex-1">
                      <h4 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">Pagamento</h4>
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-6 rounded flex items-center justify-center border ${effectiveStatus === "courtesy" ? "bg-violet-500/10 border-violet-500/20" : "bg-muted border-border"}`}>
                          <span className="material-symbols-outlined text-foreground text-[14px]">{effectiveStatus === "courtesy" ? "card_giftcard" : "credit_card"}</span>
                        </div>
                        <p className="text-foreground text-xs font-medium">
                          {effectiveStatus === "courtesy" ? "Cortesia" : (selectedOrder.payment_method || "PIX")} {selectedOrder.payment_last4 && `final ${selectedOrder.payment_last4}`}
                        </p>
                      </div>
                    </div>

                    <div className="w-full md:w-64 p-3 rounded-lg bg-muted/50 border border-border">
                      <div className="flex justify-between mb-1.5 text-xs">
                        <span className="text-muted-foreground">Subtotal</span>
                        <span className="text-foreground">R$ {subtotal.toFixed(2).replace(".", ",")}</span>
                      </div>
                      <div className="flex justify-between mb-1.5 text-xs">
                        <span className="text-muted-foreground">Desconto</span>
                        <span className="text-primary">- R$ {selectedOrder.discount.toFixed(2).replace(".", ",")}</span>
                      </div>
                      <div className="h-px bg-border my-2"></div>
                      <div className="flex justify-between items-center">
                        <span className="text-foreground font-bold text-sm">Total</span>
                        <span className="text-lg font-bold text-primary">R$ {selectedOrder.total.toFixed(2).replace(".", ",")}</span>
                      </div>
                    </div>
                  </div>

                  {/* Finalizar Pedido button for pending orders */}
                  {selectedOrder.status === "processing" && (
                    <div className="pt-3 border-t border-border">
                      <button
                        onClick={() => navigate(`/checkout?order=${selectedOrder.id}`)}
                        className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-sm transition-all shadow-glow hover:scale-[1.02] active:scale-[0.98]"
                      >
                        <span className="material-symbols-outlined text-[18px]">shopping_cart_checkout</span>
                        Finalizar Pedido
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
