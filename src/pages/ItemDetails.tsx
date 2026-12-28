import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Loader2 } from "lucide-react";
import { PlatformFeedback } from "@/components/PlatformFeedback";
import ExchangePaymentGate from "@/components/ExchangePaymentGate";
import WarmingTrackerModal from "@/components/admin/WarmingTrackerModal";
import { extractBmNameFromInput, extractBmUrlFromInput } from "@/lib/bm-link";
import { isImpersonationTab, getStoredAdminAccessToken } from "@/lib/admin-session";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { formatBlocoContent, resolveComboChildren, normalizeComboChild, downloadBlockFiles, safeBlockName, serializeBlockValue, comboBlockFileName, blockArchiveName } from "@/lib/combo-blocks";

interface StockData {
  emailAcesso?: string;
  emailAlternativo?: string;
  fbToken?: string;
  senha?: string;
  senhaEmail?: string;
  token2fa?: string;
  cookies?: string;
  descricao?: string;
  nomePerfil?: string;
  dataNascimento?: string;
  genero?: string;
  linkDocumento?: string;
  tempoPlataforma?: string;
  statusAtual?: string;
  foto_url?: string;
  linkPerfil?: string;
   idPerfil?: string;
   perfilBackup?: string;
   perfilMatriz?: string;
}

const extractBmInviteLink = (value?: string | null) => {
  return extractBmUrlFromInput(value);
};

