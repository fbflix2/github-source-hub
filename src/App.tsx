import { useState, useEffect } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { supabase, impersonationVerification } from "@/integrations/supabase/client";
import { User, Session } from "@supabase/supabase-js";
import { readImpersonationContext, matchesImpersonationTarget } from "@/lib/impersonation-context";
import { ThemeProvider } from "next-themes";
import { useTickets } from "@/hooks/useTickets";
import { useTeamPresenceTracker } from "@/hooks/useTeamPresence";
import logoFbflix from "@/assets/logo-fbflix.webp";
// Pages
import Auth from "./pages/Auth";
import SignupWhatsAppGate from "./components/SignupWhatsAppGate";
import Index from "./pages/Index";
import Loja from "./pages/Loja";
import Checkout from "./pages/Checkout";
import Subscriptions from "./pages/Subscriptions";
import SubscriptionManage from "./pages/SubscriptionManage";
import Orders from "./pages/Orders";
import ItemDetails from "./pages/ItemDetails";
import ItemDetailsHashRedirect from "./pages/ItemDetailsHashRedirect";
import Tutorials from "./pages/Tutorials";
import ApiDocs from "./pages/ApiDocs";
import Wallet from "./pages/Wallet";
import Advertise from "./pages/Advertise";
import Profile from "./pages/Profile";
import GanheAqui from "./pages/GanheAqui";
import ComoFunciona from "./pages/ComoFunciona";
import Suporte from "./pages/Suporte";
import Tickets from "./pages/Tickets";
import NotFound from "./pages/NotFound";
import Welcome from "./pages/Welcome";
import PrivacyPolicy from "./pages/PrivacyPolicy";
import CookiePolicy from "./pages/CookiePolicy";
import MeusDados from "./pages/MeusDados";
import { CookieConsent } from "./components/CookieConsent";
import TermsOfService from "./pages/TermsOfService";
import Sobre from "./pages/Sobre";
import Mercado from "./pages/Mercado";
import TokenFBX from "./pages/TokenFBX";
import ProductPage from "./pages/ProductPage";
import SaibaMaisFBX from "./pages/SaibaMaisFBX";
import MigrationLogin from "./pages/MigrationLogin";
import ResetPassword from "./pages/ResetPassword";
import Ferramentas from "./pages/Ferramentas";
import SafeBMClient from "./pages/SafeBMClient";
import SafeBMLanding from "./pages/SafeBMLanding";
import SafeBMCombos from "./pages/SafeBMCombos";
import MarketplacePremium from "./pages/MarketplacePremium";
import ClientContingencia from "./pages/ClientContingencia";
import ClientWarming from "./pages/ClientWarming";
import PagarInvoice from "./pages/PagarInvoice";
import Public2FA from "./pages/Public2FA";
import RevendaPortal from "./pages/revenda/RevendaPortal";
import RevendaCadastro from "./pages/revenda/RevendaCadastro";
import ResellerPublicStore from "./pages/ResellerPublicStore";
import CustomDomainRouter from "./components/CustomDomainRouter";
import ResellerClientGuard from "./components/ResellerClientGuard";
import ResellerBrandingApplier from "./components/ResellerBrandingApplier";

// SocialSafe Pages
import SocialSafeHome from "./pages/socialsafe/SocialSafeHome";
import SocialSafeListingDetail from "./pages/socialsafe/SocialSafeListingDetail";
import SocialSafeCreateListing from "./pages/socialsafe/SocialSafeCreateListing";
import SocialSafeAccount from "./pages/socialsafe/SocialSafeAccount";

