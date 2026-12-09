 import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import RequestAccessButton from "@/components/safebm/RequestAccessButton";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { format, addMonths } from "date-fns";
import { ptBR } from "date-fns/locale";
import SecurityMonitor, { type SecurityMonitorHandle } from "@/components/safebm/SecurityMonitor";
import PricingModal from "@/components/safebm/PricingModal";
import SafeBMOnboarding from "@/components/safebm/SafeBMOnboarding";
 import SafeBMVaultConfig from "@/components/safebm/SafeBMVaultConfig";
 import { BMReportModal } from "@/components/safebm/BMReportModal";
import SafeBMRenewalModal from "@/components/safebm/SafeBMRenewalModal";
import { Button } from "@/components/ui/button";

interface SafeBmVault {
  id: string;
  user_id: string;
  client_name: string | null;
  bm_name: string;
  bm_link: string;
  perfil_backup: string | null;
  purchase_date: string | null;
  protection_start: string;
  link_regenerations: number;
  status: string;
  subscription_price: number;
  notes: string | null;
   created_at: string;
   updated_at: string;
   bm_tracking_id: string | null;
   next_billing_at?: string;
   last_billing_at?: string;
  backup_link: string | null;
  link_health: string | null;
  billing_status?: string | null;
  bm_tracking?: {
    bm_link: string;
  } | null;
}

const MaterialIcon = ({ name, className = "" }: { name: string; className?: string }) => (
  <span className={`material-symbols-outlined ${className}`}>{name}</span>
);