const extractBmNameFromRaw = (value?: string | null): string => {
  if (!value) return "";
  const extracted = extractBmNameFromInput(value);
  if (extracted) return extracted;
  // Take everything before the URL and clean separators (|, tab, colon, dash)
  const before = value.split(/https?:\/\//)[0] || "";
  const parts = before.split(/[|\t]/).map((p) => p.trim()).filter(Boolean);
  // Prefer a non-numeric-only part (real name like "Bm Fbflix 9692")
  const named = parts.find((p) => !/^\d+$/.test(p));
  const chosen = named || parts[parts.length - 1] || "";
  return chosen.replace(/[\s:\-|]+$/, "").trim();
};

const isGenericBmName = (value?: string | null) => {
  const name = value?.trim() || "";
  if (!name) return true;
  return /^bm$/i.test(name) || /^bm\s*#?\d+$/i.test(name) || /^bm\s+\d+\s+do\s+combo$/i.test(name);
};

export default function ItemDetails() {
  const navigate = useNavigate();
  const { orderId, itemId } = useParams();
  const [searchParams] = useSearchParams();
  const comboProfileId = searchParams.get("profile"); // specific child stock_item_id
  const requestedStockItemId = searchParams.get("stock_item_id");
  const requestedUnit = searchParams.get("unit");
  const [showPassword, setShowPassword] = useState(false);
  const [showAssetTerms, setShowAssetTerms] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [itemStatus, setItemStatus] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);
  const [isConfirmedOk, setIsConfirmedOk] = useState(false);
  const [loading, setLoading] = useState(true);
  const [acceptedDisclaimer, setAcceptedDisclaimer] = useState(false);
  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [disclaimerChecked, setDisclaimerChecked] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [stockItemId, setStockItemId] = useState<string | null>(null);

   const [lauthEmail, setLauthEmail] = useState("");
   const [deliveringLauth, setDeliveringLauth] = useState(false);
   const [lauthDelivered, setLauthDelivered] = useState(false);
  const [lauthDeliveredAt, setLauthDeliveredAt] = useState<string | null>(null);

  const [order, setOrder] = useState<any>(null);
  const [orderItem, setOrderItem] = useState<any>(null);
  const [stockData, setStockData] = useState<StockData>({});
  const [product, setProduct] = useState<any>(null);
  const [bmLinks, setBmLinks] = useState<string[]>([]);
  const [bmNames, setBmNames] = useState<string[]>([]);
  const [profileLinks, setProfileLinks] = useState<string[]>(['']);
  const [allOnOneProfile, setAllOnOneProfile] = useState(false);
  const [pageRequested, setPageRequested] = useState(false);
  const [pageLinkInvalid, setPageLinkInvalid] = useState(false);
  const [pageLinkInvalidReason, setPageLinkInvalidReason] = useState<string | null>(null);
  const [pageConfirmedByAdmin, setPageConfirmedByAdmin] = useState(false);
  const [pageName, setPageName] = useState<string | null>(null);
  const [pageReceivedByClient, setPageReceivedByClient] = useState(false);
  const [confirmingReceipt, setConfirmingReceipt] = useState(false);
  const [exchangePendingPayment, setExchangePendingPayment] = useState<{ amount: number; original_product: string; created_at: string; ready?: boolean } | null>(null);
  const [exchangeLocked, setExchangeLocked] = useState(false);
  const [requestingPage, setRequestingPage] = useState(false);
  const [clientFullName, setClientFullName] = useState<string | null>(null);
  const [isCombo, setIsCombo] = useState(false);
  const [comboChildren, setComboChildren] = useState<ReturnType<typeof normalizeComboChild>[]>([]);
  const [downloadingBlock, setDownloadingBlock] = useState(false);
  const [isStaff, setIsStaff] = useState(false);
  const [showWarmingTracker, setShowWarmingTracker] = useState(false);
  const [orderUserId, setOrderUserId] = useState<string | null>(null);
  // Countdown from order created_at + 24h
  const [countdown, setCountdown] = useState({ hours: 0, minutes: 0, seconds: 0 });
  // Warranty countdown from order created_at + 7 days
  const [warrantyCountdown, setWarrantyCountdown] = useState({ days: 0, hours: 0, minutes: 0, seconds: 0 });

  useEffect(() => {
    async function fetchData() {
      setLoading(true);
      setOrderItem(null);
      setStockItemId(null);
      setStockData({});
      setIsCombo(false);
      setComboChildren([]);
      setBmLinks([]);
      setBmNames([]);
      setIsBlocked(false);
      setIsConfirmedOk(false);
      if (!orderId || !itemId) { setLoading(false); return; }

      const decodedCode = decodeURIComponent(orderId);

      // Fetch order by code
      const { data: orderData } = await supabase
        .from("orders")
        .select("*")
        .eq("code", decodedCode)
        .single();

      if (!orderData) { setLoading(false); return; }
      setOrder(orderData);
      setOrderUserId(orderData.user_id);

      // Check if current user is staff (admin view) — also detect impersonation mode
      const isImpersonating = sessionStorage.getItem("fbflix_impersonation_tab") === "1";
      if (isImpersonating) {
        setIsStaff(true);
      } else {
        const { data: { user: currentUser } } = await supabase.auth.getUser();
        if (currentUser) {
          const { data: staffCheck } = await supabase.rpc("is_staff", { _user_id: currentUser.id });
          if (staffCheck) setIsStaff(true);
        }
      }

      // Fetch order item
      const { data: itemData } = await (supabase as any)
        .rpc("asset_list_order_items", { p_order_ids: [orderData.id] })
        .select("*")
        .eq("id", itemId)
        .eq("order_id", orderData.id)
        .single();

      if (!itemData) { setLoading(false); return; }
      setOrderItem(itemData);

      const orderItemDeliveryData =
        itemData.delivery_data && typeof itemData.delivery_data === "object"
          ? (itemData.delivery_data as StockData & Record<string, any>)
          : null;

      // Check delivery_data on order_item first
      if (orderItemDeliveryData) {
        if (orderItemDeliveryData.pageRequestedAt) {
          setPageRequested(true);
          if (orderItemDeliveryData.pageProfileLinks) setProfileLinks(orderItemDeliveryData.pageProfileLinks);
          if (orderItemDeliveryData.allOnOneProfile) setAllOnOneProfile(orderItemDeliveryData.allOnOneProfile);
        }
        if (orderItemDeliveryData.pageLinkInvalid) {
          setPageRequested(false);
          setPageLinkInvalid(true);
          setPageLinkInvalidReason(orderItemDeliveryData.pageLinkInvalidReason || null);
          if (orderItemDeliveryData.pageProfileLinks) setProfileLinks(orderItemDeliveryData.pageProfileLinks);
        }
        if (orderItemDeliveryData.pageConfirmedAt) {
          setPageConfirmedByAdmin(true);
          if (orderItemDeliveryData.pageName) setPageName(orderItemDeliveryData.pageName);
        }
        if (orderItemDeliveryData.pageReceivedByClient) {
          setPageReceivedByClient(true);
        }
        // Restore disclaimer from DB
        if (orderItemDeliveryData._credentials_accessed_at) {
          setAcceptedDisclaimer(true);
        }
        if (orderItemDeliveryData._exchange_pending_payment) {
          setExchangePendingPayment(orderItemDeliveryData._exchange_pending_payment);
        }
        if (orderItemDeliveryData._exchange_locked) {
          setExchangeLocked(true);
        }

        if (orderItemDeliveryData.lauthDeliveredAt) {
          setLauthDelivered(true);
          setLauthDeliveredAt(orderItemDeliveryData.lauthDeliveredAt);
          if (orderItemDeliveryData.lauthRecipientEmail) {
            setLauthEmail(orderItemDeliveryData.lauthRecipientEmail);
          }
        }
      }
      // Also check localStorage as fallback
      if (!acceptedDisclaimer && orderId && localStorage.getItem(`disclaimer_accepted_${decodedCode}`) === "true") {
        setAcceptedDisclaimer(true);
      }

      // Double-check page_requests table as fallback
      const { data: existingReq } = await supabase
        .from("page_requests")
        .select("id, status")
        .eq("order_item_id", itemId)
        .limit(1);
      if (existingReq && existingReq.length > 0) {
        if (existingReq[0].status === 'invalid_link') {
          setPageRequested(false);
          setPageLinkInvalid(true);
        } else {
          setPageRequested(true);
        }
        if (existingReq[0].status === 'confirmed') {
          setPageConfirmedByAdmin(true);
        }
      }

      // Fetch linked stock_item (including combo children)
      const { data: stockItems, error: stockError } = await (supabase as any)
        .rpc("asset_list_stock_items", { p_order_item_ids: [itemId] })
        .select("*")
        .eq("order_item_id", itemId)
        .is("deleted_at", null)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      const parents = (stockItems || []).filter(s => !s.parent_id);
      const multiUnit = parents.length > 1 || Number(itemData.quantity || 1) > 1;
      const unitIndex = requestedUnit === null ? null : Number(requestedUnit) - 1;
      const snapshots: Record<string, any>[] = Array.isArray(orderItemDeliveryData?.units) ? orderItemDeliveryData.units : [];
      const matchingParent = comboProfileId ? parents.find(s => stockItems?.some(child => child.parent_id === s.id && child.id === comboProfileId)) : undefined;
      const preferredStockItem = parents.find(s =>
        (!!orderItemDeliveryData?.idPerfil && s.identification === orderItemDeliveryData.idPerfil) ||
        (!!orderItemDeliveryData?.linkPerfil && s.identification_link === orderItemDeliveryData.linkPerfil));
      const mainStockItem = requestedStockItemId
        ? parents.find(s => s.id === requestedStockItemId)
        : unitIndex !== null
          ? parents[unitIndex]
          : matchingParent || (multiUnit ? parents[0] : preferredStockItem || parents[0] || stockItems?.[0]);
      const invalidUnit = unitIndex !== null && (!Number.isInteger(unitIndex) || unitIndex < 0 || unitIndex >= Number(itemData.quantity || 1));
      if (stockError || invalidUnit || (requestedStockItemId && !mainStockItem) || (multiUnit && (!mainStockItem || (!requestedStockItemId && unitIndex === null && !matchingParent))) || (requestedUnit !== null && Number(itemData.quantity || 1)>1 && !mainStockItem)) {
        setOrderItem(null); setStockData({}); setLoading(false); return;
      }
      const selectedSnapshot = mainStockItem ? snapshots.find(u => u.stock_item_id === mainStockItem.id) : undefined;
      const unitDelivery = selectedSnapshot || (multiUnit ? undefined : orderItemDeliveryData);

      {
        // Keep the existing order-scoped lookup; use only the already-authorized delivery snapshot as fallback.
        let linkedChildren = mainStockItem ? stockItems?.filter((s: any) => s.parent_id === mainStockItem.id) || [] : [];
        
        // The order-linked rows are authoritative; never include unassigned stock children.
        // A legacy snapshot is allowed only when no current parent/child rows exist.
        const children = resolveComboChildren(linkedChildren, mainStockItem ? undefined : unitDelivery?.comboItems);
        if (mainStockItem?.type === "combo" && !children.length) {
          setOrderItem(null); setStockData({}); setLoading(false);
          toast.error("Itens deste combo ainda não vinculados ao pedido. Contate o suporte.");
          return;
        }
        if (comboProfileId && !children.some(child => child.id === comboProfileId)) {
          setOrderItem(null); setLoading(false); return;
        }

        // If a specific combo profile is requested, show only that child as the main item
        if (comboProfileId && children.length > 0) {
          const targetChild = children.find((c: any) => c.id === comboProfileId);
          if (targetChild) {
            setStockItemId(targetChild.stockItemId);
            if (targetChild.status === "bloqueado" || mainStockItem?.status === "bloqueado") setIsBlocked(true);
            if (targetChild.status === "ok") setIsConfirmedOk(true);
            const childData = (targetChild.data && typeof targetChild.data === "object") ? { ...targetChild.data } as StockData : {} as StockData;
            if (targetChild.identification_link) childData.linkPerfil = targetChild.identification_link;
            if (targetChild.identification) childData.idPerfil = targetChild.identification;
            setStockData(childData);
            // Don't set isCombo - show as individual profile
            setIsCombo(false);
            setComboChildren([]);
          }
        } else {
          // Default behavior: merge stock data with order_item delivery_data, giving precedence to the replacement data
          setStockItemId(mainStockItem?.id || null);
          if (mainStockItem?.status === "bloqueado") setIsBlocked(true);
          if (mainStockItem?.status === "ok") setIsConfirmedOk(true);

          const baseData = (mainStockItem?.data && typeof mainStockItem.data === "object") ? { ...(mainStockItem.data as StockData) } : {} as StockData;
          if (mainStockItem?.identification_link && !baseData.linkPerfil) baseData.linkPerfil = mainStockItem.identification_link;
          if (mainStockItem?.identification && !baseData.idPerfil) baseData.idPerfil = mainStockItem.identification;

          const mergedData = { ...baseData } as StockData & Record<string, any>;

          if (unitDelivery) {
            Object.entries(unitDelivery).forEach(([key, value]) => {
              if (key !== "units" && key !== "comboItems" && key !== "stock_item_ids" && value !== undefined && value !== null && value !== "" && (!multiUnit || mergedData[key] == null || mergedData[key] === "")) {
                mergedData[key] = value;
              }
            });
          }

          setStockData(mergedData);

          if (mainStockItem?.type === "combo" || children.length > 0) {
            setIsCombo(true);
            setComboChildren(children);

            // BM combo: aggregate all child BM links + surface perfil matriz from first child
            const bmChildren = children.filter((c: any) => c.type === "bm");
            if (bmChildren.length > 0 && bmChildren.length === children.length) {
              const links: string[] = [];
              const namesByLink = new Map<string, string>();
              bmChildren.forEach((c: any) => {
                const childData = (c.data && typeof c.data === "object") ? c.data : {};
                const fallbackName =
                  extractBmNameFromRaw(childData.rawBmInput || "") ||
                  childData.nomeBM ||
                  (!isGenericBmName(c.name) ? c.name : "");
                const rawLines = childData.rawBmInput || c.identification_link || childData.linkBM || "";
                String(rawLines).split("\n").forEach((line: string) => {
                  const trimmed = extractBmInviteLink(line);
                  if (!trimmed) return;
                  links.push(trimmed);
                  const lineName = extractBmNameFromRaw(line) || fallbackName;
                  if (lineName && !namesByLink.get(trimmed)) namesByLink.set(trimmed, lineName);
                });
              });
              const unique = [...new Set(links.map((l) => l.trim()).filter(Boolean))];
              if (unique.length > 0) {
                setBmLinks(unique);
                setBmNames(unique.map((link) => namesByLink.get(link) || ""));
              }

              const firstChildData = (bmChildren[0]?.data && typeof bmChildren[0].data === "object")
                ? bmChildren[0].data
                : {};
              if ((firstChildData as any).perfilMatriz && !mergedData.perfilMatriz) {
                mergedData.perfilMatriz = (firstChildData as any).perfilMatriz;
                setStockData({ ...mergedData });
              }
            }
          }
        }
      }
      // Fetch product info
      if (itemData.product_id) {
        const { data: prod } = await supabase
          .from("products")
          .select("*")
          .eq("id", itemData.product_id)
          .single();
        if (prod) {
          setProduct(prod);

          // If product is BM type, fetch all BM links for this order
          if (prod.icon_type === "bm") {
            const collectedLinks: string[] = [];
            // Map url -> best name found across all sources
            const nameByUrl = new Map<string, string>();
            const registerLine = (line: string, fallbackName?: string | null) => {
              const url = extractBmInviteLink(line);
              if (!url) return;
              collectedLinks.push(url);
              const fallback = !isGenericBmName(fallbackName) ? (fallbackName?.trim() || "") : "";
              const name = extractBmNameFromRaw(line) || fallback || "";
              if (name && !nameByUrl.get(url)) nameByUrl.set(url, name);
            };

            // For a selected unit, never aggregate siblings or other stock units.
            if (multiUnit || requestedStockItemId || requestedUnit !== null || comboProfileId) {
              const sources = comboProfileId ? (stockItems || []).filter(s => s.id === comboProfileId) : (stockItems || []).filter(s => s.id === mainStockItem?.id || s.parent_id === mainStockItem?.id);
              for (const s of sources) {
                const d = (s.data && typeof s.data === "object" ? s.data : {}) as Record<string, any>;
                for (const value of [s.identification_link,d.rawBmInput,d.linkBM,d.linkPerfil,...(Array.isArray(d.bmLinks)?d.bmLinks:[])]) {
                  if(typeof value==="string") value.split("\n").forEach(line=>registerLine(line,d.nomeBM||s.name));
                }
              }
              if (sources.length===0 && !multiUnit && unitDelivery) {
                for (const value of [unitDelivery.linkPerfil,unitDelivery.rawBmInput,unitDelivery.linkBM,...(Array.isArray(unitDelivery.bmLinks)?unitDelivery.bmLinks:[])]) if(typeof value==="string") value.split("\n").forEach(line=>registerLine(line,unitDelivery.nomeBM));
              }
              const distinct = [...new Set(collectedLinks)];
              if(distinct.length){setBmLinks(distinct);setBmNames(distinct.map(link=>nameByUrl.get(link)||""));}
            } else {
            // Aggregate BM links from all items of THIS order that share the same product
            let allOrderItems: any[] = [{ id: itemData.id, delivery_data: itemData.delivery_data }];
            const { data: siblingItems } = await (supabase as any)
              .rpc("asset_list_order_items", { p_order_ids: [orderData.id] })
              .select("id, product_id, delivery_data, created_at")
              .eq("order_id", orderData.id)
              .eq("product_id", itemData.product_id)
              .order("created_at", { ascending: true });
            if (siblingItems?.length) {
              allOrderItems = siblingItems;
            }

            if (allOrderItems?.length) {
              const itemIds = allOrderItems.map((oi: any) => oi.id);

              // 1. delivery_data.bmLinks, linkPerfil, rawBmInput across all items
              allOrderItems.forEach((oi: any) => {
                const dd = oi.delivery_data;
                if (!dd || typeof dd !== "object") return;
                if (Array.isArray(dd.bmLinks)) dd.bmLinks.forEach((l: string, idx: number) => registerLine(l, Array.isArray(dd.bmNames) ? dd.bmNames[idx] : dd.nomeBM));
                if (typeof dd.linkPerfil === "string") dd.linkPerfil.split("\n").forEach((line: string) => registerLine(line));
                if (typeof dd.rawBmInput === "string") dd.rawBmInput.split("\n").forEach((line: string) => registerLine(line));
                if (typeof dd.identification_link === "string") dd.identification_link.split("\n").forEach((line: string) => registerLine(line));
              });

              // 2. stock_items identification_link + saved data across all items
              const { data: bmStockItems } = await (supabase as any)
                .rpc("asset_list_stock_items", { p_order_item_ids: itemIds })
                .select("identification_link, data, name")
                .in("order_item_id", itemIds)
                .eq("type", "bm");

              if (bmStockItems?.length) {
                bmStockItems.forEach((s: any) => {
                  const itemData = s.data && typeof s.data === "object" ? s.data : {};
                  const fallbackName =
                    extractBmNameFromRaw(itemData.rawBmInput || "") ||
                    itemData.nomeBM ||
                    itemData.nomeProduto ||
                    (!isGenericBmName(s.name) ? s.name : "");
                  if (typeof s.identification_link === "string") {
                    s.identification_link.split("\n").forEach((line: string) => registerLine(line, fallbackName));
                  }
                  if (itemData && typeof itemData === "object") {
                    if (typeof itemData.rawBmInput === "string") itemData.rawBmInput.split("\n").forEach((line: string) => registerLine(line, fallbackName));
                    if (typeof itemData.linkPerfil === "string") itemData.linkPerfil.split("\n").forEach((line: string) => registerLine(line, fallbackName));
                    if (typeof itemData.linkBM === "string") itemData.linkBM.split("\n").forEach((line: string) => registerLine(line, fallbackName));
                    if (Array.isArray(itemData.bmLinks)) itemData.bmLinks.forEach((l: string, idx: number) => registerLine(l, Array.isArray(itemData.bmNames) ? itemData.bmNames[idx] : fallbackName));
                  }
                  // Fallback: pair stock_items.name with its URL (ignore generic "BM #N")
                  if (fallbackName && typeof s.identification_link === "string") {
                    const u = extractBmInviteLink(s.identification_link);
                    if (u && !nameByUrl.get(u)) nameByUrl.set(u, String(fallbackName));
                  }
                });
              }
            }

            const seen = new Set<string>();
            const uniqueLinks: string[] = [];
            const uniqueNames: string[] = [];
            collectedLinks.forEach((l) => {
              const t = l.trim();
              if (!t || seen.has(t)) return;
              seen.add(t);
              uniqueLinks.push(t);
              uniqueNames.push(nameByUrl.get(t) || "");
            });
            if (uniqueLinks.length > 0) {
              setBmLinks(uniqueLinks);
              setBmNames(uniqueNames);
            }
            }
          }
        }
      }

      // Calculate countdown (24h from order creation)
      const deadline = new Date(orderData.created_at).getTime() + 24 * 60 * 60 * 1000;
      const remaining = Math.max(0, deadline - Date.now());
      const totalSec = Math.floor(remaining / 1000);
      setCountdown({
        hours: Math.floor(totalSec / 3600),
        minutes: Math.floor((totalSec % 3600) / 60),
        seconds: totalSec % 60,
      });

      // Calculate warranty countdown (7 days from order creation)
      const warrantyDeadline = new Date(orderData.created_at).getTime() + 7 * 24 * 60 * 60 * 1000;
      const warrantyRemaining = Math.max(0, warrantyDeadline - Date.now());
      const wTotalSec = Math.floor(warrantyRemaining / 1000);
      setWarrantyCountdown({
        days: Math.floor(wTotalSec / 86400),
        hours: Math.floor((wTotalSec % 86400) / 3600),
        minutes: Math.floor((wTotalSec % 3600) / 60),
        seconds: wTotalSec % 60,
      });

      // Fetch client name for feedback
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: profileData } = await supabase
          .from("profiles")
          .select("full_name, lauth_email, lauth_enabled")
          .eq("user_id", user.id)
          .maybeSingle();
          
        if (profileData?.full_name) setClientFullName(profileData.full_name);
        
        // Pre-fill lauth email if not already set from delivery data
        setLauthEmail(prev => {
          if (prev) return prev;
          return profileData?.lauth_email || "";
        });
      }

      setLoading(false);
    }
    fetchData();
  }, [orderId, itemId, comboProfileId, requestedStockItemId, requestedUnit]);

  // Realtime: listen for delivery_data updates (admin confirming page)
  useEffect(() => {
    if (!itemId) return;
    const channel = supabase
      .channel(`order-item-${itemId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "order_items", filter: `id=eq.${itemId}` }, (payload) => {
        const dd = (payload.new as any).delivery_data;
        if (dd && typeof dd === "object") {
          if (dd.pageConfirmedAt && !pageConfirmedByAdmin) {
            setPageConfirmedByAdmin(true);
            if (dd.pageName) setPageName(dd.pageName);
          }
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [itemId, pageConfirmedByAdmin]);

  // Countdown timer
  useEffect(() => {
    const timer = setInterval(() => {
      setCountdown(prev => {
        let { hours, minutes, seconds } = prev;
        if (seconds > 0) seconds--;
        else if (minutes > 0) { minutes--; seconds = 59; }
        else if (hours > 0) { hours--; minutes = 59; seconds = 59; }
        return { hours, minutes, seconds };
      });
      setWarrantyCountdown(prev => {
        let { days, hours, minutes, seconds } = prev;
        if (seconds > 0) seconds--;
        else if (minutes > 0) { minutes--; seconds = 59; }
        else if (hours > 0) { hours--; minutes = 59; seconds = 59; }
        else if (days > 0) { days--; hours = 23; minutes = 59; seconds = 59; }
        return { days, hours, minutes, seconds };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopied(field);
    setTimeout(() => setCopied(null), 2000);
  };

  const requireDisclaimer = useCallback((action: () => void) => {
    if (acceptedDisclaimer) {
      action();
    } else {
      setPendingAction(() => action);
      setShowDisclaimer(true);
    }
  }, [acceptedDisclaimer]);

  const handleDisclaimerConfirm = async () => {
    setAcceptedDisclaimer(true);
    if (orderId) {
      localStorage.setItem(`disclaimer_accepted_${orderId}`, "true");
    }
    // Persist credential access timestamp in delivery_data
    if (itemId && orderItem) {
      try {
        const currentData = (orderItem.delivery_data && typeof orderItem.delivery_data === "object")
          ? orderItem.delivery_data as Record<string, any>
          : {};
        await supabase.from("order_items").update({
          delivery_data: { ...currentData, _credentials_accessed_at: new Date().toISOString() },
        }).eq("id", itemId);
      } catch (err) {
        console.error("Failed to persist credential access:", err);
      }
    }
    setShowDisclaimer(false);
    setDisclaimerChecked(false);
    if (pendingAction) {
      pendingAction();
      setPendingAction(null);
    }
  };

  const handleLauthTransfer = async () => {
    const profileId = stockData.idPerfil;
    
    if (!lauthEmail.trim() || !itemId || !profileId) {
      toast.error("Dados insuficientes para transferência.");
      return;
    }

    setDeliveringLauth(true);
    try {
      const { data, error } = await supabase.functions.invoke("lauth-transfer", {
        body: {
          itemId,
          profileId,
          email: lauthEmail.trim(),
        },
      });

      if (error) throw error;

      if (data?.success) {
        setLauthDelivered(true);
        const now = new Date().toISOString();
        setLauthDeliveredAt(now);
        toast.success("Perfil enviado com sucesso para seu Lauth!");
        
        // Update delivery_data to persist status
        const { data: item } = await supabase
          .from("order_items")
          .select("delivery_data")
          .eq("id", itemId)
          .single();
          
        await supabase.from("order_items").update({
          delivery_data: {
            ...(item?.delivery_data as any || {}),
            lauthDeliveredAt: now,
            lauthRecipientEmail: lauthEmail.trim()
          }
        }).eq("id", itemId);
      } else {
        toast.error(data?.message || "Erro ao transferir perfil. Verifique se o e-mail está correto no Lauth.");
      }
    } catch (err: any) {
      console.error("Lauth transfer error:", err);
      toast.error(err.message || "Erro na integração com Lauth.");
    } finally {
      setDeliveringLauth(false);
    }
  };

  const totalSeconds = countdown.hours * 3600 + countdown.minutes * 60 + countdown.seconds;
  const progressPercent = (totalSeconds / (24 * 3600)) * 100;

  const formatDate = (d: string) => new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });

  const itemName = comboProfileId && stockData.nomePerfil
    ? `${orderItem?.name || product?.name || "Item"} • ${stockData.nomePerfil}`
    : (orderItem?.name || product?.name || "Item");
  const bmMatrixProfile = stockData.perfilMatriz || stockData.perfilBackup || "";
  // Fallback: produtos de e-mail antigos guardam credenciais em "email:senha" em dadosAdicionais/idPerfil
  const _rawCombo = (stockData as any).dadosAdicionais || (stockData as any).idPerfil || "";
  const _comboMatch = typeof _rawCombo === "string" && _rawCombo.includes(":") && _rawCombo.includes("@")
    ? _rawCombo.split(":")
    : null;
  const _fallbackEmail = _comboMatch ? _comboMatch[0].trim() : "";
  const _fallbackSenha = _comboMatch ? _comboMatch.slice(1).join(":").trim() : "";
  const email = stockData.emailAcesso || _fallbackEmail || "—";
  const emailAlternativo = stockData.emailAlternativo || (stockData as any).alternateEmail || (stockData as any).alternative_email || "—";
  const senha = stockData.senha || _fallbackSenha || "—";
  const senhaEmail = stockData.senhaEmail || "—";
  const token2fa = stockData.token2fa || "—";
  const descricao = stockData.descricao || product?.description || "";
  const tags = product?.tags || [];
   const isInstagram = product?.name?.toLowerCase().includes("instagram") || orderItem?.name?.toLowerCase().includes("instagram") || (product?.tags || []).some(t => String(t).toLowerCase().includes("insta"));
   // Only treat as BM-only product when explicitly marked as such, or when the name has no "perfil" context.
   // Profiles that ship with a BM installed (e.g. "Perfil CA5 com bm 1.3k", "P 1 - sem bm") must NOT be detected as BM.
   const _combinedName = `${product?.name || ""} ${orderItem?.name || ""}`.toLowerCase();
   const _mentionsPerfil = _combinedName.includes("perfil");
   // Nomenclatura de perfis: "P 1", "P2", "P 3 - Com 2 bm", "P5 Elite"...
   const _isProfileCode = /(^|\s)p\s?\d+(\s|$|-)/.test(_combinedName);
   const _isProfileType = product?.icon_type === "perfil";
   // "sem bm" / "com 2 bm" descrevem o perfil, não indicam produto BM
   const _bmIsQualifier = /(sem|com|c\/|s\/)\s*\d*\s*bms?(\s|$)/.test(_combinedName);
   const isBM =
     !isInstagram &&
     !_mentionsPerfil &&
     !_isProfileCode &&
     !_isProfileType &&
     (product?.icon_type === "bm" || (/(^|\s)bm(\s|$)/.test(_combinedName) && !_bmIsQualifier));

  const isComboProfileView = !!comboProfileId;
  const isPage = product?.icon_type === "page" && !isCombo && !isComboProfileView && !isInstagram;
  // E-mail simples: só login e senha, sem campos de perfil/2FA/esteira
  const _nameForEmail = `${product?.name || ""} ${orderItem?.name || ""}`.toLowerCase();
  const _tagsForEmail = (product?.tags || []).map((t: string) => String(t).toLowerCase());
  const isEmailOnly =
    !isBM && !isInstagram && !isPage &&
    (/(^|\s)e[-\s]?mail(\s|$)/.test(_nameForEmail) || _tagsForEmail.some((t) => t.includes("e-mail") || t.includes("email")));
  const itemQuantity = orderItem?.quantity || 1;

  const downloadBmBloco = () => {
    const content = bmLinks
      .map((link, i) => {
        const name = bmNames[i];
        return name ? `BM #${i + 1} | ${name}: ${link}` : `BM #${i + 1}: ${link}`;
      })
      .join("\n");
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${order?.code || "bm-links"}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadCookies = () => {
    if (!stockData.cookies) return;
    const blob = new Blob([serializeBlockValue(stockData.cookies)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cookies_${orderItem?.id || "backup"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadBloco = async (selectedChild?: ReturnType<typeof normalizeComboChild>) => {
    if (downloadingBlock || isBlocked || exchangeLocked || exchangePendingPayment || !order || !orderItem) return;
    if (selectedChild && (selectedChild.status === "bloqueado" || !comboChildren.some(c => c.id === selectedChild.id))) {
      toast.error("Este item não está disponível para download."); return;
    }
    setDownloadingBlock(true);
    try {
      const { data: tpl } = await supabase.from("block_templates" as any).select("content").eq("is_default", true).maybeSingle();
      const template = typeof (tpl as any)?.content === "string" ? (tpl as any).content : null;
      const orderDate = order.created_at ? formatDate(order.created_at) : undefined;
      if (isCombo && !comboProfileId) {
        const selected = (selectedChild ? [selectedChild] : comboChildren).filter(c => c.status !== "bloqueado" && c.type !== "bm");
        if (!selected.length) { toast.error("Nenhum perfil disponível para download neste combo."); return; }
        const files = selected.map((c, index) => ({
          name: selectedChild
            ? safeBlockName(c.identification || c.data.idPerfil || c.name, "perfil_" + (index + 1)) + ".txt"
            : comboBlockFileName(c.identification || c.data.idPerfil || c.name, index),
          content: formatBlocoContent(template, c.data, order.code, orderDate, c.name, isInstagram),
        }));
        await downloadBlockFiles(files, blockArchiveName(itemName, "combo"), !selectedChild);
        toast.success(selectedChild ? "Bloco do perfil baixado." : "ZIP gerado com " + files.length + " blocos disponíveis.");
      } else {
        await downloadBlockFiles([{
          name: safeBlockName(stockData.idPerfil || orderItem.id || order.code) + ".txt",
          content: formatBlocoContent(template, comboProfileId ? stockData : { ...stockData, descricao }, order.code, orderDate, itemName, isInstagram),
        }], itemName);
      }
    } catch {
      toast.error("Não foi possível gerar o download. Tente novamente.");
    } finally { setDownloadingBlock(false); }
  };

  const handleToggleBlocked = async () => {
    if (!stockItemId) return;
    // One-way action: once blocked by the client, it cannot be unblocked from this screen.
    if (isBlocked) {
      toast.error("Este item já foi marcado como bloqueado e não pode ser revertido. Entre em contato com o suporte se for um engano.");
      return;
    }
    const confirmed = window.confirm(
      "Tem certeza que deseja marcar este item como BLOQUEADO?\n\nApós confirmar, os dados de acesso serão ocultados, não será mais possível baixar o bloco/copiar dados, e esta ação NÃO poderá ser desfeita."
    );
    if (!confirmed) return;
    const newStatus = isBlocked ? "vendido" : "bloqueado";
    await supabase.from("stock_items").update({ status: newStatus }).eq("id", stockItemId);
    setIsBlocked(!isBlocked);
    toast.success("Item marcado como bloqueado. Dados ocultados.");
  };

  const [unblocking, setUnblocking] = useState(false);

  const handleAdminUnblock = async () => {
    if (!isStaff || !isBlocked || !stockItemId || !orderItem?.id || unblocking) return;
    if (!window.confirm("Após verificar que o perfil funciona, deseja desbloquear este item e restaurar o acesso do cliente aos dados e ao bloco de notas?")) return;
    setUnblocking(true);
    try {
      // Privileged action must use a verifiable ADMIN JWT — never the impersonation flag.
      // In "view as client" tabs the client session lives here; use the admin's own
      // session (kept by the admin tab) and let the server verify it (getUser + is_staff).
      let authHeader: Record<string, string> | undefined;
      if (isImpersonationTab()) {
        const adminSession = await getStoredAdminAccessToken();
        if (!adminSession) {
          throw new Error("Sua sessão de administrador não foi encontrada ou expirou. Abra o painel admin em outra aba, entre novamente e tente de novo.");
        }
        authHeader = { Authorization: `Bearer ${adminSession.token}` };
      } else {
        let { data: { session } } = await supabase.auth.getSession();
        if (!session || (session.expires_at ?? 0) * 1000 - Date.now() < 60_000) {
          const { data: refreshed } = await supabase.auth.refreshSession();
          session = refreshed.session ?? session;
        }
        if (!session) throw new Error("Sessão expirada. Faça login novamente como administrador.");
        const { data: realStaff } = await supabase.rpc("is_staff", { _user_id: session.user.id });
        if (realStaff !== true) {
          throw new Error(`A sessão ativa nesta aba (${session.user.email ?? "usuário"}) não é administradora.`);
        }
        authHeader = { Authorization: `Bearer ${session.access_token}` };
      }
      // Use a direct request for this privileged action: the shared Supabase
      // client is authenticated as the impersonated CUSTOMER in this tab.
      // Its functions.invoke may supply that customer's JWT instead.
      const token = authHeader?.Authorization?.replace(/^Bearer /, "");
      if (!token) throw new Error("Sessão administrativa indisponível.");
      const supabaseUrl = "https://mxnlerkeygfvdnznoxld.supabase.co";
      const anonKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
      if (!anonKey) throw new Error("Configuração pública do Supabase ausente.");
      const response = await fetch(`${supabaseUrl}/functions/v1/admin-unblock-stock-item`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: anonKey,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ stock_item_id: stockItemId, order_item_id: orderItem.id }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(`${data?.error || "Falha ao desbloquear item"} (${response.status})`);
      }
      if (!data?.success) throw new Error(data?.error || "Erro ao desbloquear");
      setIsBlocked(false);
      setIsConfirmedOk(false);
      toast.success("Item desbloqueado. O cliente já pode acessar os dados novamente.");
    } catch (error: any) {
      toast.error(error?.message || "Não foi possível desbloquear o item.");
    } finally {
      setUnblocking(false);
    }
  };

  const handleConfirmOk = async () => {
    if (!stockItemId) return;
    await supabase.from("stock_items").update({ status: "ok" }).eq("id", stockItemId);
    setIsConfirmedOk(true);
  };

  const handleToggleStatus = async () => {
    if (!stockItemId) return;
    const newStatus = itemStatus ? "aguardando" : "revisado";
    await supabase.from("stock_items").update({ status: newStatus }).eq("id", stockItemId);
    setItemStatus(!itemStatus);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-8 text-primary animate-spin" />
      </div>
    );
  }

  if (!order || !orderItem) {
    return (
      <div className="text-center py-20 space-y-4">
        <span className="material-symbols-outlined text-[48px] text-muted-foreground">error</span>
        <p className="text-muted-foreground text-lg">Item não encontrado.</p>
        <button onClick={() => navigate("/orders")} className="px-4 py-2 rounded-lg bg-primary text-primary-foreground font-bold">
          Voltar para Pedidos
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3 animate-fade-in">
      {(orderItem?.delivery_data as any)?._manual_delivery && (
        <section className="rounded-xl border border-border bg-card p-4 space-y-3">
          <h2 className="text-sm font-bold text-foreground">Entrega manual do pedido</h2>
          {(() => {
            const d = orderItem.delivery_data as any;
            const files: { name: string; content: string }[] = Array.isArray(d.manualFiles)
              ? d.manualFiles : d.manualTxt ? [{ name: d.manualTxtName || "perfil.txt", content: d.manualTxt }] : [];
            return files.map((file, index) => (
              <div key={index} className="flex items-center justify-between gap-3 rounded-lg border border-border p-2">
                <span className="text-sm text-foreground truncate">{file.name}</span>
                <button type="button" className="px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold shrink-0" onClick={() => {
                  const blob = new Blob([file.content], { type: "text/plain;charset=utf-8" });
                  const href = URL.createObjectURL(blob);
                  const a = document.createElement("a"); a.href = href;
                  a.download = String(file.name || "perfil.txt").replace(/[^a-zA-Z0-9._-]/g, "_");
                  a.click(); URL.revokeObjectURL(href);
                }}>Baixar TXT</button>
              </div>
            ));
          })()}
          {(orderItem.delivery_data as any).manualBmLink && (
            <a href={(orderItem.delivery_data as any).manualBmLink} target="_blank" rel="noopener noreferrer" className="block text-sm text-primary underline break-all">Abrir link da BM</a>
          )}
        </section>
      )}
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs text-text-secondary mb-0.5">
            <a onClick={() => navigate("/orders")} className="hover:text-foreground transition-colors cursor-pointer">Meus Pedidos</a>
            <span className="material-symbols-outlined text-[12px]">chevron_right</span>
            <span className="text-foreground">Detalhes do Item</span>
          </div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-foreground tracking-tight">{itemName}</h1>
            {isBlocked && (
              <span className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-destructive/20 text-destructive border border-destructive/30 text-[10px] font-bold uppercase">
                <span className="material-symbols-outlined text-[12px]">block</span>
                Bloqueado
              </span>
            )}
            {isBlocked && isStaff && (
              <button
                type="button"
                onClick={handleAdminUnblock}
                disabled={unblocking}
                className="flex items-center gap-1 rounded-md border border-green-500/30 bg-green-500/10 px-2 py-0.5 text-[10px] font-bold text-green-400 hover:bg-green-500/20 disabled:opacity-50"
                title="Apenas administradores: restaurar acesso após verificar o perfil"
              >
                <span className="material-symbols-outlined text-[12px]">lock_open</span>
                {unblocking ? "Desbloqueando..." : "Desbloquear"}
              </button>
            )}
          </div>
        </div>
        <button onClick={() => navigate("/orders")} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg glass-panel text-foreground hover:bg-muted/50 transition-all text-sm group">
          <span className="material-symbols-outlined text-[16px] group-hover:-translate-x-1 transition-transform">arrow_back</span>
          <span>Voltar</span>
        </button>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column */}
        <div className="lg:col-span-8 flex flex-col gap-3">
          {/* Esteira de Aquecimento Disclaimer */}
          {stockData.idPerfil && !isBlocked && !isEmailOnly && (
            <div className="glass-panel rounded-xl p-4 border-amber-500/20 bg-amber-500/5">
              <div className="flex items-center gap-2 mb-3">
                <div className="w-8 h-8 rounded-lg bg-amber-500/20 flex items-center justify-center">
                  <span className="material-symbols-outlined text-amber-500 text-[20px]">shield</span>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-foreground">Garantia & Reposição</h3>
                  <p className="text-[10px] text-muted-foreground">Siga a esteira para manter sua garantia ativa</p>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-background/50 border border-amber-500/20">
                <p className="text-xs text-foreground leading-relaxed">
                  <strong className="text-amber-500">Atenção:</strong> para ter direito à <strong>garantia e reposição</strong> deste perfil, é obrigatório seguir todas as etapas da nossa <strong>Esteira de Aquecimento</strong> e as recomendações de uso. O não cumprimento das orientações invalida a reposição.
                </p>
                <a
                  href="https://fbflix.com.br/esteira-aquecimento"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 font-semibold px-2.5 py-1 rounded-md text-[11px] transition-all border border-amber-500/30"
                >
                  <span className="material-symbols-outlined text-[13px]">local_fire_department</span>
                  Acessar Esteira
                  <span className="material-symbols-outlined text-[13px]">arrow_forward</span>
                </a>
              </div>
            </div>
          )}

          {/* Item Details Card */}
          <div className="glass-panel rounded-xl p-4 relative overflow-hidden">
            <div className="flex justify-between items-center mb-3 pb-3 border-b border-border">
              <div>
                <span className="text-[10px] uppercase tracking-wider text-text-secondary font-bold">Pedido</span>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-mono font-bold text-foreground">{order.code}</h2>
                  <button 
                    onClick={() => copyToClipboard(order.code, 'orderCode')} 
                    className="p-1 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground"
                    title="Copiar código"
                  >
                    <span className="material-symbols-outlined text-[14px]">{copied === 'orderCode' ? 'check' : 'content_copy'}</span>
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="flex items-center gap-1 px-2 py-1 rounded-md bg-green-500/10 text-green-400 border border-green-500/20 text-[10px] font-bold uppercase">
                  <span className="w-1.5 h-1.5 rounded-full bg-green-400"></span>
                  {order.status === "completed" ? "Entregue" : order.status}
                </span>
                {isConfirmedOk && (
                  <span className="flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-[10px] font-bold uppercase">
                    <span className="material-symbols-outlined text-[12px]">check_circle</span>
                    Funcionando
                  </span>
                )}
                <span className="text-xs text-text-secondary">{formatDate(order.created_at)}</span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Description */}
              <div>
                <h3 className="text-sm font-bold text-foreground mb-2 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-primary text-[16px]">description</span>
                  Detalhes do Item
                </h3>
                {descricao && (
                  <p className="text-text-secondary text-xs leading-relaxed mb-2 whitespace-pre-line max-h-32 overflow-y-auto">{descricao}</p>
                )}
                {tags.length > 0 && (
                  <ul className="space-y-1">
                    {tags.map((tag: string, i: number) => (
                      <li key={i} className="flex items-center gap-1.5 text-xs text-text-secondary">
                        <span className="material-symbols-outlined text-primary text-[14px]">check_circle</span>
                        <span>{tag}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Access Data */}
              <div className="bg-muted/30 rounded-lg p-3 border border-border">
                {exchangePendingPayment ? (
                  <ExchangePaymentGate
                    itemId={itemId!}
                    orderId={order.id}
                    orderCode={order.code}
                    pendingPayment={exchangePendingPayment}
                    onPaymentComplete={() => {
                      setExchangePendingPayment(null);
                      setExchangeLocked(false);
                      window.location.reload();
                    }}
                  />
                ) : exchangeLocked ? (
                  <div className="rounded-xl border border-primary/30 bg-primary/5 p-5 text-center space-y-2">
                    <span className="material-symbols-outlined text-primary text-[32px]">lock</span>
                    <h3 className="text-sm font-bold text-foreground">Aguardando Pagamento</h3>
                    <p className="text-xs text-muted-foreground">
                      Este item será liberado automaticamente após o pagamento da diferença de valor da troca ser confirmado no outro item do pedido.
                    </p>
                  </div>
                ) : isBlocked ? (
                  <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-center space-y-2">
                    <span className="material-symbols-outlined text-destructive text-[32px]">block</span>
                    <h3 className="text-sm font-bold text-foreground">Item Bloqueado</h3>
                    <p className="text-xs text-muted-foreground">
                      Você marcou este item como bloqueado. Por motivos de segurança, os dados de acesso foram ocultados e não é mais possível baixar o bloco ou copiar credenciais.
                    </p>
                    <p className="text-[10px] text-muted-foreground/80">
                      Caso precise de reposição, abra um chamado no suporte com o código do pedido.
                    </p>
                  </div>
                ) : isBM ? (
                  <>
                    <h3 className="text-[10px] font-bold text-foreground mb-2 uppercase tracking-wider">Links das BMs</h3>
                    {bmMatrixProfile && (
                      <div className="mb-3 rounded-lg border border-primary/20 bg-primary/5 p-2.5">
                        <label className="text-[10px] text-text-secondary mb-0.5 block">Perfil Matriz</label>
                        <div className="flex items-center gap-1">
                          <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground truncate">
                            {bmMatrixProfile}
                          </code>
                          <button onClick={() => copyToClipboard(bmMatrixProfile, 'perfil-matriz')} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                            <span className="material-symbols-outlined text-[14px]">{copied === 'perfil-matriz' ? 'check' : 'content_copy'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                    {bmLinks.length === 0 ? (
                      <p className="text-text-secondary text-xs">Nenhum link disponível ainda.</p>
                    ) : bmLinks.length <= 20 ? (
                      <div className="space-y-2">
                        {bmLinks.map((link, i) => (
                          <div key={i}>
                            <label className="text-[10px] text-text-secondary mb-0.5 block">
                              BM #{i + 1}
                              {bmNames[i] ? <span className="text-text-secondary/70"> | {bmNames[i]}</span> : null}
                            </label>
                            <div className="flex items-center gap-1">
                              <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-green-400 truncate">
                                {link}
                              </code>
                              <button onClick={() => copyToClipboard(link, `bm-${i}`)} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                                <span className="material-symbols-outlined text-[14px]">{copied === `bm-${i}` ? 'check' : 'content_copy'}</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-text-secondary text-xs">{bmLinks.length} BMs neste pedido</p>
                        <button onClick={downloadBmBloco} className="w-full py-2 bg-muted/50 border border-border text-foreground font-semibold rounded-lg hover:bg-muted transition-all flex items-center justify-center gap-1.5 text-xs">
                          <span className="material-symbols-outlined text-[14px]">download</span>
                          Baixar todas as BMs ({bmLinks.length})
                        </button>
                      </div>
                    )}
                  </>
                ) : isPage ? (
                  <>
                    {pageRequested ? (
                      pageReceivedByClient ? (
                        <div className="text-center py-4 space-y-2">
                          <span className="material-symbols-outlined text-green-500 text-[32px]">verified</span>
                          <h3 className="text-sm font-bold text-foreground">Página Recebida!</h3>
                          <p className="text-xs text-muted-foreground">Você confirmou o recebimento da página{pageName ? ` "${pageName}"` : ''}. Obrigado!</p>
                        </div>
                      ) : pageConfirmedByAdmin ? (
                        <div className="space-y-3">
                          {/* Success header */}
                          <div className="text-center py-3 space-y-1">
                            <span className="material-symbols-outlined text-green-500 text-[28px]">send</span>
                            <h3 className="text-sm font-bold text-foreground">Página Enviada!</h3>
                            <p className="text-xs text-muted-foreground">
                              {pageName ? (
                                <>A página <strong className="text-foreground">"{pageName}"</strong> foi enviada para o perfil informado.</>
                              ) : (
                                <>Sua página foi enviada para o perfil informado.</>
                              )}
                            </p>
                          </div>

                          {/* Tutorial to accept */}
                          <div className="p-3 rounded-lg bg-primary/5 border border-primary/20">
                            <div className="flex items-start gap-2">
                              <span className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0">school</span>
                              <div>
                                <h3 className="text-xs font-bold text-foreground mb-1.5">Como aceitar sua página</h3>
                                <ol className="text-[11px] text-muted-foreground space-y-1.5 list-decimal list-inside">
                                  <li>Acesse o <strong className="text-foreground">Facebook</strong> e verifique o <strong className="text-foreground">sino de notificações</strong> 🔔. Procure por um convite da página{pageName ? ` "${pageName}"` : ''} e clique para aceitar.</li>
                                  <li>Se não encontrar na notificação, vá em <strong className="text-foreground">Páginas → Convites</strong> e verifique se o convite aparece lá.</li>
                                  <li>Após aceitar o convite, volte aqui e clique em <strong className="text-foreground">"Confirmar Recebimento"</strong>.</li>
                                </ol>
                              </div>
                            </div>
                          </div>

                          {/* Warning */}
                          <div className="p-2.5 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
                            <div className="flex items-start gap-2">
                              <span className="material-symbols-outlined text-yellow-500 text-[16px] mt-0.5 shrink-0">warning</span>
                              <p className="text-[11px] text-muted-foreground">
                                Se não encontrar o convite em nenhum dos locais acima, abra um <strong className="text-foreground">chamado de suporte</strong> pelo botão no canto inferior direito.
                              </p>
                            </div>
                          </div>

                          {/* Confirm receipt button */}
                          <button
                            onClick={async () => {
                              setConfirmingReceipt(true);
                              try {
                                const { data: item } = await supabase
                                  .from("order_items")
                                  .select("delivery_data")
                                  .eq("id", itemId)
                                  .single();
                                await supabase
                                  .from("order_items")
                                  .update({
                                    delivery_data: {
                                      ...(item?.delivery_data as any || {}),
                                      pageReceivedByClient: true,
                                      pageReceivedAt: new Date().toISOString(),
                                    },
                                  })
                                  .eq("id", itemId);

                                // Mark page_request as completed so floating button disappears
                                await supabase
                                  .from("page_requests")
                                  .update({ status: "completed" })
                                  .eq("order_item_id", itemId);

                                // Notify admin via notifications table
                                const { data: { user } } = await supabase.auth.getUser();
                                const { data: profile } = await supabase
                                  .from("profiles")
                                  .select("full_name")
                                  .eq("user_id", user?.id || '')
                                  .maybeSingle();
                                const clientName = profile?.full_name || 'Cliente';
                                await supabase.from("notifications").insert({
                                  title: "✅ Página recebida pelo cliente",
                                  message: `${clientName} confirmou o recebimento da página${pageName ? ` "${pageName}"` : ''} no pedido ${order?.code || ''}.`,
                                  type: "success",
                                  global: true,
                                });

                                setPageReceivedByClient(true);
                                toast.success("Recebimento confirmado! Obrigado.");
                              } catch (err) {
                                toast.error("Erro ao confirmar recebimento.");
                              } finally {
                                setConfirmingReceipt(false);
                              }
                            }}
                            disabled={confirmingReceipt}
                            className="w-full py-3 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg transition-all flex items-center justify-center gap-2 text-sm disabled:opacity-50"
                          >
                            {confirmingReceipt ? (
                              <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>
                            ) : (
                              <span className="material-symbols-outlined text-[18px]">check_circle</span>
                            )}
                            Confirmar Recebimento da Página
                          </button>
                        </div>
                      ) : (
                        <div className="text-center py-4 space-y-2">
                          <span className="material-symbols-outlined text-primary text-[32px] animate-pulse">hourglass_top</span>
                          <h3 className="text-sm font-bold text-foreground">Solicitação Enviada!</h3>
                          <p className="text-xs text-muted-foreground">Sua página está sendo preparada. Você será notificado quando a transferência for concluída.</p>
                        </div>
                      )
                    ) : (
                      <>
                        {pageLinkInvalid && (
                          <div className="mb-3 p-2.5 rounded-lg bg-destructive/10 border border-destructive/30">
                            <div className="flex items-start gap-2">
                              <span className="material-symbols-outlined text-destructive text-[18px] mt-0.5 shrink-0">link_off</span>
                              <div>
                                <h3 className="text-xs font-bold text-destructive mb-1">Link do perfil inválido</h3>
                                <p className="text-[11px] text-muted-foreground">
                                  {pageLinkInvalidReason || "Nossa equipe não conseguiu localizar o perfil informado. Confira o link e envie novamente para receber sua página."}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                        {/* Tutorial */}
                        <div className="mb-3 p-2.5 rounded-lg bg-primary/5 border border-primary/20">
                          <div className="flex items-start gap-2">
                            <span className="material-symbols-outlined text-primary text-[18px] mt-0.5 shrink-0">school</span>
                            <div>
                              <h3 className="text-xs font-bold text-foreground mb-1">Como receber sua página</h3>
                              <ol className="text-[11px] text-text-secondary space-y-1 list-decimal list-inside">
                                <li>Informe abaixo o <strong className="text-foreground">link do perfil</strong> que deseja receber a página.</li>
                                <li>Clique em <strong className="text-foreground">"Solicitar Página"</strong> para enviar.</li>
                                <li>Aguarde a transferência — você será notificado quando concluída.</li>
                              </ol>
                            </div>
                          </div>
                        </div>

                        {/* Multiple pages option */}
                        {itemQuantity > 1 && (
                          <div className="mb-3 flex items-center gap-2">
                            <Checkbox
                              id="allOnOne"
                              checked={allOnOneProfile}
                              onCheckedChange={(v) => {
                                setAllOnOneProfile(!!v);
                                if (v) setProfileLinks([profileLinks[0] || '']);
                                else setProfileLinks(Array.from({ length: itemQuantity }, (_, i) => profileLinks[i] || ''));
                              }}
                            />
                            <label htmlFor="allOnOne" className="text-[11px] text-text-secondary cursor-pointer">
                              Receber todas as {itemQuantity} páginas em um único perfil
                            </label>
                          </div>
                        )}

                        {/* Profile link inputs */}
                        <div className="space-y-2">
                          {(itemQuantity > 1 && !allOnOneProfile ? Array.from({ length: itemQuantity }) : [0]).map((_, i) => (
                            <div key={i}>
                              <label className="text-[10px] text-text-secondary mb-0.5 block">
                                {itemQuantity > 1 && !allOnOneProfile ? `Link do Perfil — Página ${i + 1}` : 'Link do Perfil'}
                              </label>
                              <input
                                type="url"
                                placeholder="https://facebook.com/seu-perfil"
                                value={profileLinks[i] || ''}
                                onChange={(e) => {
                                  const newLinks = [...profileLinks];
                                  newLinks[i] = e.target.value;
                                  setProfileLinks(newLinks);
                                }}
                                className="w-full bg-background/50 px-2 py-1.5 rounded border border-border text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                              />
                            </div>
                          ))}
                        </div>

                        <button
                          onClick={async () => {
                            const links = profileLinks.filter(l => l.trim());
                            if (links.length === 0) return;
                            setRequestingPage(true);
                            try {
                              // Save profile links to delivery_data on order_item
                              const deliveryUpdate = {
                                ...(orderItem.delivery_data || {}),
                                pageProfileLinks: links,
                                allOnOneProfile,
                                pageRequestedAt: new Date().toISOString(),
                                pageLinkInvalid: false,
                                pageLinkInvalidReason: null,
                              };
                              await supabase.from("order_items").update({ delivery_data: deliveryUpdate }).eq("id", itemId);

                              // Get current user profile for client name
                              const { data: { user } } = await supabase.auth.getUser();
                              let clientName = null;
                              if (user) {
                                const { data: profile } = await supabase
                                  .from("profiles")
                                  .select("full_name")
                                  .eq("user_id", user.id)
                                  .maybeSingle();
                                clientName = profile?.full_name || null;
                              }

                              // Reuse an existing invalid request (client corrected the link) or create a new one
                              const { data: prevReq } = await supabase
                                .from("page_requests")
                                .select("id, status")
                                .eq("order_item_id", itemId)
                                .limit(1);

                              if (prevReq && prevReq.length > 0) {
                                await supabase
                                  .from("page_requests")
                                  .update({
                                    profile_links: links,
                                    all_on_one_profile: allOnOneProfile,
                                    status: "pending",
                                  })
                                  .eq("id", prevReq[0].id);
                              } else {
                                await supabase.from("page_requests" as any).insert({
                                  order_item_id: itemId,
                                  order_code: order.code,
                                  user_id: user?.id,
                                  client_name: clientName,
                                  product_name: itemName,
                                  profile_links: links,
                                  all_on_one_profile: allOnOneProfile,
                                  quantity: itemQuantity,
                                });
                              }

                              setPageLinkInvalid(false);
                              setPageLinkInvalidReason(null);
                              setPageRequested(true);
                            } catch (err) {
                              console.error("Error requesting page:", err);
                            } finally {
                              setRequestingPage(false);
                            }
                          }}
                          disabled={requestingPage || profileLinks.every(l => !l.trim())}
                          className="w-full mt-3 py-2 bg-primary text-primary-foreground font-semibold rounded-lg hover:bg-primary/90 transition-all flex items-center justify-center gap-1.5 text-xs disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {requestingPage ? (
                            <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                          ) : (
                            <span className="material-symbols-outlined text-[14px]">send</span>
                          )}
                          {requestingPage ? 'Enviando...' : 'Solicitar Página'}
                        </button>
                      </>
                    )}
                  </>
                ) : isCombo ? (
                  <>
                    <h3 className="text-[10px] font-bold text-foreground mb-2 uppercase tracking-wider">
                      Perfis do Combo ({comboChildren.length})
                    </h3>
                    {comboChildren.length === 0 && <p className="text-xs text-muted-foreground">Nenhum perfil vinculado disponível. Atualize a página ou procure o suporte.</p>}
                    <div className="space-y-3 max-h-[400px] overflow-y-auto pr-1">
                      {comboChildren.map((child: any, idx: number) => {
                        if (child.status === "bloqueado") return <div key={child.id} className="p-2.5 rounded-lg border border-border text-xs text-muted-foreground">Perfil #{idx + 1} — bloqueado</div>;
                        if (child.type === "bm") return null;
                        const cd = child.data;
                        const cEmail = serializeBlockValue(cd.emailAcesso || cd.email) || "—";
                        const cSenha = serializeBlockValue(cd.senha || cd.senhaFB) || "—";
                        const cToken = serializeBlockValue(cd.token2fa || cd.token) || "—";
                        return (
                          <div key={child.id} className="p-2.5 rounded-lg bg-background/50 border border-border space-y-1.5">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[10px] font-bold text-primary uppercase">Perfil #{idx + 1}</span>
                              {child.identification && (
                                <span className="text-[10px] text-muted-foreground font-mono">{child.identification}</span>
                              )}
                            </div>
                            <div>
                              <label className="text-[10px] text-muted-foreground mb-0.5 block">Login / Email</label>
                              <div className="flex items-center gap-1">
                                <code className="flex-1 bg-muted/30 px-2 py-1 rounded border border-border text-xs font-mono text-foreground truncate">{cEmail}</code>
                                <button onClick={() => copyToClipboard(cEmail, `combo-email-${idx}`)} className="p-1 rounded bg-muted/50 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                                  <span className="material-symbols-outlined text-[12px]">{copied === `combo-email-${idx}` ? 'check' : 'content_copy'}</span>
                                </button>
                              </div>
                            </div>
                            <div>
                              <label className="text-[10px] text-muted-foreground mb-0.5 block">Senha</label>
                              <div className="flex items-center gap-1">
                                <code className="flex-1 bg-muted/30 px-2 py-1 rounded border border-border text-xs font-mono text-foreground">{cSenha}</code>
                                <button onClick={() => copyToClipboard(cSenha, `combo-senha-${idx}`)} className="p-1 rounded bg-muted/50 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                                  <span className="material-symbols-outlined text-[12px]">{copied === `combo-senha-${idx}` ? 'check' : 'content_copy'}</span>
                                </button>
                              </div>
                            </div>
                            <div>
                              <label className="text-[10px] text-muted-foreground mb-0.5 block">2FA</label>
                              <div className="flex items-center gap-1">
                                <code className="flex-1 bg-muted/30 px-2 py-1 rounded border border-border text-xs font-mono text-foreground">{cToken}</code>
                                <button onClick={() => requireDisclaimer(() => copyToClipboard(cToken, `combo-2fa-${idx}`))} className="p-1 rounded bg-muted/50 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                                  <span className="material-symbols-outlined text-[12px]">{copied === `combo-2fa-${idx}` ? 'check' : 'content_copy'}</span>
                                </button>
                              </div>
                            </div>
                            {child.identification_link && (
                              <div>
                                <label className="text-[10px] text-muted-foreground mb-0.5 block">Link do Perfil</label>
                                <div className="flex items-center gap-1">
                                  <code className="flex-1 bg-muted/30 px-2 py-1 rounded border border-border text-xs font-mono text-green-400 truncate">{child.identification_link}</code>
                                  <button onClick={() => copyToClipboard(child.identification_link, `combo-link-${idx}`)} className="p-1 rounded bg-muted/50 hover:bg-muted transition-colors text-muted-foreground hover:text-foreground">
                                    <span className="material-symbols-outlined text-[12px]">{copied === `combo-link-${idx}` ? 'check' : 'content_copy'}</span>
                                  </button>
                                </div>
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-border/50">
                              <button type="button" disabled={downloadingBlock} onClick={() => requireDisclaimer(() => void downloadBloco(child))} className="px-2.5 py-1 bg-muted/40 hover:bg-muted text-foreground text-xs rounded border border-border flex items-center gap-1.5 disabled:opacity-50">
                                <span className="material-symbols-outlined text-[14px]">download</span> Baixar Bloco (TXT)
                              </button>
                              {!!cd.cookies && (
                                <button type="button" onClick={() => requireDisclaimer(() => {
                                  void navigator.clipboard.writeText(serializeBlockValue(cd.cookies)).then(() => {
                                    setCopied("combo-cookies-" + idx);
                                    setTimeout(() => setCopied(null), 2000);
                                  }).catch(() => toast.error("Não foi possível copiar os cookies."));
                                })} className="px-2.5 py-1 bg-muted/40 hover:bg-muted text-foreground text-xs rounded border border-border flex items-center gap-1.5">
                                  <span className="material-symbols-outlined text-[14px]">{copied === "combo-cookies-" + idx ? "check" : "cookie"}</span>
                                  {copied === "combo-cookies-" + idx ? "Copiado!" : "Copiar Cookies"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-2 pt-2 border-t border-border flex gap-2">
                      <button disabled={downloadingBlock || !comboChildren.some(c => c.status !== "bloqueado" && c.type !== "bm")} onClick={() => requireDisclaimer(() => void downloadBloco())} className="flex-1 py-1.5 bg-primary/20 border border-primary/30 text-primary font-semibold rounded-lg hover:bg-primary/30 transition-all flex items-center justify-center gap-1.5 text-xs disabled:opacity-50">
                        <span className="material-symbols-outlined text-[14px]">archive</span>
                        {downloadingBlock ? "Gerando..." : "Baixar Todos os Blocos (.ZIP)"}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <h3 className="text-[10px] font-bold text-foreground mb-2 uppercase tracking-wider">Dados de Acesso</h3>
                    <div className="space-y-2">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[10px] text-text-secondary mb-0.5 block">Login / Email</label>
                          <div className="flex items-center gap-1">
                            <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground truncate">{email}</code>
                            <button onClick={() => copyToClipboard(email, 'email')} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                              <span className="material-symbols-outlined text-[14px]">{copied === 'email' ? 'check' : 'content_copy'}</span>
                            </button>
                          </div>
                        </div>
                        <div>
                          <label className="text-[10px] text-text-secondary mb-0.5 block">{isEmailOnly ? "Senha" : "Senha FB"}</label>
                          <div className="flex items-center gap-1">
                            <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground">{showPassword ? senha : "•••••••••"}</code>
                            <button onClick={() => setShowPassword(!showPassword)} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                              <span className="material-symbols-outlined text-[14px]">{showPassword ? 'visibility_off' : 'visibility'}</span>
                            </button>
                            <button onClick={() => copyToClipboard(senha, 'password')} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                              <span className="material-symbols-outlined text-[14px]">{copied === 'password' ? 'check' : 'content_copy'}</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                         {!isInstagram && !isEmailOnly && (
                           <>
                             <div>
                               <label className="text-[10px] text-text-secondary mb-0.5 block">Email Alternativo</label>
                               <div className="flex items-center gap-1">
                                 <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground truncate">{emailAlternativo}</code>
                                 <button onClick={() => copyToClipboard(emailAlternativo, 'email-alt')} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                                   <span className="material-symbols-outlined text-[14px]">{copied === 'email-alt' ? 'check' : 'content_copy'}</span>
                                 </button>
                               </div>
                             </div>
                             <div>
                               <label className="text-[10px] text-text-secondary mb-0.5 block">Senha do Email</label>
                               <div className="flex items-center gap-1">
                                 <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground truncate">{senhaEmail}</code>
                                 <button onClick={() => copyToClipboard(senhaEmail, 'senha-email')} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                                   <span className="material-symbols-outlined text-[14px]">{copied === 'senha-email' ? 'check' : 'content_copy'}</span>
                                 </button>
                               </div>
                             </div>
                           </>
                         )}
                      </div>

                      {!isEmailOnly && (<div>
                        <label className="text-[10px] text-text-secondary mb-0.5 block">Código 2FA</label>
                        <div className="flex items-center gap-1">
                          <code className="flex-1 bg-background/50 px-2 py-1.5 rounded border border-border text-xs font-mono text-foreground">
                            {showToken ? token2fa : "•••••••••"}
                          </code>
                          <button onClick={() => requireDisclaimer(() => setShowToken(!showToken))} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                            <span className="material-symbols-outlined text-[14px]">{showToken ? 'visibility_off' : 'visibility'}</span>
                          </button>
                          <button onClick={() => requireDisclaimer(() => copyToClipboard(token2fa, '2fa'))} className="p-1.5 rounded bg-muted/50 hover:bg-muted transition-colors text-text-secondary hover:text-foreground">
                            <span className="material-symbols-outlined text-[14px]">{copied === '2fa' ? 'check' : 'content_copy'}</span>
                          </button>
                        </div>
                      </div>)}
                    </div>
                    <div className="mt-2 pt-2 border-t border-border flex gap-2">
                      {stockData.cookies && (
                        <button onClick={() => requireDisclaimer(() => { navigator.clipboard.writeText(serializeBlockValue(stockData.cookies)); setCopied('cookies'); setTimeout(() => setCopied(null), 2000); })} className="flex-1 py-1.5 bg-muted/50 border border-border text-foreground font-semibold rounded-lg hover:bg-muted transition-all flex items-center justify-center gap-1.5 text-xs">
                          <span className="material-symbols-outlined text-[14px]">{copied === 'cookies' ? 'check' : 'cookie'}</span>
                          {copied === 'cookies' ? 'Copiado!' : 'Copiar Cookies'}
                        </button>
                      )}
                      <button disabled={downloadingBlock} onClick={() => requireDisclaimer(() => void downloadBloco())} className="flex-1 py-1.5 bg-muted/50 border border-border text-foreground font-semibold rounded-lg hover:bg-muted transition-all flex items-center justify-center gap-1.5 text-xs">
                        <span className="material-symbols-outlined text-[14px]">download</span>
                        Baixar Bloco
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Item Management */}
          <div className="glass-panel rounded-xl p-4">
            <h3 className="text-sm font-bold text-foreground mb-3">Gerenciamento do Item</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-lg bg-muted/30 border border-border">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="block text-foreground text-xs font-medium">Status do Item</span>
                    <span className="text-[10px] text-text-secondary">Marcar como bloqueado</span>
                  </div>
                  <button 
                    onClick={handleToggleBlocked} 
                    className={`relative w-10 h-5 rounded-full transition-colors ${isBlocked ? 'bg-destructive' : 'bg-muted-foreground/30'}`}
                  >
                    <span className={`absolute top-0.5 w-4 h-4 bg-foreground rounded-full transition-all ${isBlocked ? 'right-0.5' : 'left-0.5'}`}></span>
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between p-3 rounded-lg bg-muted/30 border border-border">
                <div>
                  <span className="block text-foreground text-xs font-medium">Funcionando?</span>
                  <span className="text-[10px] text-text-secondary">Confirme que está OK</span>
                </div>
                <button 
                  onClick={handleConfirmOk} 
                  disabled={isConfirmedOk}
                  className={`px-3 py-1.5 rounded-md font-semibold transition-colors flex items-center gap-1 text-xs ${
                    isConfirmedOk 
                      ? 'bg-green-500/30 text-green-400 border border-green-500/40 cursor-default' 
                      : 'bg-green-500/20 text-green-400 border border-green-500/30 hover:bg-green-500/30'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">{isConfirmedOk ? 'check_circle' : 'thumb_up'}</span>
                  {isConfirmedOk ? 'Confirmado' : 'OK'}
                </button>
              </div>
              {/* Feedback Timer or Thank You */}
              {isConfirmedOk ? (
                <div className="p-4 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-center">
                  <span className="material-symbols-outlined text-emerald-400 text-[28px] mb-1">sentiment_very_satisfied</span>
                  <p className="text-emerald-400 text-sm font-bold">Obrigado pelo feedback!</p>
                  <p className="text-emerald-400/70 text-[10px] mt-1">Você confirmou que o item está funcionando corretamente.</p>
                </div>
              ) : (
                <div className="p-3 rounded-lg bg-gradient-to-br from-muted/30 to-primary/5 border border-primary/20">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="material-symbols-outlined text-primary text-[16px]">timer</span>
                    <span className="text-foreground text-xs font-bold">Tempo de Feedback</span>
                  </div>
                  <p className="text-[10px] text-text-secondary mb-2">24h para testar e reportar problemas.</p>
                  <div className="flex justify-center gap-2 mb-2">
                    {[
                      { val: countdown.hours, label: 'Horas' },
                      { val: countdown.minutes, label: 'Min' },
                      { val: countdown.seconds, label: 'Seg' },
                    ].map((t) => (
                      <div key={t.label} className="flex flex-col items-center">
                        <div className="w-10 h-10 rounded-lg bg-background/50 border border-border flex items-center justify-center text-base font-mono font-bold text-foreground">
                          {t.val.toString().padStart(2, '0')}
                        </div>
                        <span className="text-[8px] uppercase text-text-secondary mt-0.5">{t.label}</span>
                      </div>
                    ))}
                  </div>
                  <div className="h-1 w-full bg-muted rounded-full overflow-hidden">
                    <div className="h-full bg-primary rounded-full shadow-glow transition-all duration-1000" style={{ width: `${progressPercent}%` }}></div>
                  </div>
                </div>
              )}
            </div>
            {isBlocked && (
              <div className="flex items-start gap-2 p-2 rounded-md bg-destructive/20 border border-destructive/30 mt-2">
                <span className="material-symbols-outlined text-white text-[14px] mt-0.5 shrink-0">info</span>
                <p className="text-[10px] text-white leading-relaxed">
                  Perfis marcados como bloqueados desaparecerão da sua lista de pedidos em 7 dias, para manter tudo organizado.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Right Column */}
        <div className="lg:col-span-4 flex flex-col gap-3">
          {/* Warranty Timer (7 days) */}
          <div className="glass-panel rounded-xl p-4 bg-gradient-to-br from-muted/30 to-blue-500/5 border-blue-500/20">
            <div className="flex items-center gap-2 mb-2">
              <span className="material-symbols-outlined text-blue-400 text-lg">verified_user</span>
              <h3 className="text-sm font-bold text-foreground">Garantia de 7 Dias</h3>
            </div>
            <p className="text-xs text-text-secondary mb-3">Período de cobertura para reposição.</p>
            <div className="flex justify-center gap-2 mb-3">
              {[
                { val: warrantyCountdown.days, label: 'Dias' },
                { val: warrantyCountdown.hours, label: 'Horas' },
                { val: warrantyCountdown.minutes, label: 'Min' },
                { val: warrantyCountdown.seconds, label: 'Seg' },
              ].map((t) => (
                <div key={t.label} className="flex flex-col items-center">
                  <div className="w-11 h-11 rounded-lg bg-background/50 border border-border flex items-center justify-center text-lg font-mono font-bold text-foreground">
                    {t.val.toString().padStart(2, '0')}
                  </div>
                  <span className="text-[9px] uppercase text-text-secondary mt-0.5">{t.label}</span>
                </div>
              ))}
            </div>
            <div className="h-1 w-full bg-muted rounded-full overflow-hidden">
              <div className="h-full bg-blue-400 rounded-full transition-all duration-1000" style={{ width: `${(warrantyCountdown.days * 86400 + warrantyCountdown.hours * 3600 + warrantyCountdown.minutes * 60 + warrantyCountdown.seconds) / (7 * 86400) * 100}%` }}></div>
            </div>
          </div>

          {/* Warranty Info */}
          <div className="glass-panel rounded-xl p-4">
            <div className="flex items-center gap-2 mb-2">
              <span className="material-symbols-outlined text-blue-400 text-lg">shield</span>
              <h3 className="text-sm font-bold text-foreground">Atenção: proteja seus ativos após a compra</h3>
            </div>
            <p className="text-xs text-text-secondary mb-1">A segurança de perfis, BMs e acessos adquiridos exige sua ação: recomendamos atualizar senhas, e-mails, recuperação e 2FA nas primeiras 72 horas após o recebimento.</p>
            <p className="text-[10px] font-medium text-amber-400 mb-3">A FBFLIX vende ativos digitais; não oferece custódia ou proteção permanente de credenciais. Conheça suas responsabilidades e as condições da garantia.</p>
            <button
              onClick={() => setShowAssetTerms(true)}
              className="w-full py-2 rounded-lg border border-border hover:bg-muted/50 text-foreground text-xs font-medium flex items-center justify-center gap-1.5 transition-all group"
            >
              <span className="material-symbols-outlined text-[16px] group-hover:text-primary transition-colors">play_circle</span>
              Assistir Termos e Responsabilidades
            </button>
          </div>

          {showAssetTerms && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 p-3 sm:p-6" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowAssetTerms(false); }}>
              <div role="dialog" aria-modal="true" aria-labelledby="asset-terms-title" className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-border bg-background p-5 sm:p-6 text-foreground shadow-2xl">
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div><h2 id="asset-terms-title" className="font-bold text-lg">Segurança dos ativos e responsabilidade do comprador</h2><p className="text-xs text-muted-foreground mt-1">Leia atentamente as condições após a entrega de perfis, BMs e outros ativos digitais.</p></div>
                  <button type="button" aria-label="Fechar termos" className="rounded-md border border-border px-3 py-1.5 hover:bg-muted" onClick={() => setShowAssetTerms(false)}>✕</button>
                </div>
                <div className="aspect-video rounded-lg border border-border bg-black/70 flex flex-col items-center justify-center gap-3 mb-5">
                  <span className="material-symbols-outlined text-5xl text-muted-foreground">play_circle</span>
                  <strong className="text-sm">Vídeo explicativo — Em breve</strong>
                  <p className="text-xs text-muted-foreground">Enquanto isso, consulte as orientações completas abaixo.</p>
                </div>
                <div className="space-y-4 text-sm text-text-secondary leading-relaxed">
                  <section><h3 className="font-bold text-foreground mb-1">1. Natureza da compra e entrega</h3><p>A FBFLIX comercializa produtos digitais, como perfis, Business Managers (BMs) e outros ativos anunciados na plataforma. A compra e entrega desses produtos não constituem contratação de serviço permanente de guarda, monitoramento, manutenção, administração ou recuperação de credenciais.</p></section>
                  <section><h3 className="font-bold text-foreground mb-1">2. Proteção imediata dos acessos</h3><p>Após o recebimento, recomenda-se que o comprador confira os dados entregues e, preferencialmente nas primeiras 72 horas, sempre que tecnicamente possível e permitido pela plataforma de origem, substitua as senhas do perfil e do e-mail principal, atualizar o e-mail alternativo, telefone e demais meios de recuperação, configurar ou renovar a autenticação em dois fatores (2FA), códigos de recuperação, tokens e sessões ativas, além de remover acessos de terceiros que não sejam necessários. Não compartilhe essas credenciais e guarde-as em local seguro.</p></section>
                  <section><h3 className="font-bold text-foreground mb-1">3. Prazo contratual de garantia e reposição</h3><p>As condições comerciais de reposição e a cobertura contratual de até 7 (sete) dias, quando aplicáveis ao produto adquirido, são destinadas à análise de problemas cobertos, como falhas de acesso na entrega ou divergências com a descrição do item. Bloqueios decorrentes de uso indevido, alterações feitas pelo comprador ou atividades posteriores podem não estar cobertos, conforme as condições específicas do produto. O prazo contratual não elimina direitos e garantias previstos na legislação aplicável.</p></section>
                  <section><h3 className="font-bold text-foreground mb-1">4. Responsabilidade após a aquisição</h3><p>O comprador é responsável pela administração cotidiana e pela segurança das credenciais sob seu controle. A FBFLIX não assume obrigação de manter cópias, guardar senhas, acompanhar sessões ou recuperar acessos por prazo indeterminado. Perdas, invasões ou acessos indevidos decorrentes de compartilhamento de dados, ausência de atualização de credenciais ou falhas de segurança sob controle do comprador não geram, por si só, direito automático à reposição.</p></section>
                  <section><h3 className="font-bold text-foreground mb-1">5. Ocorrências posteriores e análise de responsabilidade</h3><p>Se houver invasão, perda de acesso ou suspeita de comprometimento, o comprador deve proteger os meios de recuperação disponíveis e comunicar o suporte com o número do pedido e as evidências. Cada ocorrência poderá ser analisada conforme sua causa, as condições da oferta e os direitos legais aplicáveis. Esta cláusula não exclui a responsabilidade da FBFLIX por defeitos do produto, falhas atribuíveis ao fornecedor ou outras obrigações que a lei não permita afastar.</p></section>
                  <section><h3 className="font-bold text-foreground mb-1">6. Ciência das condições</h3><p>Ao adquirir e receber o produto, o comprador deve observar as orientações de segurança e os termos aplicáveis à compra. A responsabilidade pela proteção das credenciais sob seu controle é distinta das obrigações legais e contratuais da FBFLIX.</p></section>
                  <p className="text-xs text-muted-foreground">Para consultar os termos gerais da plataforma, acesse <a className="underline text-primary" href="/termos" target="_blank" rel="noopener noreferrer">Termos de Serviço</a>.</p>
                </div>
                <button type="button" className="mt-5 w-full rounded-lg bg-primary text-primary-foreground py-2.5 text-sm font-semibold" onClick={() => setShowAssetTerms(false)}>Entendi</button>
              </div>
            </div>
          )}

          {/* Warming Tracker - Admin Only */}
          {isStaff && orderUserId && (
            <div className="glass-panel rounded-xl p-4 bg-gradient-to-br from-orange-500/5 to-muted/30 border-orange-500/20">
              <div className="flex items-center gap-2 mb-2">
                <span className="material-symbols-outlined text-orange-400 text-lg">local_fire_department</span>
                <h3 className="text-sm font-bold text-foreground">Esteira de Aquecimento</h3>
              </div>
              <p className="text-xs text-muted-foreground mb-3">Verifique se o cliente aplicou a esteira neste perfil.</p>
              <button
                onClick={() => setShowWarmingTracker(true)}
                className="w-full py-2 rounded-lg bg-orange-500/10 hover:bg-orange-500/20 text-orange-400 border border-orange-500/20 transition-colors flex items-center justify-center gap-1.5 text-xs font-semibold"
              >
                <span className="material-symbols-outlined text-[16px]">visibility</span>
                Ver Esteira
              </button>
            </div>
          )}

          {/* Support */}
          <div className="glass-panel rounded-xl p-4">
            <h3 className="text-foreground text-sm font-bold mb-1">Precisa de Ajuda?</h3>
            <p className="text-xs text-text-secondary mb-2">Suporte online para este item.</p>
            <button 
              onClick={() => navigate(`/suporte?pedido=${encodeURIComponent(order?.code || '')}&item=${encodeURIComponent(itemName)}`)}
              className="w-full py-2 rounded-lg bg-muted/50 hover:bg-muted text-foreground border border-border transition-colors flex items-center justify-center gap-1.5 text-xs"
            >
              <span className="material-symbols-outlined text-[16px]">support_agent</span>
              Abrir Chat de Suporte
            </button>
          </div>

          {/* Platform Feedback */}
          <PlatformFeedback userName={clientFullName || undefined} />
        </div>
      </div>
      {/* Warming Tracker Modal */}
      {isStaff && orderUserId && (
        <WarmingTrackerModal
          open={showWarmingTracker}
          onOpenChange={setShowWarmingTracker}
          profileCode={stockData.idPerfil || orderItem?.name || ""}
          userId={orderUserId}
          searchHints={[
            order?.code,
            orderItem?.name,
            stockData.nomePerfil,
            stockData.idPerfil,
          ].filter(Boolean) as string[]}
        />
      )}
      {/* Disclaimer Modal */}
      <AlertDialog open={showDisclaimer} onOpenChange={(open) => { if (!open) { setShowDisclaimer(false); setPendingAction(null); setDisclaimerChecked(false); } }}>
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">shield</span>
              Aviso Importante
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm leading-relaxed">
              Ao revelar o código 2FA, copiar cookies ou baixar o bloco de notas deste item, você reconhece que teve acesso completo às credenciais do perfil adquirido. A partir deste momento:
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 space-y-1.5">
            <p className="text-xs font-semibold text-destructive flex items-center gap-1.5">
              <span className="material-symbols-outlined text-sm">block</span>
              Após acessar, não será possível:
            </p>
            <ul className="text-xs text-destructive/80 space-y-0.5 pl-5 list-disc">
              <li>Solicitar <strong>troca</strong> deste item por outro produto</li>
              <li>Solicitar <strong>estorno</strong>, exceto problemas técnicos não resolvidos pelo suporte</li>
            </ul>
          </div>
          <div className="flex items-start gap-2 py-2">
            <Checkbox
              id="disclaimer-check"
              checked={disclaimerChecked}
              onCheckedChange={(checked) => setDisclaimerChecked(checked === true)}
            />
            <label htmlFor="disclaimer-check" className="text-xs text-muted-foreground cursor-pointer leading-relaxed">
              Li e estou ciente. Entendo que ao acessar estas informações, não poderei solicitar troca nem estorno.
            </label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <button
              disabled={!disclaimerChecked}
              onClick={handleDisclaimerConfirm}
              className="inline-flex items-center justify-center rounded-md text-sm font-medium px-4 py-2 bg-primary text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Concordo e Desejo Continuar
            </button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