// Admin Pages
import AdminLogin from "./pages/admin/AdminLogin";
import AdminMfaLogin from "./pages/admin/AdminMfaLogin";
import AdminDashboard from "./pages/admin/AdminDashboard";
import AdminProducts from "./pages/admin/AdminProducts";
import AdminEstoque from "./pages/admin/AdminEstoque";
import AdminBlocagem from "./pages/admin/AdminBlocagem";
import AdminSuporte from "./pages/admin/AdminSuporte";
import AdminAuditoria from "./pages/admin/AdminAuditoria";
import AdminNovaCompra from "./pages/admin/AdminNovaCompra";
import AdminNovaVenda from "./pages/admin/AdminNovaVenda";
import AdminBalanco from "./pages/admin/AdminBalanco";
import AdminClientes from "./pages/admin/AdminClientes";
import AdminAfiliados from "./pages/admin/AdminAfiliados";
import AdminRevendedores from "./pages/admin/AdminRevendedores";
import AdminRevendaProxyCusto from "./pages/admin/AdminRevendaProxyCusto";
import AdminCupons from "./pages/admin/AdminCupons";
import AdminTutoriais from "./pages/admin/AdminTutoriais";
import AdminBanners from "./pages/admin/AdminBanners";
import AdminNotificacoes from "./pages/admin/AdminNotificacoes";
import AdminTermos from "./pages/admin/AdminTermos";
import AdminConfiguracoes from "./pages/admin/AdminConfiguracoes";
import AdminSaudeSistema from "@/pages/admin/AdminSaudeSistema";
import AdminCriativos from "./pages/admin/AdminCriativos";
import AdminPlataforma from "./pages/admin/AdminPlataforma";
import AdminApi from "./pages/admin/AdminApi";
import AdminAssinaturas from "./pages/admin/AdminAssinaturas";
import AdminPagamentos from "./pages/admin/AdminPagamentos";
import AdminPedidos from "./pages/admin/AdminPedidos";
import AdminCarrinhosAbandonados from "./pages/admin/AdminCarrinhosAbandonados";
import AdminAnuncios from "./pages/admin/AdminAnuncios";
import AdminCentralProxy from "./pages/admin/AdminCentralProxy";
import AdminProxyInterno from "./pages/admin/AdminProxyInterno";
import AdminTeamChat from "./pages/admin/AdminTeamChat";
import AdminBlocoPadrao from "./pages/admin/AdminBlocoPadrao";
import AdminReciclagem from "./pages/admin/AdminReciclagem";
import AdminCentroCustos from "./pages/admin/AdminCentroCustos";
import AdminClientesAtivos from "./pages/admin/AdminClientesAtivos";
import AdminFeedbacks from "./pages/admin/AdminFeedbacks";
import AdminMigrados from "./pages/admin/AdminMigrados";
import AdminReposicoes from "./pages/admin/AdminReposicoes";
import AdminTrocas from "./pages/admin/AdminTrocas";
import AdminGestaoBMs from "./pages/admin/AdminGestaoBMs";
import AdminBmsRodadas from "./pages/admin/AdminBmsRodadas";
import AdminGestaoPerfis from "./pages/admin/AdminGestaoPerfis";

import PartnerRedirect from "./pages/PartnerRedirect";
import CampaignRedirect from "./pages/CampaignRedirect";
import AdminFBX from "./pages/admin/AdminFBX";
import AdminCentralInvestimentos from "./pages/admin/AdminCentralInvestimentos";
import AdminProjecaoLucro from "./pages/admin/AdminProjecaoLucro";
import AdminMetodologia from "./pages/admin/AdminMetodologia";
import AdminAquecimento from "./pages/admin/AdminAquecimento";
import AdminEsteiraAdmin from "./pages/admin/AdminEsteiraAdmin";
import AdminAquecimentoGuia from "./pages/admin/AdminAquecimentoGuia";
import AdminAquecimentoConfig from "./pages/admin/AdminAquecimentoConfig";
import AdminConfigEsteiras from "./pages/admin/AdminConfigEsteiras";
import AdminOperadorFinanceiro from "./pages/admin/AdminOperadorFinanceiro";
import AdminOperadorDashboard from "./pages/admin/AdminOperadorDashboard";
import AdminSaqueOperador from "./pages/admin/AdminSaqueOperador";
import AdminWhatsApp from "./pages/admin/AdminWhatsApp";
import AdminWhatsAppCRM from "./pages/admin/AdminWhatsAppCRM";
import AdminDepartments from "./pages/admin/AdminDepartments";
import AdminShopClone from "./pages/admin/AdminShopClone";
import AdminFerramentas2FA from "./pages/admin/AdminFerramentas2FA";
import AdminImageViewer from "./pages/admin/AdminImageViewer";
import AdminEmissorDoc from "./pages/admin/AdminEmissorDoc";
import AdminProxyBR from "./pages/admin/AdminProxyBR";
import AdminCaixa from "./pages/admin/AdminCaixa";
import AdminSafeBM from "./pages/admin/AdminSafeBM";
import AdminContingencia from "./pages/admin/AdminContingencia";
import AdminScaleProPool from "./pages/admin/AdminScaleProPool";
import AdminScaleProCombos from "./pages/admin/AdminScaleProCombos";
import AdminCobrancaAvulsa from "./pages/admin/AdminCobrancaAvulsa";
import AdminDashFabricio from "./pages/admin/AdminDashFabricio";
import AdminReposicaoFornecedor from "./pages/admin/AdminReposicaoFornecedor";
import AdminFornecedorRevisao from "./pages/admin/AdminFornecedorRevisao";
import AdminFornecedores from "./pages/admin/AdminFornecedores";
import AdminSiteEditor from "./pages/admin/AdminSiteEditor";
import AdminComprasFornecedor from "./pages/admin/AdminComprasFornecedor";
import AdminRecebimentoBMs from "./pages/admin/AdminRecebimentoBMs";
import BMFornecedorPortal from "./pages/BMFornecedorPortal";
import AdminSolicitacoesAmizade from "./pages/admin/AdminSolicitacoesAmizade";
import AdminBackupFb from "./pages/admin/AdminBackupFb";
import AdminLGPD from "./pages/admin/AdminLGPD";
import AdminOpenPix from "./pages/admin/AdminOpenPix";
import PublicAmizades from "./pages/PublicAmizades";
import FornecedorPublicPage from "./pages/FornecedorPublicPage";
import Status from "./pages/Status";
import { AdminLayout } from "./components/admin/AdminLayout";

