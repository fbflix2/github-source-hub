import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
type State={enabled:boolean;eligible:number;pending:number;processing:number;accepted:number;failed:number;unknown:number;skipped:number;migrated_after:number;inserted:number;recent:{id:string;status:string;attempted_at:string;phone_hint:string;error_code:string|null}[]};
export default function MigrationDispatchPanel(){
 const [state,setState]=useState<State|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");
 const [pollError,setPollError]=useState("");
 const revision=useRef(0);
 const running=useRef(false);
 async function load(action="status"){
   const version=++revision.current;
   const {data,error}=await supabase.rpc("admin_migration_dispatch" as any,{p_action:action});
   if(error)throw error;
   const snapshot=data as unknown as State;
   if(version===revision.current){setState(snapshot);setPollError("");}
   return snapshot;
 }
 useEffect(()=>{
   const refresh=()=>{
     if(document.hidden||running.current)return;
     void load().catch(e=>setPollError(e.message||"Falha ao consultar a fila"));
   };
   refresh();
   const timer=setInterval(refresh,30000);
   document.addEventListener("visibilitychange",refresh);
   return()=>{revision.current++;clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
 },[]);
 async function dispatch(action:"verify"|"start"){
   const {data,error}=await supabase.functions.invoke("migration-official-dispatch",{body:{action}});
   if(error){
     const payload=await error.context?.json?.().catch(()=>null);
     throw new Error(payload?.error||error.message);
   }
   return data;
 }
 async function run(action:"start"|"pause"){
   if(running.current)return;
   running.current=true;revision.current++;setBusy(true);setError("");
   try{
     if(action==="pause"){
       await load("pause");
       toast.success("Envios pausados");
       return;
     }
     const queue=await load("prepare");
     if(queue.enabled)return;
     if(!queue.pending||!queue.eligible)throw new Error("Nenhum cliente elegível na fila. Confira os acessos e o histórico de contatos.");
     const check=await dispatch("verify");
     if(check?.provider!=="wapi"||!check.verified)throw new Error("Conexão da W-API não confirmada.");
     if(!check.scheduler_configured)throw new Error("Agendador de envios não configurado.");
     const result=await dispatch("start");
     if(!result?.enabled)throw new Error("Início dos envios não confirmado.");
     setState({...queue,enabled:true});
     toast.success("Envios habilitados");
   }catch(e:any){setError(e.message||"Falha na operação");}
   finally{running.current=false;setBusy(false);}
 }
 const cards:[string,number|undefined][]=[["Elegíveis",state?.eligible],["Na fila",state?.pending],["Processando",state?.processing],["Aceitos pela W-API",state?.accepted],["Falhas",state?.failed],["Sem confirmação",state?.unknown],["Ignorados",state?.skipped],["Migraram depois",state?.migrated_after]];
 return <Card><CardContent className="p-4 space-y-4">
 <div className="flex items-center justify-between gap-2 flex-wrap"><h3 className="font-semibold">Fila de notificações de migração</h3><Badge variant="outline">{state?state.enabled?"Envios habilitados":"Envios pausados":"Consultando"}</Badge></div>
 <p className="text-sm text-muted-foreground">WhatsApp da FBFLIX · intervalo mínimo de 6 minutos · até 10 tentativas por hora. A campanha de 14/12 inclui clientes da base com primeiro acesso pendente. Descadastros são respeitados. Aceito pela API não significa entregue.</p>
 {pollError&&<p role="alert">{pollError}</p>}
 {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 <div className="grid grid-cols-2 md:grid-cols-4 gap-3">{cards.map(([label,value])=><div key={label} className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold">{value?.toLocaleString("pt-BR")??"—"}</p></div>)}</div>
 <div className="flex flex-wrap gap-2">
   <Button size="sm" disabled={busy||!state||state.enabled} onClick={()=>void run("start")}>{busy&&!state?.enabled?"Iniciando…":"Iniciar envios"}</Button>
   <Button variant="outline" size="sm" disabled={busy||!state?.enabled} onClick={()=>void run("pause")}>Pausar envios</Button>
 </div>
 <h4 className="font-medium text-sm">Últimas tentativas</h4>
 {!state?.recent.length?<p className="text-sm text-muted-foreground">Nenhuma tentativa registrada.</p>:<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="text-left text-muted-foreground"><th className="p-2">Telefone (final)</th><th className="p-2">Data</th><th className="p-2">Estado</th><th className="p-2">Detalhe</th></tr></thead><tbody>{state.recent.map(r=><tr key={r.id} className="border-t"><td className="p-2">••••{r.phone_hint}</td><td className="p-2">{new Date(r.attempted_at).toLocaleString("pt-BR")}</td><td className="p-2">{({processing:"Processando",accepted:"Aceito",failed:"Falhou",unknown:"Sem confirmação",skipped:"Ignorado"} as Record<string,string>)[r.status]||r.status}</td><td className="p-2">{r.error_code||"—"}</td></tr>)}</tbody></table></div>}
 </CardContent></Card>;
}
