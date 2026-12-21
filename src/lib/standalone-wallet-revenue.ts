type WalletEntry = { type: string; amount: number | string; title?: string | null; reference_id?: string | null };

export function standaloneWalletRevenue(orders: readonly { id: string }[]) {
  const orderIds = new Set(orders.map(order => order.id));
  return (entry: WalletEntry) => {
    const title = String(entry.title || "").trim().toLowerCase();
    const amount = Number(entry.amount);
    if (!Number.isFinite(amount) || !amount) return false;
    // Order revenue comes from orders only, regardless of their status.
    if (/\bord-[a-z0-9]+\b/.test(title) || (entry.reference_id && orderIds.has(entry.reference_id))) return false;
    if (entry.type === "purchase" && amount > 0) return false;
    if (entry.type !== "purchase" && entry.type !== "debit") return false;
    // Recognize standalone charges, not top-ups or accounting corrections.
    return /^(?:renova[çc][ãa]o|reativa[çc][ãa]o)\b.*\b(?:proxy|ipv[46]|scale pro|conting[êe]ncia)\b/.test(title)
      || /^cotas extras de troca de proxy\b/.test(title);
  };
}
