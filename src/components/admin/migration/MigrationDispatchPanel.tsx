import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
type State={enabled:boolean;eligible:number;pending:number;processing:number;accepted:number;failed:number;unknown:number;skipped:number;migrated_after:number;inserted:number;recent:{id:string;status:string;attempted_at:string;phone_hint:string;error_code:string|null}[]};
type Check={verified:boolean;template:string;scheduler_configured:boolean;expected_body:string;channel_configured?:boolean;support_configured?:boolean;support_reachable?:boolean;support_connected?:boolean;support_phone_hint?:string|null;same_number?:boolean;sender_hint?:string|null};
export default function MigrationDispatchPanel(){
 const [state,setState]=useState<State|null>(null);
 const [check,setCheck]=useState<Check|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 async function load(action="status"){
   const {data,error}=await supabase.rpc("admin_migration_dispatch" as any,{p_action:action});
   if(error)throw error;
   setState(data as unknown as State);return data as unknown as State;
 }
 useEffect(()=>{let active=true;const refresh=async()=>{try{const {data,error}=await supabase.rpc("admin_migration_dispatch" as any,{p_action:"status"});if(!active)return;if(error)throw error;setState(data as unknown as State);setError("");}catch(e:any){if(active)setError(e.message||"Falha na consulta");}};void refresh();const timer=setInterval(refresh,30000);return()=>{active=false;clearInterval(timer);};},[]);
 async function run(action:string){
   if(busy)return;setBusy(true);setError("");
   try{
     if(action==="verify"||action==="start"){
       const {data,error}=await supabase.functions.invoke("migration-official-dispatch",{body:{action}});
       if(error){let reason=error.message;try{const payload=await (error as any).context?.json();reason=payload?.error||reason;}catch{}throw new Error(reason);}
       if(action==="verify")setCheck(data as Check);
       else {await load();toast.success("Envios habilitados");}
     }else{const data=await load(action);if(action==="prepare")toast.success(data.inserted+" novos registros preparados");if(action==="pause")toast.success("Envios pausados");}
   }catch(e:any){setError(e.message||"Falha na operação");}finally{setBusy(false);}
 }
 const cards:[string,number|undefined][]=[["Elegíveis",state?.eligible],["Na fila",state?.pending],["Processando",state?.processing],["Aceitos pela Meta",state?.accepted],["Falhas",state?.failed],["Sem confirmação",state?.unknown],["Ignorados",state?.skipped],["Migraram depois",state?.migrated_after]];
 return <Card><CardContent className="p-4 space-y-4">
 <div className="flex items-center justify-between gap-2 flex-wrap"><h3 className="font-semibold">Fila de notificações de migração</h3><Badge variant="outline">{state?state.enabled?"Envios habilitados":"Envios pausados":"Consultando"}</Badge></div>
 <p className="text-sm text-muted-foreground">Mesmo número comercial via canal oficial · modelo aprovado · até 10 tentativas por hora. Somente clientes elegíveis com serviço vigente ou saldo, autorização registrada e acesso pendente. Aceito pela API não significa entregue.</p>
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{cards.map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold">{value?.toLocaleString("pt-BR")??"—"}</p></div>)}</div>
 <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={busy} onClick={()=>void run("verify")}>Verificar WhatsApp atual e modelo</Button><Button variant="outline" size="sm" disabled={busy||!state||state.enabled} onClick={()=>void run("prepare")}>Preparar fila</Button><Button size="sm" disabled={busy||!state||state.enabled||!state.pending||!check?.verified||!check?.scheduler_configured} onClick={()=>void run("start")}>Iniciar / retomar envios</Button><Button variant="outline" size="sm" disabled={busy||!state?.enabled} onClick={()=>void run("pause")}>Pausar envios</Button><Button variant="outline" size="sm" disabled={busy} onClick={()=>void run("status")}>Atualizar</Button></div>
 {check&&<div className="rounded-lg border p-3 space-y-2 text-sm"><p>Modelo: {check.template||"Não configurado"} · {check.verified?"Verificado":"Não verificado"} · Agendador: {check.scheduler_configured?"Credencial configurada":"Credencial ausente"}</p><p>Atendimento atual (W-API): {check.support_configured?check.support_connected?"Conectado":check.support_reachable?"Conexão não confirmada":"Sem resposta":"Não configurado"} {check.support_phone_hint||""}</p><p>Canal oficial: {check.channel_configured?"Configurado":"Configuração pendente"} {check.sender_hint||""} · {check.same_number?"Mesmo número confirmado":"Mesmo número não confirmado"}</p>{!check.same_number&&<p className="text-muted-foreground">Vincule o número comercial atual ao canal oficial da Meta. O atendimento existente não é alterado. Se a instância não informar o próprio número, configure MIGRATION_SUPPORT_PHONE no backend com o número comercial confirmado.</p>}<p className="whitespace-pre-wrap">{check.expected_body}</p></div>}
 <h4 className="font-medium text-sm">Últimas tentativas</h4>
 {!state?.recent.length?<p className="text-sm text-muted-foreground">Nenhuma tentativa registrada.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-muted-foreground"><th className="p-2">Telefone (final)</th><th className="p-2">Data</th><th className="p-2">Estado</th><th className="p-2">Detalhe</th></tr></thead><tbody>{state.recent.map(r=><tr key={r.id} className="border-t"><td className="p-2">••••{r.phone_hint}</td><td className="p-2">{new Date(r.attempted_at).toLocaleString("pt-BR")}</td><td className="p-2">{({processing:"Processando",accepted:"Aceito",failed:"Falhou",unknown:"Sem confirmação",skipped:"Ignorado"} as Record<string,string>)[r.status]||r.status}</td><td className="p-2">{r.error_code||"—"}</td></tr>)}</tbody></table></div>}
 </CardContent></Card>;
}
