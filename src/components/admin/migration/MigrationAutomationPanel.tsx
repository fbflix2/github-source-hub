import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ShieldCheck, RefreshCw } from "lucide-react";
import { toast } from "sonner";

type Readiness = { pending:number; contacted:number; valid_phone:number; authorized:number; revoked:number; eligible:number; missing_consent:number; enabled:boolean; official_channel_verified:boolean; hourly_limit:number; sent:number };

export default function MigrationAutomationPanel() {
  const [stats,setStats]=useState<Readiness|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [email,setEmail]=useState("");
  const [evidence,setEvidence]=useState("");
  const [authorized,setAuthorized]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [saving,setSaving]=useState(false);
  async function refresh(){
    setLoading(true);setError("");
    try{
      const {data,error}=await supabase.rpc("admin_migration_wa_readiness" as any);
      if(error)throw error;
      setStats(data as unknown as Readiness);
    }catch(e:any){setStats(null);setError(e.message||"Não foi possível consultar");}
    finally{setLoading(false);}
  }
  useEffect(()=>{void refresh();},[]);
  async function record(){
    if(saving||!confirmed||!email.trim()||evidence.trim().length<8)return;
    setSaving(true);
    try{
      const {error}=await supabase.rpc("admin_migration_wa_record_consent" as any,{p_email:email.trim(),p_authorized:authorized,p_evidence:evidence.trim()});
      if(error)throw error;
      toast.success(authorized?"Autorização registrada":"Descadastro registrado");
      setEmail("");setEvidence("");setConfirmed(false);setAuthorized(false);await refresh();
    }catch(e:any){toast.error(e.message||"Não foi possível registrar");}
    finally{setSaving(false);}
  }
  const cards=[["Pendentes",stats?.pending],["Com telefone válido (formato)",stats?.valid_phone],["Autorização registrada",stats?.authorized],["Sem autorização confirmada",stats?.missing_consent],["Descadastrados",stats?.revoked],["Já contatados",stats?.contacted],["Elegíveis em prévia",stats?.eligible],["Enviados pela rotina",stats?.sent]] as const;
  return <div className="space-y-4">
    <Card><CardContent className="p-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary"/><h2 className="font-semibold">Migração Automática</h2><Badge variant="outline">Pausada — preparação</Badge></div>
        <Button size="sm" variant="outline" disabled={loading} onClick={refresh}><RefreshCw className={`size-4 mr-1 ${loading?"animate-spin":""}`}/>Atualizar</Button>
      </div>
      <p className="text-sm text-muted-foreground">Prévia da elegibilidade. Nenhum envio automático ou agendamento está ativo. A ativação exige integração oficial validada, modelo aprovado e tratamento de descadastros.</p>
      {error&&<p role="alert" className="text-destructive text-sm">{error}</p>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {cards.map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold">{loading?"…":value?.toLocaleString("pt-BR")??"—"}</p></div>)}
      </div>
      <div className="rounded-lg border p-3 text-sm space-y-1"><p className="font-medium">Planejamento da rotina (não ativo)</p><p>Segunda 08h até domingo 12h · horário de Brasília · até 10 contatos por hora, sujeito aos limites oficiais.</p><p className="text-muted-foreground">Clientes com acesso registrado, já contatados, sem autorização ou com telefone compartilhado entre pendentes ficam fora da prévia de elegibilidade.</p></div>
    </CardContent></Card>
    <Card><CardContent className="p-4 space-y-3">
      <h3 className="font-semibold">Registrar autorização ou descadastro</h3>
      <p className="text-sm text-muted-foreground">Registre somente uma autorização expressa já obtida ou uma solicitação de descadastro. A referência deve identificar a evidência existente, sem copiar senhas ou documentos pessoais. Não equivale a solicitar consentimento.</p>
      <div className="grid gap-2"><Label htmlFor="migration-consent-email">E-mail do cliente</Label><Input id="migration-consent-email" type="email" value={email} onChange={e=>{setEmail(e.target.value);setConfirmed(false);}} placeholder="E-mail cadastrado"/></div>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant={!authorized?"default":"outline"} onClick={()=>{setAuthorized(false);setConfirmed(false);}}>Descadastro</Button><Button size="sm" variant={authorized?"default":"outline"} onClick={()=>{setAuthorized(true);setConfirmed(false);}}>Autorização expressa</Button></div>
      <div className="grid gap-2"><Label htmlFor="migration-consent-evidence">Referência da evidência</Label><Input id="migration-consent-evidence" value={evidence} maxLength={500} onChange={e=>{setEvidence(e.target.value);setConfirmed(false);}} placeholder="Ex.: protocolo da solicitação ou registro de autorização"/></div>
      <div className="flex items-start gap-2"><Checkbox id="migration-consent-confirmed" checked={confirmed} onCheckedChange={v=>setConfirmed(v===true)}/><Label htmlFor="migration-consent-confirmed" className="leading-relaxed">{authorized?"Confirmo que o cliente autorizou expressamente mensagens da FBFLIX pelo WhatsApp para reativação/migração e que a evidência existe.":"Confirmo que o cliente solicitou não receber novas mensagens."}</Label></div>
      <Button disabled={saving||!confirmed||!email.includes("@")||evidence.trim().length<8} onClick={record}>{saving?"Salvando...":"Registrar"}</Button>
    </CardContent></Card>
  </div>;
}
