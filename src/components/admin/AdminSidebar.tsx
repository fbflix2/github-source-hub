import { useState, useEffect } from "react";
import logoFbflix from "@/assets/logo-fbflix.webp";
import { NavLink, useLocation } from "react-router-dom";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useTeamChatNotifications } from "@/hooks/useTeamChatNotifications";
import { normalizeAdminAllowedPaths, isAdminFinancialPath } from "@/lib/admin-permissions";
import { 
  LayoutDashboard, 
  Package, 
  ShoppingCart, 
  CreditCard, 
  Users, 
  UserCheck, 
  Ticket, 
  GraduationCap, 
  Image, 
  Bell, 
  FileText, 
  Settings, 
  Key,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Play,
  Monitor,
  Warehouse,
  Globe,
  ClipboardCheck,
  Headphones,
  Palette,
  Megaphone,
  ShieldCheck,
  MessageCircle,
  Shield,
  Recycle,
  Star,
  RefreshCw,
  PackageCheck,
  ArrowRightLeft,
  Briefcase,
  Coins,
  Flame,
  CircleUser,
  Store,
  KeyRound,
  ImageIcon,
  ShieldAlert,
  Receipt,
  HelpCircle,
  Wallet,
  BarChart3,
  Building2,
  HardDrive,
  Activity,
} from "lucide-react";

interface SubItem {
  title: string;
  icon: any;
  path: string;
}

interface MenuItem {
  title: string;
  icon: any;
  path: string;
  subItems?: SubItem[];
  operatorOnly?: boolean;
}

