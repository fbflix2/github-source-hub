import { useEffect, useState } from "react";
import MigrationDispatchPanel from "./MigrationDispatchPanel";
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

type ReviewRow={email:string;full_name:string|null;phone_hint:string|null;consent_at:string|null;contacted:boolean};
type ReviewFilter="eligible"|"contacted"|"revoked";
type MonitorControl={paused:boolean;updated_at:string;dispatch_enabled:boolean};
type Snapshot={checked_at:string;pending:number;eligible:number;contacted:number;authorized:number};
type ChannelCheck={configured:boolean;verified:boolean;reason:string;template_name?:string;phone_verified?:boolean;template_approved?:boolean};
export default function MigrationAutomationPanel() {
  const [stats,setStats]=useState<Readiness|null>(null);
  const [review,setReview]=useState<{total:number;rows:ReviewRow[]}|null>(null);
  const [filter,setFilter]=useState<ReviewFilter>("eligible");
  const [offset,setOffset]=useState(0);
  const [reviewLoading,setReviewLoading]=useState(false);
  const [reviewError,setReviewError]=useState("");
  const [control,setControl]=useState<MonitorControl|null>(null);
  const [controlBusy,setControlBusy]=useState(false);
  const [history,setHistory]=useState<Snapshot[]>([]);
  const [channel,setChannel]=useState<ChannelCheck|null>(null);
  const [checking,setChecking]=useState(false);
  const [channelError,setChannelError]=useState("");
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
      const [readiness,monitor]=await Promise.all([supabase.rpc("admin_migration_wa_readiness" as any),supabase.rpc("admin_migration_wa_monitor_history" as any)]);
      if(readiness.error)throw readiness.error;
      setStats(readiness.data as unknown as Readiness);
      if(monitor.error)throw monitor.error;
      setHistory((monitor.data||[]) as unknown as Snapshot[]);
    }catch(e:any){setStats(null);setError(e.message||"Não foi possível consultar");}
    finally{setLoading(false);}
  }
  async function loadControl(){
    const {data,error}=await supabase.rpc("admin_migration_wa_monitor_control" as any,{p_paused:null});
    if(error){setControl(null);toast.error(error.message);return;}
    setControl(data as unknown as MonitorControl);
  }
  async function toggleMonitor(){
    if(!control||controlBusy)return;
    setControlBusy(true);
    try{
      const {data,error}=await supabase.rpc("admin_migration_wa_monitor_control" as any,{p_paused:!control.paused});
      if(error)throw error;
      setControl(data as unknown as MonitorControl);
      toast.success(control.paused?"Monitoramento retomado":"Monitoramento pausado");
    }catch(e:any){toast.error(e.message||"Falha ao alterar monitoramento");}
    finally{setControlBusy(false);}
  }
  async function loadReview(f:ReviewFilter,o:number){
    setReviewLoading(true);setReviewError("");
    try{
      const {data,error}=await supabase.rpc("admin_migration_wa_contact_review" as any,{p_filter:f,p_offset:o});
      if(error)throw error;
      setReview(data as unknown as {total:number;rows:ReviewRow[]});
    }catch(e:any){setReview(null);setReviewError(e.message||"Falha na consulta");}
    finally{setReviewLoading(false);}
  }
  useEffect(()=>{void refresh();void loadControl();},[]);
  useEffect(()=>{void loadReview(filter,offset);},[filter,offset]);
  async function validateChannel(){
    setChecking(true);setChannelError("");setChannel(null);
    try{
      const {data,error}=await supabase.functions.invoke("migration-meta-check",{body:{}});
      if(error){let reason="Não foi possível consultar a Meta.";try{const payload=await (error as any).context?.json();reason=payload?.reason||payload?.error||reason;}catch{}throw new Error(reason);}
      setChannel(data as ChannelCheck);
    }catch(e:any){setChannelError(e.message||"Falha na verificação");}
    finally{setChecking(false);}
  }
  async function record(){
    if(saving||!confirmed||!email.trim()||evidence.trim().length<8)return;
    setSaving(true);
    try{
      const {error}=await supabase.rpc("admin_migration_wa_record_consent" as any,{p_email:email.trim(),p_authorized:authorized,p_evidence:evidence.trim()});
      if(error)throw error;
      toast.success(authorized?"Autorização registrada":"Descadastro registrado");
      setEmail("");setEvidence("");setConfirmed(false);setAuthorized(false);await refresh();await loadReview(filter,offset);
    }catch(e:any){toast.error(e.message||"Não foi possível registrar");}
    finally{setSaving(false);}
  }
  const cards=[["Pendentes",stats?.pending],["Com telefone válido (formato)",stats?.valid_phone],["Autorização registrada",stats?.authorized],["Sem autorização confirmada",stats?.missing_consent],["Descadastrados",stats?.revoked],["Já contatados",stats?.contacted],["Elegíveis em prévia",stats?.eligible],["Histórico anterior",stats?.sent]] as const;
  return <div className="space-y-4">
    <MigrationDispatchPanel />
    <Card><CardContent className="p-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary"/><h2 className="font-semibold">Migração Automática</h2><Badge variant="outline">Monitoramento</Badge></div>
        <Button size="sm" variant="outline" disabled={loading} onClick={()=>{void refresh();void loadControl();void loadReview(filter,offset);}}><RefreshCw className={`size-4 mr-1 ${loading?"animate-spin":""}`}/>Atualizar</Button>
      </div>
      <p className="text-sm text-muted-foreground">O monitoramento de elegibilidade é agendado a cada hora no período abaixo. O estado dos disparos é exibido na fila de notificações acima. A verificação não dispara mensagens.</p>
      <div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{control?control.paused?"Monitoramento pausado":"Monitoramento habilitado":"Consultando monitoramento"}</Badge><Button size="sm" variant="outline" disabled={!control||controlBusy} onClick={toggleMonitor}>{controlBusy?"Alterando...":control?.paused?"Retomar monitoramento":"Pausar monitoramento"}</Button></div>
      {error&&<p role="alert" className="text-destructive text-sm">{error}</p>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {cards.map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold">{loading?"…":value?.toLocaleString("pt-BR")??"—"}</p></div>)}
      </div>
      <div className="rounded-lg border p-3 text-sm space-y-1"><p className="font-medium">Janela de acompanhamento (somente consulta)</p><p>Segunda 08h até domingo 12h · horário de Brasília. A fila de notificações possui controle próprio.</p><p className="text-muted-foreground">Clientes com acesso registrado, já contatados, sem autorização ou com telefone compartilhado entre pendentes ficam fora da prévia de elegibilidade.</p></div>
    </CardContent></Card>
    <Card><CardContent className="p-4 space-y-3">
      <h3 className="font-semibold">Canal oficial do WhatsApp</h3>
      <p className="text-sm text-muted-foreground">Verifica o número da conta comercial e o modelo de mensagem aprovado pela Meta. Credenciais são configuradas somente no backend.</p>
      <Button size="sm" variant="outline" disabled={checking} onClick={validateChannel}>{checking?"Verificando...":"Verificar canal oficial"}</Button>
      {channelError&&<p role="alert" className="text-sm text-destructive">{channelError}</p>}
      {channel&&<p className="text-sm"><Badge variant="outline">{channel.verified?"Verificado":"Não verificado"}</Badge> {channel.reason}</p>}
      <p className="text-xs text-muted-foreground">Consulte a fila de notificações acima para verificar o estado do envio.</p>
    </CardContent></Card>
    <Card><CardContent className="p-4 space-y-3">
      <h3 className="font-semibold">Conferência individual dos clientes pendentes</h3>
      <p className="text-sm text-muted-foreground">A lista é consultada diretamente no banco e não executa envios. Contatados indica marcação de contato existente, não confirmação de entrega.</p>
      <div className="flex flex-wrap gap-2">{([["eligible","Elegíveis"],["contacted","Já contatados"],["revoked","Descadastrados"]] as const).map(([value,label])=><Button key={value} size="sm" variant={filter===value?"default":"outline"} disabled={reviewLoading} onClick={()=>{setOffset(0);setFilter(value);}}>{label}</Button>)}</div>
      {reviewError&&<p role="alert" className="text-sm text-destructive">{reviewError}</p>}
      {reviewLoading?<p className="text-sm text-muted-foreground">Consultando...</p>:review&&<><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-muted-foreground"><th className="p-2">Cliente</th><th className="p-2">Telefone (final)</th><th className="p-2">Último registro de autorização</th></tr></thead><tbody>{review.rows.map((row,i)=><tr key={row.email+"-"+i} className="border-t"><td className="p-2"><p>{row.full_name||"—"}</p><p className="text-xs text-muted-foreground">{row.email}</p></td><td className="p-2">{row.phone_hint||"—"}</td><td className="p-2">{row.consent_at?new Date(row.consent_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"}):"—"}</td></tr>)}</tbody></table></div><div className="flex flex-wrap items-center gap-2"><p className="text-sm text-muted-foreground">{review.total} registros</p><Button size="sm" variant="outline" disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-25))}>Anterior</Button><Button size="sm" variant="outline" disabled={offset+25>=review.total} onClick={()=>setOffset(offset+25)}>Próxima</Button></div></>}
    </CardContent></Card>
    <Card><CardContent className="p-4 space-y-3">
      <h3 className="font-semibold">Histórico de acompanhamento</h3>
      <p className="text-sm text-muted-foreground">Últimas 24 verificações horárias da base. Não é um registro de mensagens enviadas.</p>
      {history.length===0?<p className="text-sm text-muted-foreground">Nenhuma verificação registrada.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-muted-foreground"><th className="p-2">Horário</th><th className="p-2">Pendentes</th><th className="p-2">Autorizados</th><th className="p-2">Elegíveis</th><th className="p-2">Contatados</th></tr></thead><tbody>{history.map(row=><tr key={row.checked_at} className="border-t"><td className="p-2 whitespace-nowrap">{new Date(row.checked_at).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})}</td><td className="p-2">{row.pending}</td><td className="p-2">{row.authorized}</td><td className="p-2">{row.eligible}</td><td className="p-2">{row.contacted}</td></tr>)}</tbody></table></div>}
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
