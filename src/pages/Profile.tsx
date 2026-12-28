import { storedWhatsappPhone, WHATSAPP_EXAMPLE } from "@/lib/whatsapp-phone";
import { useState, useEffect } from "react";
import { toast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { PartnerDashboard } from "@/components/partner/PartnerDashboard";
import { ApiManagement } from "@/components/partner/ApiManagement";

interface ProfileFormData {
  full_name: string;
  cpf: string;
  birth_date: string;
  address: string;
  rua: string;
  numero: string;
  bairro: string;
  cidade: string;
  estado: string;
  cep: string;
  whatsapp: string;
  email: string;
  lauth_email: string;
  lauth_enabled: boolean;
  preferred_proxy_city: string;
  show_proxy_city_on_checkout: boolean;
  automatic_invoice: boolean;
}

export default function Profile() {
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNew, setPwNew] = useState("");
  const [pwConfirm, setPwConfirm] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwShow, setPwShow] = useState(false);
  const [formData, setFormData] = useState<ProfileFormData>({
    full_name: "",
    cpf: "",
    birth_date: "",
    address: "",
    rua: "",
    numero: "",
    bairro: "",
    cidade: "",
    estado: "",
    cep: "",
    whatsapp: "",
    email: "",
    lauth_email: "",
    lauth_enabled: false,
    preferred_proxy_city: "all",
    show_proxy_city_on_checkout: false,
    automatic_invoice: false,
  });
  const PROXY_CITIES = [
    { value: "all", label: "🇧🇷 Aleatório (Brasil)" },
    { value: "São Paulo", label: "🇧🇷 São Paulo" },
    { value: "Rio de Janeiro", label: "🇧🇷 Rio de Janeiro" },
    { value: "Belo Horizonte", label: "🇧🇷 Belo Horizonte" },
    { value: "Curitiba", label: "🇧🇷 Curitiba" },
    { value: "Porto Alegre", label: "🇧🇷 Porto Alegre" },
    { value: "Brasília", label: "🇧🇷 Brasília" },
    { value: "Fortaleza", label: "🇧🇷 Fortaleza" },
    { value: "Salvador", label: "🇧🇷 Salvador" },
    { value: "Recife", label: "🇧🇷 Recife" },
    { value: "Goiânia", label: "🇧🇷 Goiânia" },
    { value: "all_us", label: "🇺🇸 Aleatório (EUA)" },
    { value: "New York", label: "🇺🇸 New York" },
    { value: "Los Angeles", label: "🇺🇸 Los Angeles" },
    { value: "Chicago", label: "🇺🇸 Chicago" },
    { value: "Miami", label: "🇺🇸 Miami" },
    { value: "Dallas", label: "🇺🇸 Dallas" },
    { value: "Atlanta", label: "🇺🇸 Atlanta" },
    { value: "Seattle", label: "🇺🇸 Seattle" },
    { value: "San Francisco", label: "🇺🇸 San Francisco" },
    { value: "Houston", label: "🇺🇸 Houston" },
    { value: "Phoenix", label: "🇺🇸 Phoenix" }
  ];

  const [verified, setVerified] = useState(false);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"profile" | "partner" | "api">("profile");
  const [isPartner, setIsPartner] = useState(false);
  const [isApiAuthorized, setIsApiAuthorized] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [userRole, setUserRole] = useState<string | null>(null);

  useEffect(() => {
    const loadProfile = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { setLoading(false); return; }
      
      setUserId(session.user.id);
      setFormData(prev => ({ ...prev, email: session.user.email || "" }));

      const { data: profile } = await supabase
        .from("profiles")
        .select("*")
        .eq("user_id", session.user.id)
        .single();

      if (profile) {
        setFormData({
          full_name: profile.full_name || "",
          cpf: (profile as any).cpf || "",
          birth_date: (profile as any).birth_date || "",
          address: profile.address || "",
          rua: (profile as any).rua || "",
          numero: (profile as any).numero || "",
          bairro: (profile as any).bairro || "",
          cidade: (profile as any).cidade || "",
          estado: (profile as any).estado || "",
          cep: profile.cep || "",
          whatsapp: profile.phone || "",
          email: session.user.email || "",
          lauth_email: (profile as any).lauth_email || "",
          lauth_enabled: (profile as any).lauth_enabled || false,
          preferred_proxy_city: (profile as any).preferred_proxy_city || "all",
          show_proxy_city_on_checkout: (profile as any).show_proxy_city_on_checkout ?? false,
          automatic_invoice: (profile as any).automatic_invoice ?? false,
        });
        setVerified((profile as any).verified || false);
        setDocumentUrl((profile as any).document_url || null);
        setAvatarUrl(profile.avatar_url || null);
        setIsApiAuthorized((profile as any).is_api_authorized || false);
      }

      // Fetch user role
      const { data: roles } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", session.user.id)
        .in("role", ["admin", "moderator"]);

      if (roles && roles.length > 0) {
        // Prefer admin over moderator
        const hasAdmin = roles.some(r => r.role === "admin");
        setUserRole(hasAdmin ? "admin" : "moderator");
      }

      setLoading(false);
    };
    loadProfile();
  }, []);

  const isProfileComplete = () => {
    return formData.full_name.trim() !== "" &&
      formData.cpf.trim() !== "" &&
      formData.birth_date !== "" &&
      formData.address.trim() !== "" &&
      formData.cep.trim() !== "" &&
      formData.whatsapp.trim() !== "" &&
      documentUrl !== null;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) return;

    // Dados fiscais obrigatórios para emissão automática de NFS-e
    const cpfDigits = formData.cpf.replace(/\D/g, "");
    const cepDigits = formData.cep.replace(/\D/g, "");
    const missing: string[] = [];
    if (!formData.full_name.trim()) missing.push("Nome completo");
    if (cpfDigits.length !== 11 && cpfDigits.length !== 14) missing.push("CPF/CNPJ válido");
    if (!formData.rua.trim()) missing.push("Rua");
    if (!formData.numero.trim()) missing.push("Número");
    if (!formData.bairro.trim()) missing.push("Bairro");
    if (!formData.cidade.trim()) missing.push("Cidade");
    if (formData.estado.trim().length !== 2) missing.push("Estado (UF)");
    if (cepDigits.length !== 8) missing.push("CEP");
    if (missing.length > 0) {
      toast({
        title: "Dados fiscais incompletos",
        description: `Preencha para emitirmos sua nota fiscal: ${missing.join(", ")}.`,
        variant: "destructive",
      });
      return;
    }

    const canonicalWhatsApp = formData.whatsapp.trim() ? storedWhatsappPhone(formData.whatsapp) : null;
    if (formData.whatsapp.trim() && !canonicalWhatsApp) {
      toast({ title: "WhatsApp inválido", description: "Inclua + e o código do país para números internacionais.", variant: "destructive" });
      return;
    }
    setSaving(true);

    const shouldVerify = isProfileComplete() && !verified;

    const { error } = await supabase
      .from("profiles")
      .update({
        full_name: formData.full_name,
        cpf: formData.cpf,
        birth_date: formData.birth_date || null,
        address: formData.address,
        rua: formData.rua,
        numero: formData.numero,
        bairro: formData.bairro,
        cidade: formData.cidade,
        estado: formData.estado,
        cep: formData.cep,
        phone: canonicalWhatsApp,
        document_url: documentUrl,
        verified: shouldVerify ? true : verified,
        lauth_email: formData.lauth_email,
        lauth_enabled: formData.lauth_enabled,
        preferred_proxy_city: formData.preferred_proxy_city,
        show_proxy_city_on_checkout: formData.show_proxy_city_on_checkout,
        automatic_invoice: formData.automatic_invoice,
      } as any)
      .eq("user_id", userId);

    setSaving(false);
    if (error) {
      toast({ title: "Erro ao salvar", description: error.message, variant: "destructive" });
    } else {
      if (shouldVerify) setVerified(true);
      toast({
        title: shouldVerify ? "Perfil verificado! ✅" : "Perfil atualizado!",
        description: shouldVerify
          ? "Parabéns! Seu perfil foi verificado com sucesso."
          : "Suas informações foram salvas com sucesso.",
      });
    }
  };

  const handleDocumentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !userId) return;

    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "Arquivo muito grande", description: "O tamanho máximo é 5MB.", variant: "destructive" });
      return;
    }

    setUploading(true);
    const ext = file.name.split(".").pop();
    const path = `${userId}/documento.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("documents")
      .upload(path, file, { upsert: true });

    if (uploadError) {
      toast({ title: "Erro no upload", description: uploadError.message, variant: "destructive" });
      setUploading(false);
      return;
    }

    const { data: urlData } = supabase.storage.from("documents").getPublicUrl(path);
    setDocumentUrl(urlData.publicUrl);
    setUploading(false);
    toast({ title: "Documento enviado!", description: "Salve as alterações para confirmar." });
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !userId) return;

    const { validateImageFile } = await import("@/lib/file-validation");
    const validation = await validateImageFile(file, 2);
    if (!validation.valid) {
      toast({ title: "Arquivo inválido", description: validation.error, variant: "destructive" });
      return;
    }

    setUploadingAvatar(true);
    const ext = file.name.split(".").pop();
    const path = `${userId}/avatar.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("avatars")
      .upload(path, file, { upsert: true });

    if (uploadError) {
      toast({ title: "Erro no upload", description: uploadError.message, variant: "destructive" });
      setUploadingAvatar(false);
      return;
    }

    const { data: urlData } = supabase.storage.from("avatars").getPublicUrl(path);
    const newUrl = `${urlData.publicUrl}?t=${Date.now()}`;

    await supabase.from("profiles").update({ avatar_url: newUrl } as any).eq("user_id", userId);
    setAvatarUrl(newUrl);
    setUploadingAvatar(false);
    toast({ title: "Foto atualizada!", description: "Sua foto de perfil foi alterada." });
  };

  const formatCpf = (value: string) => {
    const digits = value.replace(/\D/g, "").slice(0, 11);
    return digits
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
  };

  const fetchAddressByCep = async (cep: string) => {
    const cleanedCep = cep.replace(/\D/g, "");
    if (cleanedCep.length !== 8) return;

    try {
      const response = await fetch(`https://viacep.com.br/ws/${cleanedCep}/json/`);
      const data = await response.json();

      if (!data.erro) {
        setFormData(prev => ({
          ...prev,
          rua: data.logradouro || prev.rua,
          bairro: data.bairro || prev.bairro,
          cidade: data.localidade || prev.cidade,
          estado: data.uf || prev.estado,
          cep: data.cep || prev.cep
        }));
        toast({
          title: "Endereço preenchido!",
          description: "As informações foram recuperadas com base no CEP informado.",
        });
      }
    } catch (error) {
      console.error("Erro ao buscar CEP:", error);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <span className="material-symbols-outlined animate-spin text-primary text-4xl">progress_activity</span>
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-foreground mb-1">Configurações de Perfil</h1>
          <p className="text-muted-foreground">Gerencie suas informações pessoais e de contato.</p>
        </div>
        <div className="flex gap-3">
          {(isPartner || isApiAuthorized) && (
            <div className="flex gap-1 bg-secondary rounded-lg p-1 border border-border">
              <button
                onClick={() => setActiveTab("profile")}
                className={`text-sm font-medium px-4 py-2 rounded-md transition-all ${activeTab === "profile" ? "bg-primary text-primary-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
              >
                Perfil
              </button>
              {isPartner && (
                <button
                  onClick={() => setActiveTab("partner")}
                  className={`text-sm font-medium px-4 py-2 rounded-md transition-all ${activeTab === "partner" ? "bg-primary text-primary-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                >
                  Parceiro
                </button>
              )}
              {isApiAuthorized && (
                <button
                  onClick={() => setActiveTab("api")}
                  className={`text-sm font-medium px-4 py-2 rounded-md transition-all ${activeTab === "api" ? "bg-primary text-primary-foreground shadow" : "text-muted-foreground hover:text-foreground"}`}
                >
                  API
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {activeTab === "partner" && isPartner ? (
        <PartnerDashboard />
      ) : activeTab === "api" && isApiAuthorized ? (
        <ApiManagement />
      ) : (
      <>
      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left Column - Profile Card */}
        <div className="lg:col-span-1">
          <ProfileCard verified={verified} fullName={formData.full_name} avatarUrl={avatarUrl} onAvatarChange={handleAvatarUpload} uploadingAvatar={uploadingAvatar} userRole={userRole} />
        </div>

        {/* Right Column - Form */}
        <div className="lg:col-span-2">
            <div className="glass-panel rounded-2xl p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-bold text-foreground flex items-center gap-2">
                <span className="material-symbols-outlined text-primary">person</span>
                Informações Pessoais
              </h3>
              <div className="flex items-center gap-2">
                {verified && (
                  <span className="text-xs bg-green-500/10 text-green-400 px-2 py-1 rounded border border-green-500/20 flex items-center gap-1">
                    <span className="material-symbols-outlined text-sm">verified</span>
                    Verificado
                  </span>
                )}
                <span className="text-xs text-muted-foreground bg-secondary px-2 py-1 rounded border border-border">Editável</span>
              </div>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                {/* Full Name */}
                <div className="md:col-span-2 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Nome Completo</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">badge</span>
                    <input type="text" value={formData.full_name} onChange={(e) => setFormData({ ...formData, full_name: e.target.value })} placeholder="Nome completo" className="input-field pl-10 h-10 text-sm" required />
                  </div>
                </div>

                {/* CPF */}
                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">CPF</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">fingerprint</span>
                    <input type="text" value={formData.cpf} onChange={(e) => setFormData({ ...formData, cpf: formatCpf(e.target.value) })} placeholder="CPF" className="input-field pl-10 h-10 text-sm" maxLength={14} required />
                  </div>
                </div>

                {/* Birth Date */}
                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Data de Nascimento</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">cake</span>
                    <input type="date" value={formData.birth_date} onChange={(e) => setFormData({ ...formData, birth_date: e.target.value })} className="input-field pl-10 h-10 text-sm" />
                  </div>
                </div>

                {/* Rua */}
                <div className="md:col-span-3 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Rua</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">location_on</span>
                    <input type="text" value={formData.rua} onChange={(e) => setFormData({ ...formData, rua: e.target.value })} placeholder="Rua" className="input-field pl-10 h-10 text-sm" required />
                  </div>
                </div>

                {/* Número + Bairro */}
                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Número</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">pin</span>
                    <input type="text" value={formData.numero} onChange={(e) => setFormData({ ...formData, numero: e.target.value })} placeholder="Nº" className="input-field pl-10 h-10 text-sm" required />
                  </div>
                </div>

                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Bairro</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">holiday_village</span>
                    <input type="text" value={formData.bairro} onChange={(e) => setFormData({ ...formData, bairro: e.target.value })} placeholder="Bairro" className="input-field pl-10 h-10 text-sm" required />
                  </div>
                </div>

                {/* Cidade + Estado */}
                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Cidade</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">location_city</span>
                    <input type="text" value={formData.cidade} onChange={(e) => setFormData({ ...formData, cidade: e.target.value })} placeholder="Cidade" className="input-field pl-10 h-10 text-sm" required />
                  </div>
                </div>

                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Estado</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">map</span>
                    <input type="text" value={formData.estado} onChange={(e) => setFormData({ ...formData, estado: e.target.value })} placeholder="UF" className="input-field pl-10 h-10 text-sm" maxLength={2} required />
                  </div>
                </div>

                {/* CEP */}
                <div className="md:col-span-1 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">CEP</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">markunread_mailbox</span>
                    <input 
                      type="text" 
                      value={formData.cep} 
                      onChange={(e) => {
                        const val = e.target.value;
                        setFormData({ ...formData, cep: val });
                        if (val.replace(/\D/g, "").length === 8) {
                          fetchAddressByCep(val);
                        }
                      }} 
                      placeholder="00000-000" 
                      className="input-field pl-10 h-10 text-sm" 
                    required />
                  </div>
                </div>

                {/* WhatsApp */}
                <div className="md:col-span-2 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">WhatsApp</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">chat</span>
                    <input type="tel" value={formData.whatsapp} onChange={(e) => setFormData({ ...formData, whatsapp: e.target.value })} placeholder={WHATSAPP_EXAMPLE} maxLength={32} autoComplete="tel" className="input-field pl-10 h-10 text-sm" />
                  </div>
                </div>

                {/* Email */}
                <div className="md:col-span-2 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Email Principal</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">email</span>
                    <input type="email" value={formData.email} disabled className="input-field pl-10 h-10 text-sm opacity-60 cursor-not-allowed" />
                  </div>
                </div>

                {/* Preferência de Localização do Proxy */}
                <div className="md:col-span-2 space-y-0.5">
                  <label className="text-[10px] uppercase font-bold text-muted-foreground ml-1">Localização Padrão para Proxies</label>
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-2.5 text-muted-foreground text-base">location_on</span>
                    <select
                      value={formData.preferred_proxy_city}
                      onChange={(e) => setFormData({ ...formData, preferred_proxy_city: e.target.value })}
                      className="input-field pl-10 h-10 text-sm appearance-none py-1"
                    >
                      {PROXY_CITIES.map(city => (
                        <option key={city.value} value={city.value}>{city.label}</option>
                      ))}
                    </select>
                    <span className="material-symbols-outlined absolute right-4 top-2.5 text-muted-foreground pointer-events-none text-base">expand_more</span>
                  </div>
                  <div className="flex items-center justify-between bg-secondary/30 p-1.5 rounded-lg border border-border/50 mt-1">
                    <div className="pr-3">
                      <label className="text-xs font-medium text-foreground">Opções de cidade no checkout</label>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, show_proxy_city_on_checkout: !formData.show_proxy_city_on_checkout })}
                      className={`relative inline-flex h-5 w-10 items-center rounded-full transition-colors focus:outline-none shrink-0 ${formData.show_proxy_city_on_checkout ? 'bg-primary' : 'bg-muted'}`}
                    >
                      <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${formData.show_proxy_city_on_checkout ? 'translate-x-5.5' : 'translate-x-1'}`} />
                    </button>
                  </div>
                </div>

                {/* Lauth Integration */}
                <div className="md:col-span-2 pt-4 border-t border-border/50">
                  <div className="flex items-center gap-2 mb-4">
                    <span className="material-symbols-outlined text-primary">browser_updated</span>
                    <h4 className="font-bold text-foreground">Integração Lauth</h4>
                  </div>
                  <div className="space-y-4 bg-secondary/30 p-4 rounded-xl border border-border/50">
                    <div className="flex items-center justify-between">
                      <div className="space-y-0.5">
                        <label className="text-sm font-medium text-foreground">Receber perfis via Lauth</label>
                        <p className="text-xs text-muted-foreground">Ative para receber seus perfis comprados diretamente na sua conta Lauth.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, lauth_enabled: !formData.lauth_enabled })}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${formData.lauth_enabled ? 'bg-primary' : 'bg-muted'}`}
                      >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${formData.lauth_enabled ? 'translate-x-6' : 'translate-x-1'}`} />
                      </button>
                    </div>
                    
                    {formData.lauth_enabled && (
                      <div className="space-y-2 animate-fade-in">
                        <label className="text-sm font-medium text-muted-foreground ml-1">Email da conta Lauth</label>
                        <div className="relative">
                          <span className="material-symbols-outlined absolute left-4 top-3.5 text-muted-foreground text-lg">alternate_email</span>
                          <input 
                            type="email" 
                            value={formData.lauth_email} 
                            onChange={(e) => setFormData({ ...formData, lauth_email: e.target.value })} 
                            placeholder="email@lauth.com.br" 
                            className="input-field pl-12" 
                          />
                        </div>
                        <p className="text-[10px] text-muted-foreground ml-1">Certifique-se de que este é o email exato que você usa no navegador Lauth.</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Notas Fiscais Integration */}
                <div className="md:col-span-2 pt-4 border-t border-border/50">
                  <div className="flex items-center gap-2 mb-4">
                    <span className="material-symbols-outlined text-primary">receipt</span>
                    <h4 className="font-bold text-foreground">Notas Fiscais</h4>
                  </div>
                  <div className="space-y-4 bg-secondary/30 p-4 rounded-xl border border-border/50">
                    <div className="flex items-center justify-between">
                      <div className="space-y-0.5">
                        <label className="text-sm font-medium text-foreground">Receber notas fiscais automaticamente</label>
                        <p className="text-xs text-muted-foreground">Ative para que o sistema emita e envie suas notas fiscais após cada pagamento.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, automatic_invoice: !formData.automatic_invoice })}
                        className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none ${formData.automatic_invoice ? 'bg-primary' : 'bg-muted'}`}
                      >
                        <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${formData.automatic_invoice ? 'translate-x-6' : 'translate-x-1'}`} />
                      </button>
                    </div>
                    <p className="text-[10px] text-muted-foreground ml-1">Certifique-se de que seus dados (CPF e Endereço) estão corretos para a emissão.</p>
                  </div>
                </div>

                {/* Document Upload */}
                <div className="md:col-span-2 space-y-2">
                  <label className="text-sm font-medium text-muted-foreground ml-1">Documento de Identidade (RG ou CNH)</label>
                  <div className="relative">
                    {documentUrl ? (
                      <div className="flex items-center gap-3 p-4 rounded-xl bg-green-500/5 border border-green-500/20">
                        <span className="material-symbols-outlined text-green-400">task</span>
                        <span className="text-sm text-foreground flex-1">Documento enviado</span>
                        <label className="text-xs text-primary hover:underline cursor-pointer">
                          Substituir
                          <input type="file" accept="image/*,.pdf" onChange={handleDocumentUpload} className="hidden" />
                        </label>
                      </div>
                    ) : (
                      <label className="flex items-center justify-center gap-3 p-6 rounded-xl border-2 border-dashed border-border hover:border-primary/50 cursor-pointer transition-colors bg-secondary/30">
                        {uploading ? (
                          <span className="material-symbols-outlined animate-spin text-primary">progress_activity</span>
                        ) : (
                          <>
                            <span className="material-symbols-outlined text-muted-foreground text-2xl">upload_file</span>
                            <div>
                              <p className="text-sm text-foreground font-medium">Clique para enviar seu documento</p>
                              <p className="text-xs text-muted-foreground">RG ou CNH (JPG, PNG ou PDF, máx 5MB)</p>
                            </div>
                          </>
                        )}
                        <input type="file" accept="image/*,.pdf" onChange={handleDocumentUpload} className="hidden" disabled={uploading} />
                      </label>
                    )}
                  </div>
                </div>
              </div>

              {/* Verification checklist — itens preenchidos somem da lista, os pendentes ficam com o texto-base */}
              {!verified && (() => {
                const checklist: { label: string; done: boolean }[] = [
                  { label: "Nome completo", done: formData.full_name.trim() !== "" },
                  { label: "CPF", done: formData.cpf.replace(/\D/g, "").length >= 11 },
                  { label: "Data de nascimento", done: formData.birth_date !== "" },
                  { label: "Rua", done: formData.rua.trim() !== "" },
                  { label: "Número", done: formData.numero.trim() !== "" },
                  { label: "Bairro", done: formData.bairro.trim() !== "" },
                  { label: "Cidade", done: formData.cidade.trim() !== "" },
                  { label: "Estado (UF)", done: formData.estado.trim() !== "" },
                  { label: "CEP", done: formData.cep.replace(/\D/g, "").length === 8 },
                  { label: "WhatsApp", done: formData.whatsapp.trim() !== "" },
                  { label: "Documento de identidade", done: documentUrl !== null },
                ];
                const pending = checklist.filter((item) => !item.done);
                if (pending.length === 0) return null;
                return (
                  <div className="flex items-start gap-3 p-4 rounded-xl bg-primary/5 border border-primary/10">
                    <span className="material-symbols-outlined text-primary mt-0.5">info</span>
                    <div className="flex-1 space-y-2">
                      <p className="text-sm text-muted-foreground">
                        Preencha os campos abaixo e envie um documento para receber o <strong className="text-foreground">selo de verificado</strong>:
                      </p>
                      <ul className="flex flex-wrap gap-1.5">
                        {pending.map((item) => (
                          <li
                            key={item.label}
                            className="text-xs text-muted-foreground/70 bg-secondary/50 border border-dashed border-border px-2.5 py-1 rounded-full flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[13px]">radio_button_unchecked</span>
                            {item.label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                );
              })()}

              {/* Actions */}
              <div className="pt-8 flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-border mt-8">
                <button type="button" className="text-destructive hover:text-red-400 text-sm font-medium transition-colors flex items-center gap-1">
                  <span className="material-symbols-outlined text-lg">delete</span>
                  Excluir Conta
                </button>
                <div className="flex gap-4 w-full sm:w-auto">
                  <button type="submit" disabled={saving} className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold py-2.5 px-6 rounded-lg transition-all duration-200 shadow-[0_0_15px_rgba(220,38,38,0.3)] hover:shadow-[0_0_20px_rgba(220,38,38,0.5)] w-full sm:w-auto flex items-center justify-center gap-2 disabled:opacity-50">
                    <span className="material-symbols-outlined text-lg">{saving ? "progress_activity" : "save"}</span>
                    {saving ? "Salvando..." : "Salvar Alterações"}
                  </button>
                </div>
              </div>
            </form>
          </div>

          {/* Security Card */}
          <div
            onClick={() => setShowPasswordModal(true)}
            className="glass-panel rounded-2xl p-6 mt-6 flex items-center justify-between opacity-70 hover:opacity-100 transition-opacity cursor-pointer"
          >
            <div className="flex items-center gap-4">
              <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-400">
                <span className="material-symbols-outlined">lock</span>
              </div>
              <div>
                <h4 className="text-foreground font-medium">Senha e Segurança</h4>
                <p className="text-sm text-muted-foreground">Alterar senha e autenticação de dois fatores</p>
              </div>
            </div>
            <span className="material-symbols-outlined text-muted-foreground">chevron_right</span>
          </div>
        </div>
      </div>
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => !pwSaving && setShowPasswordModal(false)}>
          <div className="glass-panel rounded-2xl p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-400">
                <span className="material-symbols-outlined">lock</span>
              </div>
              <div>
                <h3 className="text-foreground font-semibold text-lg">Alterar Senha</h3>
                <p className="text-xs text-muted-foreground">Você receberá a confirmação no WhatsApp</p>
              </div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Senha Atual</label>
                <input
                  type={pwShow ? "text" : "password"}
                  value={pwCurrent}
                  onChange={(e) => setPwCurrent(e.target.value)}
                  className="mt-1 w-full bg-background/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-primary"
                  placeholder="Sua senha atual"
                />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Nova Senha</label>
                <input
                  type={pwShow ? "text" : "password"}
                  value={pwNew}
                  onChange={(e) => setPwNew(e.target.value)}
                  className="mt-1 w-full bg-background/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-primary"
                  placeholder="Mínimo 6 caracteres"
                />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Confirmar Nova Senha</label>
                <input
                  type={pwShow ? "text" : "password"}
                  value={pwConfirm}
                  onChange={(e) => setPwConfirm(e.target.value)}
                  className="mt-1 w-full bg-background/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:border-primary"
                  placeholder="Repita a nova senha"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                <input type="checkbox" checked={pwShow} onChange={(e) => setPwShow(e.target.checked)} />
                Mostrar senhas
              </label>
            </div>
            <div className="flex gap-2 justify-end mt-6">
              <button
                type="button"
                disabled={pwSaving}
                onClick={() => setShowPasswordModal(false)}
                className="px-4 py-2 rounded-lg text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={pwSaving || !pwCurrent || !pwNew || !pwConfirm}
                onClick={async () => {
                  if (pwNew.length < 6) {
                    toast({ title: "Senha muito curta", description: "A nova senha deve ter pelo menos 6 caracteres.", variant: "destructive" });
                    return;
                  }
                  if (pwNew !== pwConfirm) {
                    toast({ title: "Senhas não coincidem", description: "A confirmação não corresponde à nova senha.", variant: "destructive" });
                    return;
                  }
                  setPwSaving(true);
                  try {
                    const { data: { user } } = await supabase.auth.getUser();
                    if (!user?.email) throw new Error("Sessão inválida");
                    // Reauth with current password
                    const { error: signErr } = await supabase.auth.signInWithPassword({
                      email: user.email,
                      password: pwCurrent,
                    });
                    if (signErr) throw new Error("Senha atual incorreta");
                    // Update to new password
                    const { error: updErr } = await supabase.auth.updateUser({ password: pwNew });
                    if (updErr) throw updErr;

                    // Send WhatsApp notification (best-effort, non-blocking)
                    if (formData.whatsapp) {
                      const now = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
                      const message =
                        `🔐 *Senha alterada com sucesso*\n\n` +
                        `Olá${formData.full_name ? `, ${formData.full_name.split(" ")[0]}` : ""}!\n\n` +
                        `A senha da sua conta FBFlix foi alterada em ${now}.\n\n` +
                        `Se não foi você, entre em contato com o suporte imediatamente.`;
                      supabase.functions.invoke("wapi-send", {
                        body: {
                          action: "send-text",
                          phone: storedWhatsappPhone(formData.whatsapp) || formData.whatsapp,
                          message,
                          user_id: user.id,
                          event_key: "password_changed",
                        },
                      }).catch((e) => console.warn("wapi notify failed", e));
                    }

                    toast({ title: "Senha alterada!", description: formData.whatsapp ? "Enviamos uma confirmação no seu WhatsApp." : "Sua senha foi atualizada." });
                    setShowPasswordModal(false);
                    setPwCurrent(""); setPwNew(""); setPwConfirm("");
                  } catch (e: any) {
                    toast({ title: "Erro ao alterar senha", description: e.message || "Tente novamente.", variant: "destructive" });
                  } finally {
                    setPwSaving(false);
                  }
                }}
                className="px-4 py-2 rounded-lg text-sm bg-primary hover:bg-primary/90 text-primary-foreground font-medium disabled:opacity-50 flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-base">{pwSaving ? "progress_activity" : "lock_reset"}</span>
                {pwSaving ? "Salvando..." : "Alterar Senha"}
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}

function ProfileCard({ verified, fullName, avatarUrl, onAvatarChange, uploadingAvatar, userRole }: { 
  verified: boolean; fullName: string; avatarUrl: string | null; 
  onAvatarChange: (e: React.ChangeEvent<HTMLInputElement>) => void; uploadingAvatar: boolean;
  userRole: string | null;
}) {
  const initials = fullName
    ? fullName.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase()
    : "?";

  return (
    <div className="glass-panel rounded-2xl p-8 flex flex-col items-center text-center relative overflow-hidden">
      <div className="absolute top-0 left-0 w-full h-32 bg-gradient-to-b from-primary/10 to-transparent"></div>

      <div className="relative mb-6 z-10">
        <div className="w-32 h-32 rounded-full p-1 bg-gradient-to-tr from-red-400 via-red-600 to-red-800 mx-auto">
          {avatarUrl ? (
            <img src={avatarUrl} alt="Avatar" className="w-full h-full rounded-full object-cover border-4 border-card" />
          ) : (
            <div className="w-full h-full rounded-full bg-card border-4 border-card flex items-center justify-center text-4xl font-bold text-primary">
              {initials}
            </div>
          )}
        </div>
        {verified && (
          <div className="absolute -top-1 -right-1 bg-green-500 text-white p-1 rounded-full shadow-lg" title="Perfil Verificado">
            <span className="material-symbols-outlined text-lg" style={{ fontVariationSettings: "'FILL' 1" }}>verified</span>
          </div>
        )}
        <label className="absolute bottom-1 right-1 bg-card text-primary p-2 rounded-full border border-border hover:bg-primary hover:text-primary-foreground transition-all shadow-lg cursor-pointer" title="Alterar Foto">
          {uploadingAvatar ? (
            <span className="material-symbols-outlined text-xl animate-spin">progress_activity</span>
          ) : (
            <span className="material-symbols-outlined text-xl">photo_camera</span>
          )}
          <input type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.bmp" onChange={onAvatarChange} className="hidden" disabled={uploadingAvatar} />
        </label>
      </div>

      <h2 className="text-xl font-bold text-foreground">{fullName || "Sem nome"}</h2>
      {userRole && (
        <span className={`inline-flex items-center gap-1 text-xs font-semibold px-3 py-1 rounded-full mt-1 ${
          userRole === "admin" 
            ? "bg-primary/10 text-primary border border-primary/20" 
            : "bg-blue-500/10 text-blue-400 border border-blue-500/20"
        }`}>
          <span className="material-symbols-outlined text-sm" style={{ fontVariationSettings: "'FILL' 1" }}>
            {userRole === "admin" ? "admin_panel_settings" : "shield"}
          </span>
          {userRole === "admin" ? "Administrador" : "Moderador"}
        </span>
      )}
      <p className="text-primary font-medium text-sm mb-6 mt-1">
        {verified ? "Membro Verificado ✅" : "Membro Premium"}
      </p>

      <div className="w-full space-y-4">
        <div className="flex justify-between items-center py-3 border-b border-border">
          <span className="text-muted-foreground text-sm">Status da Conta</span>
          <span className="text-green-400 text-sm font-medium flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-green-400"></span> Ativa
          </span>
        </div>
        <div className="flex justify-between items-center py-3 border-b border-border">
          <span className="text-muted-foreground text-sm">Verificação</span>
          {verified ? (
            <span className="text-green-400 text-sm font-medium flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">verified</span> Verificado
            </span>
          ) : (
            <span className="text-yellow-400 text-sm font-medium">Pendente</span>
          )}
        </div>
        <div className="flex justify-between items-center py-3 border-b border-border">
          <span className="text-muted-foreground text-sm">Membro desde</span>
          <span className="text-foreground text-sm">Junho 2023</span>
        </div>
      </div>

      <div className="mt-8 w-full">
        <label className="w-full bg-secondary hover:bg-secondary/80 text-foreground border border-dashed border-border hover:border-primary/50 hover:text-primary font-medium py-2.5 px-6 rounded-lg transition-all duration-200 text-sm cursor-pointer flex items-center justify-center gap-2">
          {uploadingAvatar ? (
            <><span className="material-symbols-outlined text-lg animate-spin">progress_activity</span> Enviando...</>
          ) : (
            "Upload Nova Foto"
          )}
          <input type="file" accept=".png,.jpg,.jpeg,.webp,.gif,.bmp" onChange={onAvatarChange} className="hidden" disabled={uploadingAvatar} />
        </label>
      </div>
    </div>
  );
}
