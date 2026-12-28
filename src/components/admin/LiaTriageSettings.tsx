import { useQuery,useMutation,useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card,CardHeader,CardTitle,CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
type Config={enabled:boolean;activated_at:string|null;sent:number;routed:number};
async function config(enabled?:boolean):Promise<Config> {
 const {data,error}=await supabase.rpc("lia_admin_settings" as any,enabled===undefined?{}:{p_enabled:enabled});
 if(error) throw error;
 return data as unknown as Config;
}
export function LiaTriageSettings(){
 const qc=useQueryClient();
 const query=useQuery({queryKey:["lia-config"],queryFn:()=>config(),retry:false});
 const change=useMutation({mutationFn:(enabled:boolean)=>config(enabled),onSuccess:data=>{qc.setQueryData(["lia-config"],data);toast.success(data.enabled?"Lia ativada":"Lia pausada");},onError:()=>toast.error("Não foi possível alterar a Lia.")});
 if(query.isError) return null; // settings are restricted to administrators
 return <Card><CardHeader><CardTitle className="text-sm flex items-center gap-2">Lia | Atendimento FBFLIX {query.data&&<Badge variant={query.data.enabled?"default":"secondary"}>{query.data.enabled?"Ativa":"Pausada"}</Badge>}</CardTitle></CardHeader><CardContent className="space-y-3">
 <p className="text-sm text-muted-foreground">Atendimento digital contextual: novas mensagens individuais sem atendente ou departamento; identifica o assunto, encaminha e alerta a equipe. Respeita horários e não envia mensagens em massa.</p>
 {query.data&&<><p className="text-xs text-muted-foreground">Encaminhamentos: {query.data.routed} · Respostas aceitas: {query.data.sent}</p><Button variant={query.data.enabled?"destructive":"default"} size="sm" disabled={change.isPending} onClick={()=>change.mutate(!query.data!.enabled)}>{query.data.enabled?"Pausar Lia":"Ativar Lia"}</Button></>}
 </CardContent></Card>;
}