// Layout
import { MainLayout } from "./components/layout/MainLayout";

// Cart
import { CartProvider } from "./contexts/CartContext";
import { FloatingCart } from "./components/FloatingCart";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      gcTime: 15 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

async function checkIsReseller(userId: string) {
  const { data } = await supabase
    .from("resellers")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();
  return !!data;
}

function AuthLoadingScreen() {
  const isCustomDomain =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-custom-domain") === "1";
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="flex items-center gap-2">
        {isCustomDomain ? (
          <div className="w-10 h-10 rounded-full border-2 border-primary/40 border-t-primary animate-spin" />
        ) : (
          <img src={logoFbflix} alt="FBFLIX" className="w-10 h-10 object-contain animate-pulse" />
        )}
        <span className="text-xl font-bold text-foreground">​</span>
      </div>
    </div>
  );
}

function AuthRedirectPreservingLocation() {
  const location = useLocation();
  const target = `${location.pathname}${location.search}`;
  const params = new URLSearchParams();
  params.set("redirect", target);
  return <Navigate to={`/auth?${params.toString()}`} replace />;
}

function ResellerAwareRedirect({ user, fallback }: { user: User; fallback: string }) {
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const mainHosts = ["fbflix.com.br", "www.fbflix.com.br", "fbflix1.lovable.app", "localhost"];

    if (readImpersonationContext().active) {
      checkIsReseller(user.id).then(value => {
        if (!cancelled) setTarget(value ? "/revenda" : fallback);
      }).catch(() => { if (!cancelled) setTarget(fallback); });
      return () => { cancelled = true; };
    }

    // FAST PATH: honor ?redirect=..., ?r=... or persisted reseller context after OAuth.
    // This keeps the customer inside the reseller context.
    try {
      const params = new URLSearchParams(window.location.search);
      const redirect = params.get("redirect");
      const resellerSlug = params.get("r") || localStorage.getItem("reseller_slug");
      const contextualRedirect = redirect && redirect.startsWith("/")
        ? redirect
        : resellerSlug
          ? `/r/${resellerSlug}`
          : null;
        if (contextualRedirect) {
        localStorage.removeItem("auth_redirect");
        const forwarded = new URLSearchParams();
        params.forEach((v, k) => {
          if (k !== "redirect" && k !== "type" && k !== "r") forwarded.append(k, v);
        });
        const qs = forwarded.toString();
        setTarget(qs ? `${contextualRedirect}?${qs}` : contextualRedirect);
        return () => { cancelled = true; };
      }
    } catch { /* noop */ }

    // Honor ?redirect=... on /auth so that a logged-in customer arriving
    // from a reseller store "Comprar" button lands on /checkout instead of
    // being kicked to /loja.
    const computeCustomerTarget = async (): Promise<string> => {
      try {
        const params = new URLSearchParams(window.location.search);
        const redirect = params.get("redirect");
        const persistedTarget = localStorage.getItem("auth_redirect");
        const persistedSlug = localStorage.getItem("reseller_slug");
        if (persistedTarget?.startsWith("/")) return persistedTarget;
        if (persistedSlug) return `/r/${persistedSlug}`;
        if (redirect && redirect.startsWith("/")) {
          const forwarded = new URLSearchParams();
          params.forEach((v, k) => {
            if (k !== "redirect" && k !== "type") forwarded.append(k, v);
          });
          const qs = forwarded.toString();
          return qs ? `${redirect}?${qs}` : redirect;
        }
        const host = window.location.hostname.toLowerCase();
        const isMainHost =
          mainHosts.includes(host) ||
          host.endsWith(".lovableproject.com") ||
          host.endsWith(".lovable.app");
        if (!isMainHost && (fallback === "/loja" || fallback === "/")) {
          const { data: slug } = await supabase.rpc("get_reseller_slug_by_domain", { _domain: host });
          if (slug) return `/r/${slug as string}`;
        }
      } catch { /* noop */ }
      return fallback;
    };
    checkIsReseller(user.id)
      .then(async (isReseller) => {
        const nextTarget = isReseller ? "/revenda" : await computeCustomerTarget();
        if (!cancelled) setTarget(nextTarget);
      })
      .catch(async () => {
        const nextTarget = await computeCustomerTarget();
        if (!cancelled) setTarget(nextTarget);
      });
    return () => {
      cancelled = true;
    };
  }, [fallback, user.id]);

  if (!target) return <AuthLoadingScreen />;
  return <Navigate to={target} replace />;
}