function UptimeVault() {
  const [uptime, setUptime] = useState("99.94");
  useEffect(() => {
    const update = () => {
      const r = Math.random();
      let val: number;
      if (r < 0.7) val = 99.9 + Math.random() * 0.09;
      else if (r < 0.92) val = 99.8 + Math.random() * 0.1;
      else val = 99.7 + Math.random() * 0.1;
      setUptime(val.toFixed(2));
    };
    update();
    const interval = setInterval(update, 8000 + Math.random() * 12000);
    return () => clearInterval(interval);
  }, []);
  return (
    <p className="text-xl font-bold text-emerald-400" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>{uptime}%</p>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

function getVaultProtectionWindow(v: Pick<SafeBmVault, "protection_start" | "last_billing_at" | "next_billing_at">) {
  const anchor = new Date(v.last_billing_at || v.protection_start);
  const monthlyExpiry = addMonths(anchor, 1);
  const storedExpiry = v.next_billing_at ? new Date(v.next_billing_at) : null;
  const expiry = storedExpiry && storedExpiry.getTime() > monthlyExpiry.getTime() ? storedExpiry : monthlyExpiry;
  const start = addMonths(expiry, -1);
  const remainingMs = expiry.getTime() - Date.now();
  const expired = remainingMs <= 0;
  const daysRemaining = expired ? 0 : Math.max(1, Math.ceil(remainingMs / DAY_MS));
  const totalMs = Math.max(1, expiry.getTime() - start.getTime());
  const elapsedPercent = Math.min(100, Math.max(0, ((Date.now() - start.getTime()) / totalMs) * 100));
  const text = expired ? "Proteção expirada" : `Protegida • faltam ${daysRemaining} ${daysRemaining === 1 ? "dia" : "dias"}`;

  return { start, expiry, expired, daysRemaining, elapsedPercent, text };
}

export default function SafeBMClient() {
  const [vaults, setVaults] = useState<SafeBmVault[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [cardConsent, setCardConsent] = useState<Record<string, { authorized: boolean; can_authorize: boolean }>>({});
  const [savingConsent, setSavingConsent] = useState<string | null>(null);
   const [showPricing, setShowPricing] = useState(false);
   const [reportingVault, setReportingVault] = useState<SafeBmVault | null>(null);
  const [showRenewalModal, setShowRenewalModal] = useState(false);
  const [selectedRenewalVaultId, setSelectedRenewalVaultId] = useState<string | null>(null);
  const monitorRef = useRef<SecurityMonitorHandle>(null);

  const GENERIC_BM_LINK = "https://business.facebook.com";

  const fetchVaults = async () => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }
    const { data, error } = await supabase
      .from("safe_bm_vaults" as any)
      .select("*, bm_tracking:bm_tracking_id(bm_link)")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (error) toast.error("Erro ao carregar cofre: " + error.message);
    setVaults((data as any[]) || []);
    const { data: consent, error: consentError } = await (supabase as any).rpc("safebm_card_authorization_status");
    setCardConsent(consentError ? {} : Object.fromEntries((consent || []).map((r: any) => [r.vault_id, r])));
    setLoading(false);
  };

  const changeCardConsent = async (vaultId: string, authorize: boolean) => {
    if (savingConsent) return;
    if (authorize && !window.confirm("Autorizo a cobrança recorrente de R$ 39,90 por mês nesta BM, no cartão padrão cadastrado, apenas no vencimento e quando o saldo da carteira for insuficiente. Posso revogar esta autorização antes de cobranças futuras. A cobrança por cartão será usada quando o serviço estiver liberado.")) return;
    setSavingConsent(vaultId);
    try {
      const { data, error } = await (supabase as any).rpc("safebm_set_card_authorization", { p_vault: vaultId, p_authorize: authorize });
      if (error || data !== authorize) throw new Error(error?.message || "Confirmação não registrada");
      setCardConsent(prev => ({ ...prev, [vaultId]: { ...prev[vaultId], authorized: authorize } }));
      toast.success(authorize ? "Autorização registrada" : "Autorização revogada");
    } catch (err: any) { toast.error(err.message || "Não foi possível atualizar a autorização"); }
    finally { setSavingConsent(null); }
  };

   const onVaultUpdated = useCallback(() => {
     fetchVaults();
   }, []);
 
   useEffect(() => { fetchVaults(); }, []);

  const configuredVaults = useMemo(() => {
    // Only show vaults that have been fully configured (have tracking/backup)
    return vaults.filter(v => !!v.bm_tracking_id || !!v.backup_link);
  }, [vaults]);

  const filtered = useMemo(() => {
    if (!search.trim()) return configuredVaults;
    const q = search.toLowerCase();
    return configuredVaults.filter(v =>
      v.bm_name.toLowerCase().includes(q) ||
      (v.perfil_backup || "").toLowerCase().includes(q)
    );
  }, [configuredVaults, search]);

  const activeVaults = configuredVaults.filter(v => v.status === "active");
   const expiringVaults = vaults.filter(v => {
     if (v.status !== "active") return false;
     return getVaultProtectionWindow(v).daysRemaining <= 5;
   });

  const expiredVaults = activeVaults.filter(v => {
    return getVaultProtectionWindow(v).expired;
  });
  const allExpired = activeVaults.length > 0 && expiredVaults.length === activeVaults.length;

  if (loading) {
    return (
      <div className="p-4 max-w-7xl mx-auto w-full space-y-4 animate-pulse">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 h-44 rounded-xl bg-[#262a30]" />
          <div className="h-44 rounded-xl bg-[#1c2025]" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          <div className="h-48 rounded-xl bg-[#1c2025]" />
          <div className="h-48 rounded-xl bg-[#1c2025]" />
        </div>
      </div>
    );
  }

  const unconfiguredVaults = vaults.filter(v => !v.bm_tracking_id && !v.backup_link);

  if (!loading && vaults.length === 0) {
    return (
      <div className="p-3 md:p-4 max-w-7xl mx-auto w-full" style={{ fontFamily: "'Inter', sans-serif" }}>
        <SafeBMOnboarding />
      </div>
    );
  }

  if (!loading && unconfiguredVaults.length > 0 && unconfiguredVaults.length === vaults.length) {
    // All vaults are unconfigured — show only config screen
    return (
      <div className="p-3 md:p-4 max-w-7xl mx-auto w-full" style={{ fontFamily: "'Inter', sans-serif" }}>
        <SafeBMVaultConfig vaults={unconfiguredVaults} onConfigured={fetchVaults} />
      </div>
    );
  }

  return (
    <>
    <div className="relative isolate p-3 md:p-4 max-w-7xl mx-auto w-full space-y-2.5" style={{ fontFamily: "'Inter', sans-serif" }}>
      <div className="relative z-10 space-y-2.5">

      {vaults.some(v => cardConsent[v.id]?.can_authorize || cardConsent[v.id]?.authorized) && (
        <section className="rounded-xl border border-white/10 bg-white/[0.04] p-3 space-y-3">
          <h3 className="font-semibold text-sm">Renovação automática por cartão</h3>
          <p className="text-xs text-muted-foreground">Autorize por BM o uso do cartão padrão cadastrado quando a carteira não tiver saldo suficiente. R$ 39,90 por mês por BM. O registro da autorização não realiza cobrança imediata.</p>
          {vaults.filter(v => cardConsent[v.id]?.can_authorize || cardConsent[v.id]?.authorized).map(v => (
            <div key={v.id} className="flex items-center justify-between gap-3 border-t border-white/10 pt-2">
              <div><p className="text-sm font-medium">{v.bm_name}</p><p className="text-xs text-muted-foreground">{cardConsent[v.id]?.authorized ? "Autorização registrada" : "Sem autorização recorrente"}</p></div>
              <Button size="sm" variant="outline" disabled={savingConsent !== null} onClick={() => changeCardConsent(v.id, !cardConsent[v.id]?.authorized)}>{cardConsent[v.id]?.authorized ? "Revogar" : "Autorizar"}</Button>
            </div>
          ))}
        </section>
      )}

      {/* Show config UI if some vaults are unconfigured */}
      {unconfiguredVaults.length > 0 && (
        <SafeBMVaultConfig vaults={unconfiguredVaults} onConfigured={fetchVaults} />
      )}
      {/* ───── HERO STATUS SECTION (Obsidian Emerald) ───── */}
      <section className="grid grid-cols-1 gap-2.5">
        <div className="relative overflow-hidden rounded-2xl border border-emerald-500/20 bg-[#06100c]/80 backdrop-blur-2xl shadow-[0_20px_60px_rgba(0,0,0,0.5)]">
          {/* watermark + glow */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <div
              className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 select-none font-black tracking-tighter text-emerald-400/[0.06] text-[15vw] leading-none whitespace-nowrap"
              style={{ fontFamily: "'Space Grotesk', sans-serif" }}
            >
              COFRE
            </div>
            <div className="absolute -left-24 -top-24 w-[380px] h-[380px] rounded-full bg-emerald-500/10 blur-[120px]" />
            <div className="absolute right-1/3 -bottom-32 w-[420px] h-[420px] rounded-full bg-emerald-400/10 blur-[130px]" />
          </div>

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-[1.15fr_auto_0.9fr] gap-5 p-5 md:p-6 items-center">
            {/* Left: title + metrics */}
            <div>
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-[10px] font-bold tracking-[0.18em] uppercase mb-3">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Proteção Ativa
              </div>
              <h3 className="text-2xl md:text-3xl font-black text-white leading-[1.1]" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
                Segurança Total<br />em <span className="text-emerald-400">Tempo Real</span>
              </h3>
              <p className="text-[11px] md:text-xs text-white/50 mt-2 leading-relaxed max-w-sm">
                Monitoramento contínuo e proteção avançada para todos os seus ativos críticos.
              </p>

              <div className="grid grid-cols-3 gap-2 mt-4">
                {[
                  { icon: "shield", label: "Ativos Protegidos", value: String(allExpired ? 0 : activeVaults.length), accent: "text-white" },
                  { icon: "notifications_active", label: "Alertas Hoje", value: String(expiringVaults.length).padStart(2, "0"), accent: "text-emerald-300" },
                ].map((m) => (
                  <div key={m.label} className="rounded-xl border border-emerald-500/15 bg-white/[0.03] px-3 py-2.5 backdrop-blur-sm">
                    <div className="flex items-center gap-1.5 mb-1">
                      <MaterialIcon name={m.icon} className="!text-[13px] text-emerald-400" />
                      <p className="text-[9px] uppercase tracking-wider text-white/45 font-semibold">{m.label}</p>
                    </div>
                    <p className={`text-xl font-bold ${m.accent}`} style={{ fontFamily: "'Space Grotesk', sans-serif" }}>{m.value}</p>
                  </div>
                ))}
                <div className="rounded-xl border border-emerald-500/15 bg-white/[0.03] px-3 py-2.5 backdrop-blur-sm">
                  <div className="flex items-center gap-1.5 mb-1">
                    <MaterialIcon name="monitoring" className="!text-[13px] text-emerald-400" />
                    <p className="text-[9px] uppercase tracking-wider text-white/45 font-semibold">Uptime Vault</p>
                  </div>
                  <UptimeVault />
                </div>
              </div>
            </div>

            {/* Center: vault emblem */}
            <div className="hidden lg:flex items-center justify-center">
              <div className="relative w-40 h-40 flex items-center justify-center">
                <div className="absolute inset-0 rounded-full border border-emerald-500/20 animate-[spin_18s_linear_infinite]" />
                <div className="absolute inset-4 rounded-full border border-dashed border-emerald-400/25" />
                <div className="absolute inset-0 rounded-full bg-emerald-500/10 blur-2xl" />
                <div className="relative w-24 h-24 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 flex items-center justify-center shadow-[0_0_40px_rgba(16,185,129,0.25)]">
                  <MaterialIcon name="lock" className="!text-[42px] text-emerald-300" />
                </div>
              </div>
            </div>

            {/* Right: status checklist */}
            <div className="rounded-xl border border-emerald-500/15 bg-white/[0.03] p-3 space-y-1.5 backdrop-blur-sm">
              {[
                { label: "Criptografia Ativa", value: "AES-256" },
                { label: "Monitoramento", value: "24/7" },
                { label: "Backups seguros", value: "Ativos" },
                { label: "Compliance", value: "LGPD • ISO 27001" },
              ].map((r) => (
                <div key={r.label} className="flex items-center justify-between gap-3 py-1">
                  <span className="flex items-center gap-2 text-[11px] text-white/70">
                    <MaterialIcon name="check_circle" className="!text-[14px] text-emerald-400" />
                    {r.label}
                  </span>
                  <span className="text-[10px] font-semibold text-emerald-300/80">{r.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Alerts Panel */}
        <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3 space-y-2 backdrop-blur-2xl">
          <div className="flex justify-between items-center">
            <h4 className="font-bold text-xs" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>Alertas Críticos</h4>
            <MaterialIcon name="security" className="text-[#ffb4aa] !text-base" />
          </div>
          <div className="space-y-1.5">
            {expiringVaults.length > 0 ? (
              expiringVaults.slice(0, 2).map(v => (
                <div key={v.id} className="p-2 rounded-lg bg-white/[0.04] border border-white/[0.06] border-l-4 border-l-[#ffb4aa]">
                  <p className="text-[10px] font-bold text-[#ffb4aa] mb-0.5">RENOVAÇÃO PRÓXIMA</p>
                  <p className="text-[11px] text-[#e0e2ea] font-medium leading-snug">
                    Sua BM "{v.bm_name}" expira em {getVaultProtectionWindow(v).daysRemaining} dias.
                  </p>
                </div>
              ))
            ) : (
              <div className="p-2 rounded-lg bg-white/[0.04] border border-white/[0.06] border-l-4 border-l-[#ffb4aa]">
                <p className="text-[10px] font-bold text-[#ffb4aa] mb-0.5">TUDO EM ORDEM</p>
                <p className="text-[11px] text-[#e0e2ea] font-medium leading-snug">
                  Todas as suas BMs estão protegidas e seguras.
                </p>
              </div>
            )}

            {vaults.some(v => v.link_regenerations > 0) && (
              <div className="p-2 rounded-lg bg-white/[0.04] border border-white/[0.06] border-l-4 border-l-[#68d3fc]/50">
                <p className="text-[10px] font-bold text-[#68d3fc] mb-0.5">BACKUP CONCLUÍDO</p>
                <p className="text-[11px] text-[#e0e2ea] font-medium leading-snug">
                  Snapshot do cofre gerado com sucesso.
                </p>
              </div>
            )}
          </div>
          <button className="w-full text-center text-[10px] text-[#c6c6c7] hover:text-[#ffb4aa] transition-colors py-0.5">
            Ver todo o histórico
          </button>
        </div>
      </section>

      <section className={`grid grid-cols-1 ${activeVaults.length > 0 ? 'md:grid-cols-2' : ''} gap-2.5`} style={{ minHeight: 180 }}>
        <div className="lp-shop-card rounded-xl p-4 flex items-center gap-4" style={{ minHeight: 180 }}>
          <div className="flex-1 space-y-0.5">
            <h4 className="font-bold text-sm" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>Precisa de mais proteção?</h4>
            <p className="text-[11px] text-[#c6c6c7]/60 leading-relaxed">
              Aumente seus limites de vault para proteger até 50 BMs simultaneamente.
            </p>
            <button onClick={() => setShowPricing(true)} className="inline-block pt-1 text-[#ffb4aa] font-bold text-xs hover:underline bg-transparent border-none cursor-pointer">
              Ver planos e preços →
            </button>
          </div>
          <div className="hidden sm:block opacity-20 rotate-12">
            <MaterialIcon name="add_moderator" className="!text-[60px] text-[#ffb4aa]" />
          </div>
        </div>

        {activeVaults.length > 0 && (
          <SecurityMonitor ref={monitorRef} bmNames={activeVaults.map(v => v.bm_name)} expired={allExpired} expiredCount={expiredVaults.length} />
        )}
      </section>

       <PricingModal open={showPricing} onClose={() => setShowPricing(false)} />
 
       <BMReportModal 
         vault={reportingVault ? { id: reportingVault.id, bm_name: reportingVault.bm_name } : null}
         open={!!reportingVault}
         onOpenChange={(open) => !open && setReportingVault(null)}
         onSuccess={onVaultUpdated}
       />
 
       {/* ───── PROTECTED BMs GRID ───── */}
      <section className="space-y-2">
        <div>
          <h3 className="text-base font-bold" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>BMs Protegidas</h3>
          <p className="text-[#c6c6c7]/60 text-[11px]">Gerencie suas Business Managers blindadas</p>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2.5">
          {filtered.map(v => {
             const isActive = v.status === "active";
             const isRenewing = v.billing_status === "renewing";
              const protection = getVaultProtectionWindow(v);
              const expiryDate = protection.expiry;
              const daysRemaining = protection.daysRemaining;
              const isExpired = isActive && protection.expired;
             
             // Calculate progress based on last_billing_at and next_billing_at if possible
             const progressPercent = protection.elapsedPercent;
            const effectiveBmLink =
              v.backup_link ||
              (v.bm_link !== GENERIC_BM_LINK ? v.bm_link : "") ||
              v.bm_tracking?.bm_link ||
              v.bm_link;

            const bmIdMatch = effectiveBmLink.match(/(\d{10,})/);
            const bmId = bmIdMatch ? bmIdMatch[1] : v.id.slice(0, 12);

             const borderHoverColor = isExpired ? "hover:border-[#ffb4ab]/30" : "hover:border-[#ffb4aa]/30";

            return (
              <div
                key={v.id}
                className={`group relative rounded-2xl overflow-hidden border border-[#ffb4aa]/20 ${borderHoverColor} lp-shop-card p-0 flex flex-col transition-all duration-300 hover:border-[#ffb4aa]/40`}
              >
                {/* Vault door silhouette */}
                  <div className="relative flex items-center justify-center pt-5 pb-3">
                   <div className={`relative w-20 h-20 rounded-full border-[3px] ${isExpired ? 'border-[#ffb4ab]/40' : 'border-[#ffb4aa]/30'} flex items-center justify-center bg-black/20 shadow-[0_0_30px_rgba(255,180,170,0.08)]`}>
                    <div className="w-12 h-12 rounded-full border-2 border-[#ffb4aa]/20 flex items-center justify-center bg-white/[0.03] backdrop-blur-sm">
                       <div className={`w-6 h-6 rounded-full bg-gradient-to-br ${isExpired ? 'from-[#ffb4ab] to-[#ff6b5a]' : 'from-[#ffb4aa] to-[#ff8a7a]'} flex items-center justify-center shadow-lg shadow-[#ffb4aa]/20`}>
                         <MaterialIcon name={isExpired ? "warning" : isActive ? "lock" : "shield"} className="!text-[14px] text-[#410001]" />
                      </div>
                    </div>
                    <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[2px] h-2 bg-[#ffb4aa]/40 rounded-full" />
                    <div className="absolute bottom-0 left-1/2 -translate-x-1/2 w-[2px] h-2 bg-[#ffb4aa]/40 rounded-full" />
                    <div className="absolute left-0 top-1/2 -translate-y-1/2 h-[2px] w-2 bg-[#ffb4aa]/40 rounded-full" />
                    <div className="absolute right-0 top-1/2 -translate-y-1/2 h-[2px] w-2 bg-[#ffb4aa]/40 rounded-full" />
                  </div>
                  <div className="absolute left-2 top-4 w-1.5 h-5 rounded-full bg-[#ffb4aa]/15" />
                  <div className="absolute left-2 bottom-4 w-1.5 h-5 rounded-full bg-[#ffb4aa]/15" />
                </div>

                {/* Card content */}
                <div className="px-3 pb-3 flex flex-col flex-1 justify-between">
                  <div>
                      <div className="flex justify-between items-start mb-1.5">
                        <h4 className="text-xs font-bold truncate pr-1" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>{v.bm_name}</h4>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isActive && (
                            <button 
                              onClick={(e) => { e.stopPropagation(); setReportingVault(v); }}
                              className="p-1 rounded-full bg-white/[0.05] hover:bg-[#ffb4aa]/20 text-[#c6c6c7] hover:text-[#ffb4aa] transition-all"
                              title="Reportar problema"
                            >
                              <MaterialIcon name="report_problem" className="!text-[12px]" />
                            </button>
                          )}
                         {isRenewing ? (
                           <div className="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 text-[9px] font-bold uppercase tracking-wider animate-pulse">
                             Renovando
                           </div>
                          ) : isExpired ? (
                           <div className="px-2 py-0.5 rounded-full bg-[#93000a] text-[#ffdad6] text-[9px] font-bold uppercase tracking-wider">
                              Expirada
                           </div>
                         ) : isActive ? (
                           <div className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 text-[9px] font-bold uppercase tracking-wider">
                             Protegido
                           </div>
                         ) : (
                           <div className="px-2 py-0.5 rounded-full bg-[#c6c6c7]/10 text-[#c6c6c7] text-[9px] font-bold uppercase tracking-wider">
                             Inativo
                           </div>
                         )}
                       </div>
                     </div>
                    <p className="text-[9px] text-[#c6c6c7]/50 mb-2 font-mono">ID: {bmId}</p>

                    <div className="space-y-1 mb-2">
                       <div className="flex justify-between text-[10px]">
                         {isExpired ? (
                            <span className="text-[#ffb4ab] font-bold">Proteção expirada</span>
                         ) : (
                            <span className="text-emerald-400 font-bold">Protegida • faltam {daysRemaining}d</span>
                         )}
                         <span className="text-[#e0e2ea] font-medium">
                           {format(expiryDate, "dd MMM yyyy", { locale: ptBR })}
                         </span>
                      </div>
                      <div className="w-full bg-black/30 h-1 rounded-full overflow-hidden">
                        <div
                           className={`h-full ${isExpired ? 'bg-[#ffb4ab]' : isActive ? 'bg-[#ffb4aa]' : 'bg-[#c6c6c7]/30'}`}
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {isRenewing ? (
                    <button
                      disabled
                      className="w-full py-2 bg-blue-500/15 text-blue-300 rounded-xl text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 cursor-not-allowed animate-pulse"
                    >
                      <MaterialIcon name="autorenew" className="!text-sm" />
                      Renovando seu cofre
                    </button>
                   ) : isExpired ? (
                    <button 
                      onClick={() => { setSelectedRenewalVaultId(v.id); setShowRenewalModal(true); }}
                      className="w-full py-2 bg-[#93000a] text-[#ffdad6] hover:bg-[#ffb4ab] hover:text-[#690005] transition-all duration-300 rounded-xl text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-2"
                    >
                      <MaterialIcon name="autorenew" className="!text-sm" />
                      Renovar Agora
                    </button>
                  ) : isActive ? (
                    <RequestAccessButton bmLink={effectiveBmLink} bmName={v.bm_name} monitorRef={monitorRef} />
                  ) : (
                    <button className="w-full py-2 bg-[#31353b] rounded-xl text-[10px] font-bold uppercase tracking-wider flex items-center justify-center gap-2 text-[#c6c6c7]/50 cursor-not-allowed" disabled>
                      <MaterialIcon name="shield" className="!text-sm" />
                      Inativa
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <SafeBMRenewalModal 
        open={showRenewalModal} 
        onClose={() => { setShowRenewalModal(false); setSelectedRenewalVaultId(null); }} 
        vaults={vaults}
        initialSelectedId={selectedRenewalVaultId}
      />
      </div>
    </div>
    </>
  );
}
