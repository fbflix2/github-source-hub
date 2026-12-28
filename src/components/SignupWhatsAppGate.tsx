import { storedWhatsappPhone, WHATSAPP_EXAMPLE } from "@/lib/whatsapp-phone";
import { useEffect, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { ShieldCheck, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Nothing earlier than this release can be gated by the server activation.
// All clients before this boundary keep their current login flow without a provider dependency.
const EARLIEST_ROLLOUT = Date.parse("2026-12-28T00:00:00Z");
const DRAFT_KEY="fbflix_reseller_signup_draft";
function suggestedPhone(user:User) {
 try { const raw=sessionStorage.getItem(DRAFT_KEY); const d=raw?JSON.parse(raw):null;
  if(d&&d.email?.toLowerCase()===user.email?.toLowerCase()&&Date.now()-Number(d.saved_at)<30*60*1000) return String(d.whatsapp||"");
 } catch { /* Browser storage may be unavailable. */ }
 return "";
}
export async function signupWhatsappRequest(body: Record<string,unknown>) {
 const {data,error}=await supabase.functions.invoke("signup-whatsapp-verification",{body});
 if(error){
   let detail:string|undefined;
   try { const ctx=(error as any)?.context; const result=await ctx?.json(); if(typeof result?.message==="string")detail=result.message; }catch{/* use generic message */}
   throw new Error(detail||"Não foi possível concluir a confirmação. Tente novamente.");
 }
 if(data?.success!==true) throw new Error(typeof data?.message==="string"?data.message:"Não foi possível concluir a confirmação.");
 return data;
}
export default function SignupWhatsAppGate({user,onLogout,children,impersonated=false}:{user:User|null;onLogout:()=>Promise<void>;children:ReactNode;impersonated?:boolean}){
 if(!user || Date.parse(user.created_at)<EARLIEST_ROLLOUT) return <>{children}</>;
 return <Verification user={user} onLogout={onLogout} impersonated={impersonated} key={user.id}>{children}</Verification>;
}
function Verification({user,onLogout,children,impersonated}:{user:User;onLogout:()=>Promise<void>;children:ReactNode;impersonated:boolean}){
 const [state,setState]=useState<"loading"|"allowed"|"required"|"error">("loading");
 const [phone,setPhone]=useState(()=>suggestedPhone(user));
 const [challenge,setChallenge]=useState<string|null>(null);
 const [sentPhone,setSentPhone]=useState("");
 const [code,setCode]=useState("");
 const [message,setMessage]=useState("");
 const [busy,setBusy]=useState(false);
 const [resendAt,setResendAt]=useState(0);
 const [now,setNow]=useState(Date.now());
 const [retry,setRetry]=useState(0);
 useEffect(()=>{const id=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(id);},[]);
 useEffect(()=>{
   let mounted=true;
   setState("loading");
   signupWhatsappRequest({action:"status"}).then(res=>{
      if(mounted) setState(res.allowed===true?"allowed":"required");
   }).catch(()=>{if(mounted)setState("error");});
   return()=>{mounted=false;};
 },[user.id,retry]);
 // A session created before activation may have been temporarily allowed. Recheck new accounts
 // on focus to reflect a rollout switch while the server independently guards every operation.
 useEffect(()=>{
   const check=()=>{if(document.visibilityState==="visible"&&state==="allowed"){
      void signupWhatsappRequest({action:"status"}).then(res=>{if(res.allowed!==true)setState("required");}).catch(()=>{});
   }};
   document.addEventListener("visibilitychange",check);
   const id=window.setInterval(check,60000);
   return()=>{document.removeEventListener("visibilitychange",check);window.clearInterval(id);};
 },[state,user.id]);
 const seconds=Math.max(0,Math.ceil((resendAt-now)/1000));
 const send=async()=>{
   if(impersonated||busy||seconds||!phone.trim())return;
   const canonical=storedWhatsappPhone(phone);
   if(!canonical){setMessage("Informe um WhatsApp válido. Fora do Brasil, inclua + e o código do país.");return;}
   setBusy(true);setMessage("");
   try{
     const result=await signupWhatsappRequest({action:"send",phone:canonical});
     if(result.allowed===true){setState("allowed");return;}
     if(typeof result.challenge!=="string"||typeof result.phone!=="string")throw new Error("Envio não confirmado.");
     setChallenge(result.challenge);setSentPhone(result.phone);setCode("");setResendAt(Date.now()+60000);
     setMessage("Código enviado. Confira seu WhatsApp.");
   }catch(e){setMessage(e instanceof Error?e.message:"Envio não confirmado.");
     setResendAt(Date.now()+60000);
   }finally{setBusy(false);}
 };
 const verify=async()=>{
    if(impersonated||busy||!challenge||!/^\d{6}$/.test(code))return;setBusy(true);setMessage("");
    try{
      const result=await signupWhatsappRequest({action:"verify",phone:sentPhone,challenge,code});
      if(result.allowed!==true)throw new Error("Código não confirmado.");
      // Preserve normal signup attribution: this write is now authorized.
      try{
        const ref=localStorage.getItem("partner_ref_id");
        if(ref) await supabase.from("profiles").update({referrer_id:ref}).eq("user_id",user.id);
        const visitor=localStorage.getItem("fbflix_visitor_id");
        if(visitor)await supabase.rpc("partner_journey_claim_visitor" as any,{_visitor_id:visitor,_user_id:user.id});
      }catch{/* Attribution failure must not undo verification. */}
      setState("allowed");
    }catch(e){setMessage(e instanceof Error?e.message:"Código inválido ou expirado.");}
    finally{setBusy(false);}
 };
 if(state==="allowed")return <>{children}</>;
 return <main className="min-h-screen bg-background text-foreground grid place-items-center p-4">
    <section className="glass-card-static w-full max-w-md p-7 rounded-3xl space-y-5" aria-live="polite">
      <div className="size-12 flex items-center justify-center rounded-xl bg-primary/10 text-primary"><ShieldCheck className="size-7"/></div>
      <h1 className="text-2xl font-semibold">Confirme seu WhatsApp</h1>
      {state==="loading"?<p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin"/> Verificando seu cadastro…</p>:
       state==="error"?<>
        <p>Não foi possível verificar o cadastro agora. Seus dados estão preservados.</p>
        <Button onClick={()=>setRetry(x=>x+1)} className="w-full">Tentar novamente</Button>
       </>:impersonated?<p className="text-sm text-muted-foreground">Esta conta ainda aguarda a confirmação do WhatsApp pelo próprio cliente. Encerre este acesso e utilize a prévia administrativa autorizada; não é possível enviar ou confirmar códigos em nome do cliente.</p>:<>
        <p className="text-sm text-muted-foreground">Para proteger sua conta e liberar as compras, confirme o número com um código de 6 dígitos enviado por WhatsApp.</p>
        <label className="block space-y-2"><span className="text-sm font-medium">WhatsApp (DDD ou DDI)</span>
          <Input type="tel" inputMode="tel" autoComplete="tel" placeholder={WHATSAPP_EXAMPLE} maxLength={32}
            value={phone} onChange={e=>{setPhone(e.target.value);setChallenge(null);setCode("");setMessage("");}} disabled={busy||!!challenge}/>
        </label>
        {!challenge?<Button onClick={()=>void send()} disabled={busy||seconds>0||!phone.trim()} className="w-full">{busy?"Enviando…":seconds>0?`Aguarde ${seconds}s`:"Enviar código no WhatsApp"}</Button>:<>
          <label className="block space-y-2"><span className="text-sm font-medium">Código de confirmação</span>
            <Input inputMode="numeric" autoComplete="one-time-code" placeholder="000000" maxLength={6} value={code} disabled={busy} onChange={e=>setCode(e.target.value.replace(/\D/g,"").slice(0,6))}/>
          </label>
          <Button onClick={()=>void verify()} className="w-full" disabled={busy||code.length!==6}>{busy?"Confirmando…":"Confirmar e continuar"}</Button>
          <div className="flex justify-between gap-2">
            <Button variant="ghost" disabled={busy||seconds>0} onClick={()=>void send()}>{seconds>0?`Reenviar em ${seconds}s`:"Reenviar código"}</Button>
            <Button variant="ghost" onClick={()=>{setChallenge(null);setCode("");setMessage("");}} disabled={busy}>Alterar número</Button>
          </div>
        </>}
        {message&&<p role="status" className="text-sm">{message}</p>}
        <p className="text-xs text-muted-foreground">O código dura 10 minutos. Nunca compartilhe o código. Não será utilizado para publicidade.</p>
       </>}
      <Button variant="outline" className="w-full" onClick={()=>void onLogout()}>{impersonated?"Encerrar acesso selecionado":"Sair da conta"}</Button>
    </section>
  </main>;
}