const allMenuItems: MenuItem[] = [
  { title: "Dashboard", icon: LayoutDashboard, path: "/admin", subItems: [
    { title: "Painel FBFLIX", icon: LayoutDashboard, path: "/admin" },
    { title: "Dash Fabricio", icon: Coins, path: "/admin/dash-fabricio" },
  ]},
  { title: "Suporte", icon: Headphones, path: "/admin/suporte" },
  { title: "Auditoria", icon: ClipboardCheck, path: "/admin/auditoria" },
  { title: "Estoque", icon: Warehouse, path: "/admin/estoque" },
  { title: "Blocagem", icon: Shield, path: "/admin/blocagem" },
  { title: "Gestão Itens", icon: Briefcase, path: "/admin/gestao-bms", subItems: [
    { title: "Gestão BMs", icon: Briefcase, path: "/admin/gestao-bms" },
    { title: "Gestão Perfis", icon: CircleUser, path: "/admin/gestao-perfis" },
    { title: "BMs Rodadas", icon: Store, path: "/admin/bms-rodadas" },
    { title: "Safe BM", icon: ShieldCheck, path: "/admin/safe-bm" },
    { title: "Reposições", icon: RefreshCw, path: "/admin/reposicoes" },
    { title: "Trocas", icon: ArrowRightLeft, path: "/admin/trocas" },
    { title: "Reciclagem", icon: Recycle, path: "/admin/reciclagem" },
  ]},
  { title: "Produtos", icon: Package, path: "/admin/produtos" },
  { title: "BMs Rodadas", icon: Store, path: "/admin/bms-rodadas" },
  { title: "Pedidos", icon: ShoppingCart, path: "/admin/pedidos" },
  { title: "Pagamentos", icon: CreditCard, path: "/admin/pagamentos" },
  { title: "Carrinhos Abandonados", icon: ShoppingCart, path: "/admin/carrinhos-abandonados" },
  { title: "Cobrança Avulsa", icon: Receipt, path: "/admin/cobranca-avulsa" },
  { title: "Central Proxy", icon: Globe, path: "/admin/central-proxy", subItems: [
    { title: "ProxyFbflix", icon: Globe, path: "/admin/central-proxy" },
    { title: "Proxy Interno", icon: Shield, path: "/admin/central-proxy/interno" },
    { title: "Assinaturas", icon: Monitor, path: "/admin/assinaturas" },
  ]},
  { title: "Scale Pro", icon: ShieldAlert, path: "/admin/contingencia" },
  { title: "Pool Scale Pro", icon: ShieldAlert, path: "/admin/scale-pro-pool" },
  { title: "Combos Scale Pro", icon: ShieldAlert, path: "/admin/scale-pro-combos" },
  { title: "Fornecedores", icon: PackageCheck, path: "/admin/fornecedores", subItems: [
    { title: "Gerenciar Fornecedores", icon: Users, path: "/admin/fornecedores" },
    { title: "Revisão de Envios", icon: PackageCheck, path: "/admin/fornecedor-revisao" },
    { title: "Reposição Fornecedor", icon: RefreshCw, path: "/admin/reposicao-fornecedor" },
    { title: "Compras Fornecedor", icon: Package, path: "/admin/compras-fornecedor" },
    { title: "Recebimento BMs", icon: PackageCheck, path: "/admin/recebimento-bms" },
    { title: "Fornecedor secreto 1", icon: Store, path: "/admin/fornecedor" },
  ]},
  { title: "Solicitações de Amizade", icon: Users, path: "/admin/solicitacoes-amizade" },
  { title: "Backup Fb", icon: HardDrive, path: "/admin/backup-fb" },
  { title: "Saldo OpenPix", icon: Wallet, path: "/admin/openpix" },
  { title: "LGPD", icon: ShieldCheck, path: "/admin/lgpd" },
  { title: "Aquecimento", icon: Flame, path: "/admin/aquecimento" },
  { title: "Config Esteiras", icon: Settings, path: "/admin/config-esteiras" },
  { title: "Dashboard", icon: BarChart3, path: "/admin/operador-dashboard", operatorOnly: true },
  { title: "Financeiro", icon: Wallet, path: "/admin/operador-financeiro", operatorOnly: true },
  { title: "Saque Operador", icon: Wallet, path: "/admin/saque-operador" },
  { title: "Config. Operador", icon: Settings, path: "/admin/aquecimento-config", operatorOnly: true },
  { title: "Como Funciona?", icon: HelpCircle, path: "/admin/aquecimento-guia", operatorOnly: true },
  { title: "Ferramentas", icon: KeyRound, path: "/admin/ferramentas-2fa", subItems: [
    { title: "Ferramentas", icon: KeyRound, path: "/admin/ferramentas-2fa" },
    { title: "Esteira Admin", icon: Settings, path: "/admin/esteira-admin" },
    { title: "Imagens", icon: ImageIcon, path: "/admin/imagens" },
    { title: "Emissor Doc", icon: ImageIcon, path: "/admin/emissor-doc" },
  ]},
  { title: "Clientes", icon: Users, path: "/admin/clientes" },
  { title: "Afiliados", icon: UserCheck, path: "/admin/afiliados" },
  { title: "Parceiros", icon: Users, path: "/admin/parceiros" },
  { title: "Revendedores", icon: Store, path: "/admin/revendedores", subItems: [
    { title: "Revendedores", icon: Store, path: "/admin/revendedores" },
    { title: "Custo por proxy", icon: Coins, path: "/admin/revendedores/custo-proxy" },
  ]},
  { title: "Cupons", icon: Ticket, path: "/admin/cupons" },
  { title: "Anúncios", icon: Megaphone, path: "/admin/anuncios" },
  { title: "Notificações", icon: Bell, path: "/admin/notificacoes" },
  { title: "WhatsApp", icon: MessageCircle, path: "/admin/whatsapp" },
  { title: "CRM WhatsApp", icon: MessageCircle, path: "/admin/whatsapp-crm" },
  { title: "Chat Equipe", icon: MessageCircle, path: "/admin/chat" },
  { title: "Configurações", icon: Settings, path: "/admin/configuracoes", subItems: [
    { title: "Editor do Site", icon: Globe, path: "/admin/configuracoes/site" },
    { title: "Plataforma", icon: Palette, path: "/admin/configuracoes/plataforma" },
    { title: "Banners", icon: Image, path: "/admin/banners" },
    { title: "Tutoriais", icon: GraduationCap, path: "/admin/tutoriais" },
    { title: "Termos de uso", icon: FileText, path: "/admin/termos" },
    { title: "Bloco Padrão", icon: FileText, path: "/admin/configuracoes/bloco-padrao" },
    { title: "Feedbacks", icon: Star, path: "/admin/configuracoes/feedbacks" },
    { title: "Criativos Afiliados", icon: Image, path: "/admin/configuracoes/criativos" },
    { title: "Usuários e Acessos", icon: ShieldCheck, path: "/admin/configuracoes/usuarios" },
    { title: "Saúde do Sistema", icon: Activity, path: "/admin/configuracoes/saude" },
    { title: "Departamentos", icon: Building2, path: "/admin/configuracoes/departamentos" },
    { title: "API | Token", icon: Key, path: "/admin/api" },
    { title: "Clientes Migrados", icon: Users, path: "/admin/configuracoes/migrados" },
    { title: "Token FBX", icon: Coins, path: "/admin/fbx" },
  ]},
];