function ProductRedirect({ logo }: { logo: string }) {
  const { slug } = useParams();
  const navigate = useNavigate();

  useEffect(() => {
    if (!slug) return;

    const ua = navigator.userAgent;
    const isBot = /facebookexternalhit|Facebot|Twitterbot|WhatsApp|Telegram|Slackbot/i.test(ua);

    if (isBot) {
      window.location.href = `https://mxnlerkeygfvdnznoxld.functions.supabase.co/product-metadata/${slug}`;
    } else {
      navigate(`/produto/${slug}`, { replace: true });
    }
  }, [slug, navigate]);

  return (
    <div className="min-h-screen bg-[#030303] flex items-center justify-center">
      <div className="flex flex-col items-center gap-4">
        <img src={logo} alt="FBFLIX" className="w-16 h-16 object-contain animate-pulse" />
        <p className="text-white/60 text-sm animate-pulse">Carregando informações do produto...</p>
      </div>
    </div>
  );
}

function AuthenticatedApp({ user, onLogout }: { user: User; onLogout: () => void }) {
  const { totalUnread } = useTickets();
  const location = useLocation();
  const [userName, setUserName] = useState(user.user_metadata?.full_name || user.email?.split("@")[0] || "Usuário");
  const userEmail = user.email || "";
  const isDirectCheckout = location.pathname === "/checkout";
  const [isResellerAccount, setIsResellerAccount] = useState<boolean | null>(
    isDirectCheckout ? false : null,
  );

  useEffect(() => {
    const fetchProfileName = async () => {
      const { data } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("user_id", user.id)
        .maybeSingle();
      if (data?.full_name) setUserName(data.full_name);
    };
    fetchProfileName();
  }, [user.id]);

  useEffect(() => {
    if (isDirectCheckout) {
      setIsResellerAccount(false);
      return;
    }
    let cancelled = false;
    checkIsReseller(user.id)
      .then((isReseller) => {
        if (!cancelled) setIsResellerAccount(isReseller);
      })
      .catch(() => {
        if (!cancelled) setIsResellerAccount(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isDirectCheckout, user.id]);

  if (isResellerAccount === null) {
    return <AuthLoadingScreen />;
  }

  if (isResellerAccount) {
    return (
      <Routes>
        <Route path="/revenda" element={<RevendaPortal />} />
        <Route path="/revenda/cadastro" element={<RevendaCadastro />} />
        <Route
          element={
            <MainLayout
              userName={userName}
              userEmail={userEmail}
              onLogout={onLogout}
              unreadTickets={totalUnread}
              forceResellerMode
            />
          }
        >
          <Route path="/checkout" element={<Checkout />} />
          <Route path="/wallet" element={<Wallet />} />
          <Route path="/tickets" element={<Tickets />} />
          <Route path="/profile" element={<Profile />} />
        </Route>
        <Route path="*" element={<Navigate to="/revenda" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route path="/revenda/cadastro" element={<RevendaCadastro />} />
      <Route
        element={
          <MainLayout
            userName={userName}
            userEmail={userEmail}
            onLogout={onLogout}
            unreadTickets={totalUnread}
          />
        }
      >
        <Route path="/loja" element={<Loja />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/subscriptions" element={<Subscriptions />} />
        <Route path="/subscriptions/:code" element={<SubscriptionManage />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/item-details" element={<ItemDetailsHashRedirect />} />
        <Route path="/item-details/:orderId/:itemId" element={<ItemDetails />} />
        <Route path="/tutorials" element={<Tutorials />} />
        <Route path="/api-docs" element={<ApiDocs />} />
        <Route path="/wallet" element={<Wallet />} />
        <Route path="/advertise" element={<Advertise />} />
        <Route path="/parceria" element={<GanheAqui />} />
        <Route path="/como-funciona" element={<ComoFunciona />} />
        <Route path="/suporte" element={<Suporte />} />
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/mercado" element={<Mercado />} />
        <Route path="/mercado/token-fbx" element={<TokenFBX />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/ferramentas" element={<Ferramentas />} />
        <Route path="/safe-bm" element={<SafeBMClient />} />
        <Route path="/contingencia" element={<ClientContingencia />} />
        <Route path="/esteira-aquecimento" element={<ClientWarming />} />
        <Route path="/meus-dados" element={<MeusDados />} />
        <Route path="/" element={<Navigate to="/loja" replace />} />
      </Route>

      {/* SocialSafe Routes - outside MainLayout */}
      <Route path="/socialsafe" element={<SocialSafeHome />} />
      <Route path="/socialsafe/anuncio/:id" element={<SocialSafeListingDetail />} />
      <Route path="/socialsafe/criar-anuncio" element={<SocialSafeCreateListing />} />
      <Route path="/socialsafe/minha-conta" element={<SocialSafeAccount />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

const App = () => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const impersonation = readImpersonationContext();
  useTeamPresenceTracker(impersonation.active ? undefined : user?.id);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    let previousUserId: string | null = null;
    const context = readImpersonationContext();
    let verificationEpoch = 0;
    let initialVerificationPending = context.active && !!impersonationVerification;
    const loadingTimeout = window.setTimeout(() => {
      if (!mounted) return;
      console.warn('[auth] Initialization timeout, forcing unauthenticated state');
      setSession(null);
      setUser(null);
      setLoading(false);
    }, 8000);

    const commitAuthInit = (nextSession: Session | null) => {
      if (!mounted) return;
      window.clearTimeout(loadingTimeout);
      const nextUserId = nextSession?.user.id ?? null;
      if (previousUserId !== nextUserId) queryClient.clear();
      previousUserId = nextUserId;
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      setLoading(false);
    };

    const finishAuthInit = (nextSession: Session | null) => {
      if (!mounted || initialVerificationPending) return;
      if (!context.active) {
        commitAuthInit(nextSession);
        return;
      }
      const epoch = ++verificationEpoch;
      if (!nextSession || !matchesImpersonationTarget(context, nextSession.user.id)) {
        commitAuthInit(null);
        return;
      }
      // The client-side ID is not proof of authorization. Confirm the actual
      // authenticated user with Auth before rendering any customer routes.
      // Start outside onAuthStateChange to avoid locking its initialization.
      window.setTimeout(async () => {
        try {
          const { data, error } = await supabase.auth.getUser(nextSession.access_token);
          if (!mounted || epoch !== verificationEpoch) return;
          commitAuthInit(!error && matchesImpersonationTarget(context, data.user?.id) ? nextSession : null);
        } catch {
          if (mounted && epoch === verificationEpoch) commitAuthInit(null);
        }
      }, 0);
    };

    // IMPORTANT: Do NOT use async/await inside onAuthStateChange to avoid deadlocks
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        finishAuthInit(session);
        // A staff access tab is not an actual customer login. Never link the
        // client's account to the opener's reseller or mark client activity.
        if (context.active) return;

        // On sign-in, check staff redirect in a separate non-blocking call
        if (event === 'SIGNED_IN' && session?.user) {
          const userId = session.user.id;
          const authParams = new URLSearchParams(window.location.search);
          const redirectContext = authParams.get('redirect');
          const resellerSlug = authParams.get('r') || redirectContext?.match(/^\/r\/([^/?#]+)/)?.[1] || localStorage.getItem('reseller_slug');
          const isImpersonated = authParams.has('impersonated');

          if (resellerSlug) {
            localStorage.setItem('reseller_slug', resellerSlug);
            setTimeout(async () => {
              try {
                const { data: reseller } = await supabase.rpc('get_reseller_public_by_slug', { _slug: resellerSlug });
                const row = Array.isArray(reseller) ? reseller[0] : reseller;
                if (row?.id) {
                  await supabase.from('profiles').update({ reseller_id: row.id }).eq('user_id', userId);
                }
              } catch (err) {
                console.warn('[auth] reseller link failed:', err);
              }
            }, 150);
          }

          // Track real client first login (not impersonation)
          if (!isImpersonated) {
            setTimeout(async () => {
              try {
                const { data: profile } = await supabase
                  .from('profiles')
                  .select('first_login_at')
                  .eq('user_id', userId)
                  .maybeSingle();
                if (profile && !profile.first_login_at) {
                  await supabase
                    .from('profiles')
                    .update({ first_login_at: new Date().toISOString() })
                    .eq('user_id', userId);
                }
              } catch (err) {
                console.warn('[auth] first_login_at update failed:', err);
              }
            }, 100);
          }

          const redirectKey = `staff_redirect_${userId}`;
          if (sessionStorage.getItem(redirectKey)) return;

          const currentPath = window.location.pathname;
          if (currentPath.startsWith('/admin') || currentPath === '/auth' || currentPath === '/checkout' || currentPath === '/loja' || currentPath === '/profile' || currentPath === '/wallet' || currentPath.startsWith('/subscriptions') || currentPath.startsWith('/orders') || currentPath.startsWith('/item-details')) return;

          // Use setTimeout to avoid blocking auth state processing
          setTimeout(async () => {
            try {
              const { data: isAdmin } = await supabase.rpc('has_role', {
                _user_id: userId,
                _role: 'admin' as const,
              });
              let isStaff = !!isAdmin;
              if (!isStaff) {
                const { data: isMod } = await supabase.rpc('has_role', {
                  _user_id: userId,
                  _role: 'moderator' as const,
                });
                isStaff = !!isMod;
              }
              if (isStaff) {
                sessionStorage.setItem(redirectKey, 'true');
                window.location.href = '/admin';
              }
            } catch (err) {
              console.warn('[auth] Staff redirect check failed:', err);
            }
          }, 0);
        }
      }
    );

    if (initialVerificationPending && impersonationVerification) {
      // Do not display a previously stored session or a transient null while
      // the selected customer's one-time token is still being exchanged.
      impersonationVerification.then(nextSession => {
        initialVerificationPending = false;
        finishAuthInit(nextSession);
      }).catch(() => {
        initialVerificationPending = false;
        finishAuthInit(null);
      });
    } else {
      supabase.auth.getSession()
        .then(({ data: { session } }) => finishAuthInit(session))
        .catch((err) => {
          console.warn('[auth] getSession failed:', err);
          finishAuthInit(null);
        });
    }

    return () => {
      mounted = false;
      window.clearTimeout(loadingTimeout);
      subscription.unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    await supabase.auth.signOut(impersonation.active ? { scope: "local" } : undefined);
  };

  if (loading) {
    return <AuthLoadingScreen />;
  }

  if (impersonation.active && (!user || !matchesImpersonationTarget(impersonation, user.id))) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0a0505] text-white px-6">
        <div className="max-w-md rounded-2xl border border-amber-500/40 bg-zinc-900 p-6 space-y-4">
          <p className="text-xs font-bold text-amber-400 uppercase">Consulta administrativa interrompida</p>
          <h1 className="text-xl font-bold">Não foi possível validar o cliente selecionado.</h1>
          <p className="text-sm text-white/70">Para evitar mostrar dados de outra conta, nenhuma informação foi carregada. Feche esta aba e abra o cliente novamente pelo painel administrativo. Para contas bloqueadas, utilize a consulta de dados.</p>
          <button type="button" className="px-4 py-2 rounded-md bg-white/10 hover:bg-white/20" onClick={() => window.close()}>Fechar aba</button>
        </div>
      </div>
    );
  }

  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
      <QueryClientProvider client={queryClient}>
        <CartProvider>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <BrowserRouter>
              <SignupWhatsAppGate user={user} onLogout={handleLogout} impersonated={impersonation.active}>
              <CustomDomainRouter>
              <ResellerBrandingApplier />
              <ResellerClientGuard />
              <Routes>
                <Route
                  path="/auth"
                  element={user ? <ResellerAwareRedirect user={user} fallback={sessionStorage.getItem("product_redirect") || "/loja"} /> : <Auth />}
                />
                <Route
                  path="/welcome"
                  element={user ? <Welcome /> : <Navigate to="/auth" replace />}
                />
                <Route path="/" element={user ? <ResellerAwareRedirect user={user} fallback="/loja" /> : <Index />} />
                <Route path="/privacidade" element={<PrivacyPolicy />} />
                <Route path="/cookies" element={<CookiePolicy />} />
                <Route path="/termos" element={<TermsOfService />} />
                <Route path="/sobre" element={<Sobre />} />
                <Route path="/produto/:slug" element={<ProductPage />} />
                <Route 
                  path="/p/:slug" 
                  element={<ProductRedirect logo={logoFbflix} />} 
                />
                <Route path="/saiba-mais-fbx" element={<SaibaMaisFBX />} />
                <Route path="/saiba-mais-safebm" element={<SafeBMLanding />} />
                <Route path="/safe-bm/combos" element={<SafeBMCombos />} />
                <Route path="/marketplace" element={<MarketplacePremium />} />
                <Route path="/pagar/:code" element={<PagarInvoice />} />
                <Route path="/parceiro/:slug" element={<PartnerRedirect />} />
                <Route path="/c/:code" element={<CampaignRedirect />} />
                <Route path="/migrar" element={user ? <Navigate to="/welcome" replace /> : <MigrationLogin />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/2fa" element={<Public2FA />} />
                <Route path="/fornecedor/portal" element={<FornecedorPublicPage />} />
                <Route path="/fornecedor-bms" element={<BMFornecedorPortal />} />
                <Route path="/status" element={<Status />} />
                <Route path="/op/:slug" element={<PublicAmizades />} />
                <Route path="/revenda/cadastro" element={<RevendaCadastro />} />
                <Route path="/r/:slug" element={<ResellerPublicStore />} />

                {/* Admin routes */}
                <Route path="/admin/login" element={<AdminLogin />} />
                <Route path="/admin/mfa" element={<AdminMfaLogin />} />
                <Route path="/admin" element={<AdminLayout />}>
                  <Route index element={<AdminDashboard />} />
                  <Route path="produtos" element={<AdminProducts />} />
                  <Route path="estoque" element={<AdminEstoque />} />
                  <Route path="blocagem" element={<AdminBlocagem />} />
                  <Route path="reciclagem" element={<AdminReciclagem />} />
                  <Route path="suporte" element={<AdminSuporte />} />
                  <Route path="auditoria" element={<AdminAuditoria />} />
                  <Route path="auditoria/nova-compra" element={<AdminNovaCompra />} />
                  <Route path="pedidos/nova-venda" element={<AdminNovaVenda />} />
                  <Route path="auditoria/balanco" element={<AdminBalanco />} />
                  <Route path="auditoria/centro-custos" element={<AdminCentroCustos />} />
                  <Route path="auditoria/investimentos" element={<AdminCentralInvestimentos />} />
                  <Route path="auditoria/projecao-lucro" element={<AdminProjecaoLucro />} />
                  <Route path="auditoria/metodologia" element={<AdminMetodologia />} />
                  <Route path="auditoria/caixa" element={<AdminCaixa />} />
                  <Route path="pedidos" element={<AdminPedidos />} />
                  <Route path="pagamentos" element={<AdminPagamentos />} />
                  <Route path="carrinhos-abandonados" element={<AdminCarrinhosAbandonados />} />
                  <Route path="assinaturas" element={<AdminAssinaturas />} />
                  <Route path="central-proxy" element={<AdminCentralProxy />} />
                  <Route path="central-proxy/proxybr" element={<AdminProxyBR />} />
                  <Route path="central-proxy/interno" element={<AdminProxyInterno />} />
                  <Route path="clientes" element={<AdminClientes />} />
                  <Route path="clientes/ativos" element={<AdminClientesAtivos />} />
                  <Route path="afiliados" element={<AdminAfiliados />} />
                  <Route path="cupons" element={<AdminCupons />} />
                  <Route path="tutoriais" element={<AdminTutoriais />} />
                  <Route path="banners" element={<AdminBanners />} />
                  <Route path="notificacoes" element={<AdminNotificacoes />} />
                  <Route path="termos" element={<AdminTermos />} />
                  <Route path="configuracoes" element={<AdminConfiguracoes />} />
                  <Route path="configuracoes/saude" element={<AdminSaudeSistema />} />
                  <Route path="configuracoes/plataforma" element={<AdminPlataforma />} />
                  <Route path="configuracoes/usuarios" element={<AdminConfiguracoes />} />
                  <Route path="configuracoes/bloco-padrao" element={<AdminBlocoPadrao />} />
                  <Route path="configuracoes/feedbacks" element={<AdminFeedbacks />} />
                  <Route path="configuracoes/migrados" element={<AdminMigrados />} />
                  <Route path="configuracoes/criativos" element={<AdminCriativos />} />
                  <Route path="reposicoes" element={<AdminReposicoes />} />
                  <Route path="trocas" element={<AdminTrocas />} />
                  <Route path="gestao-bms" element={<AdminGestaoBMs />} />
                  <Route path="bms-rodadas" element={<AdminBmsRodadas />} />
                  <Route path="gestao-perfis" element={<AdminGestaoPerfis />} />
                  <Route path="parceiros" element={<AdminAfiliados />} />
                  <Route path="revendedores" element={<AdminRevendedores />} />
                  <Route path="revendedores/custo-proxy" element={<AdminRevendaProxyCusto />} />
                  <Route path="api" element={<AdminApi />} />
                  <Route path="anuncios" element={<AdminAnuncios />} />
                  <Route path="chat" element={<AdminTeamChat />} />
                  <Route path="fbx" element={<AdminFBX />} />
                  <Route path="aquecimento" element={<AdminAquecimento />} />
                  <Route path="esteira-admin" element={<AdminEsteiraAdmin />} />
                  <Route path="aquecimento-guia" element={<AdminAquecimentoGuia />} />
                  <Route path="aquecimento-config" element={<AdminAquecimentoConfig />} />
                  <Route path="config-esteiras" element={<AdminConfigEsteiras />} />
                  <Route path="operador-financeiro" element={<AdminOperadorFinanceiro />} />
                  <Route path="operador-dashboard" element={<AdminOperadorDashboard />} />
                  <Route path="saque-operador" element={<AdminSaqueOperador />} />
                  <Route path="fornecedor" element={<AdminShopClone />} />
                  <Route path="ferramentas-2fa" element={<AdminFerramentas2FA />} />
                  <Route path="imagens" element={<AdminImageViewer />} />
                  <Route path="emissor-doc" element={<AdminEmissorDoc />} />
                  <Route path="safe-bm" element={<AdminSafeBM />} />
                  <Route path="contingencia" element={<AdminContingencia />} />
                  <Route path="scale-pro-pool" element={<AdminScaleProPool />} />
                  <Route path="scale-pro-combos" element={<AdminScaleProCombos />} />
                  <Route path="cobranca-avulsa" element={<AdminCobrancaAvulsa />} />
                  <Route path="reposicao-fornecedor" element={<AdminReposicaoFornecedor />} />
                  <Route path="fornecedor-revisao" element={<AdminFornecedorRevisao />} />
                  <Route path="fornecedores" element={<AdminFornecedores />} />
                  <Route path="configuracoes/site" element={<AdminSiteEditor />} />
                  <Route path="whatsapp" element={<AdminWhatsApp />} />
                  <Route path="whatsapp-crm" element={<AdminWhatsAppCRM />} />
                  <Route path="configuracoes/departamentos" element={<AdminDepartments />} />
                  <Route path="compras-fornecedor" element={<AdminComprasFornecedor />} />
                  <Route path="recebimento-bms" element={<AdminRecebimentoBMs />} />
                  <Route path="solicitacoes-amizade" element={<AdminSolicitacoesAmizade />} />
                  <Route path="backup-fb" element={<AdminBackupFb />} />
                  <Route path="openpix" element={<AdminOpenPix />} />
                  <Route path="lgpd" element={<AdminLGPD />} />
                </Route>
                <Route path="/admin/dash-fabricio" element={<AdminDashFabricio />} />

                {/* Protected routes */}
                {user ? (
                  <Route path="/*" element={<AuthenticatedApp key={user.id} user={user} onLogout={handleLogout} />} />
                ) : (
                  <Route path="*" element={<AuthRedirectPreservingLocation />} />
                )}
              </Routes>
              </CustomDomainRouter>
              <FloatingCart />
              <CookieConsent />
              </SignupWhatsAppGate>
            </BrowserRouter>
          </TooltipProvider>
        </CartProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
};

export default App;