export function AdminSidebar() {
  const [collapsed, setCollapsed] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState<string[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const location = useLocation();
  const isWhatsAppCRM = location.pathname === "/admin/whatsapp-crm";
  const { hasUnread, unreadCount } = useTeamChatNotifications();
  const [logoStyles, setLogoStyles] = useState({ height: 56, paddingTop: 24 });

  useEffect(() => {
    supabase.from("site_settings").select("value").eq("key", "landing_page_config").maybeSingle().then(({ data }) => {
      if (data?.value) {
        try {
          const cfg = JSON.parse(data.value);
          setLogoStyles({
            height: Number(cfg.hero?.logoHeightAdmin) || 56,
            paddingTop: Number(cfg.hero?.logoMarginTopAdmin) || 24
          });
        } catch {}
      }
    });
  }, []);

  useEffect(() => {
    checkPermissions();
  }, []);

  const checkPermissions = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      // Check if user is admin
      const { data: isAdmin } = await supabase.rpc("has_role", { _user_id: user.id, _role: "admin" as any });
      if (isAdmin) {
        setMenuItems(allMenuItems.filter(item => !item.operatorOnly));
        return;
      }

      // Check if moderator - fetch permissions
      const { data: perms } = await supabase
        .from("moderator_permissions")
        .select("allowed_paths")
        .eq("user_id", user.id)
        .maybeSingle();

      if (!perms || !perms.allowed_paths || perms.allowed_paths.length === 0) {
        // No permissions set = show all (backwards compatible)
        setMenuItems(allMenuItems.filter(item => !isAdminFinancialPath(item.path)).map(item => item.subItems ? {...item, subItems:item.subItems.filter(sub => !isAdminFinancialPath(sub.path))} : item));
        return;
      }

      const allowed = normalizeAdminAllowedPaths(perms.allowed_paths as string[]);

      // Filter menu items
      const filtered = allMenuItems
        .map(item => {
          if (item.subItems) {
            const filteredSubs = item.subItems.filter(sub => allowed.has(sub.path) && !isAdminFinancialPath(sub.path));
            if (filteredSubs.length === 0) return null;
            return { ...item, subItems: filteredSubs };
          }
          return allowed.has(item.path) && !isAdminFinancialPath(item.path) ? item : null;
        })
        .filter(Boolean) as MenuItem[];

      setMenuItems(filtered);
    } catch (err) {
      console.error("Error checking permissions:", err);
    }
  };

  const toggleExpanded = (path: string) => {
    setExpandedMenus(prev => 
      prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path]
    );
  };

  return (
    <aside 
      className={cn(
        "relative z-20 flex flex-col justify-between border-r border-white/5 backdrop-blur-md transition-all duration-300",
        isWhatsAppCRM ? "bg-[#0F1013]" : "bg-[#120808]/80",
        collapsed ? "w-16" : "w-56"
      )}
    >
      <div className="flex flex-col h-full overflow-hidden">
         {/* Logo */}
         <div className={cn(
           "flex-none flex items-center px-4 transition-all duration-300",
           collapsed ? "justify-center pt-6" : "justify-center px-6"
         )} style={{ paddingTop: collapsed ? undefined : `${logoStyles.paddingTop}px` }}>
           <img 
             src={logoFbflix} 
             alt="FBFLIX" 
             style={{ height: collapsed ? '32px' : `${logoStyles.height}px` }}
             className={cn(
               "transition-all duration-300 object-contain"
             )} 
           />
         </div>

        {/* Navigation */}
        <nav className="flex-1 px-2 space-y-0.5 overflow-y-auto">
          {menuItems.map((item) => {
            const isActive = location.pathname === item.path || 
              (item.path !== "/admin" && location.pathname.startsWith(item.path));
            const hasSubItems = 'subItems' in item && item.subItems;
            const isExpanded = expandedMenus.includes(item.path);
            
            return (
              <div key={item.path}>
                <div className="flex items-center">
                  <NavLink
                    to={hasSubItems ? "#" : item.path}
                    onClick={(e) => {
                      if (hasSubItems) {
                        e.preventDefault();
                        toggleExpanded(item.path);
                      }
                    }}
                    className={cn(
                      "flex items-center gap-2 px-3 py-2 rounded-lg transition-all group flex-1",
                      isActive && !hasSubItems
                        ? "bg-primary shadow-lg shadow-primary/20 text-white" 
                        : "text-white/60 hover:bg-white/5 hover:text-white"
                    )}
                  >
                    <item.icon className={cn(
                      "size-4 transition-colors",
                      isActive && !hasSubItems ? "text-white" : "group-hover:text-primary",
                      item.path === "/admin/chat" && hasUnread && "animate-bounce text-green-400"
                    )} />
                    {!collapsed && (
                      <>
                        <span className={cn(
                          "text-xs font-medium flex-1",
                          item.path === "/admin/chat" && hasUnread && "text-green-400 font-bold"
                        )}>
                          {item.title}
                        </span>
                        {hasSubItems && (
                          <ChevronDown className={cn(
                            "size-3 transition-transform duration-200",
                            isExpanded && "rotate-180"
                          )} />
                        )}
                      </>
                    )}
                    {/* Chat unread badge */}
                    {item.path === "/admin/chat" && hasUnread && (
                      <span className="relative flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full bg-green-500 text-white text-[10px] font-bold shadow-lg shadow-green-500/40">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-40" />
                        <span className="relative">{unreadCount > 99 ? "99+" : unreadCount}</span>
                      </span>
                    )}
                  </NavLink>
                </div>
                
                {/* Sub Items */}
                {hasSubItems && isExpanded && !collapsed && (
                  <div className="ml-4 mt-0.5 space-y-0.5 border-l border-white/10 pl-2">
                    {item.subItems!.map((sub) => {
                      const isSubActive = location.pathname === sub.path;
                      return (
                        <NavLink
                          key={sub.path}
                          to={sub.path}
                          className={cn(
                            "flex items-center gap-2 px-3 py-1.5 rounded-lg transition-all text-xs font-medium",
                            isSubActive
                              ? "bg-primary/20 text-primary"
                              : "text-white/50 hover:bg-white/5 hover:text-white"
                          )}
                        >
                          <sub.icon className="size-3.5" />
                          <span>{sub.title}</span>
                        </NavLink>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Collapse Button */}
        <div className="flex-none p-2 border-t border-white/5">
          <button 
            onClick={() => setCollapsed(!collapsed)}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg h-8 px-3 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white transition-all text-xs font-medium"
          >
            {collapsed ? (
              <ChevronRight className="size-3.5" />
            ) : (
              <>
                <ChevronLeft className="size-3.5" />
                <span>Recolher</span>
              </>
            )}
          </button>
        </div>
      </div>
    </aside>
  );
}
