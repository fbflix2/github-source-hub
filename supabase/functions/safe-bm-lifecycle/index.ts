 import { createClient } from "npm:@supabase/supabase-js@2";

 
 const corsHeaders = {
   "Access-Control-Allow-Origin": "*",
   "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
 };
 
 function ok(data: unknown) {
   return new Response(JSON.stringify(data), {
     headers: { ...corsHeaders, "Content-Type": "application/json" },
     status: 200,
   });
 }
 
 function getBRTDate(): Date {
   const now = new Date();
   return new Date(now.getTime() - 3 * 60 * 60 * 1000);
 }
 
 function daysDiff(endDate: string): number {
   const brtNow = getBRTDate();
   const todayStr = brtNow.toISOString().slice(0, 10);
   const today = new Date(todayStr + "T00:00:00Z");
   const end = new Date(new Date(new Date(endDate).getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10) + "T00:00:00Z");
   return Math.floor((today.getTime() - end.getTime()) / (1000 * 60 * 60 * 24));
 }
 
 function normalizePhone(raw: string): string {
   let digits = raw.replace(/\D/g, "");
   if (raw.trim().startsWith("+")) return digits;
   if (!digits.startsWith("55") && digits.length <= 11) digits = "55" + digits;
   return digits;
 }
 
 Deno.serve(async (req) => {
   if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
 
   try {
     const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
     const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
     if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: corsHeaders });
     const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
     const internal = !!SUPABASE_SERVICE_ROLE_KEY && req.headers.get("authorization") === `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`;
     const token = req.headers.get("x-safebm-cron");
     const checked = token && token.length >= 64 ? await admin.rpc("safebm_validate_cron",{p_token:token}) : null;
     const isCron = !!checked && !checked.error && checked.data === true;
     if (!internal && !isCron) return new Response(JSON.stringify({error:"Unauthorized"}),{status:401,headers:{...corsHeaders,"Content-Type":"application/json"}});

     let body: any = {};
     try { body = await req.json(); } catch {}
     // Authenticated scheduler may run wallet-only billing. Card collection stays disabled.
     const dryRun = body?.dry_run !== false || body?.wallet_only !== true;
     const billingMode = dryRun ? "simulation" : "wallet_only";
     const horizonDays = dryRun && Number.isInteger(body?.preview_days) ? Math.max(0, Math.min(30, body.preview_days)) : 0;
     const cutoff = new Date(Date.now() + horizonDays * 86400000).toISOString();
 
      // 1. Fetch Safe BMs that are due for billing (active, suspended or pending that are due)
      const { data: vaults, error: vaultsErr } = await admin
        .from("safe_bm_vaults")
        .select("id, user_id, bm_name, bm_link, subscription_price, next_billing_at, grace_notifications, auto_renew, status")
        .eq("status", "active")
        .eq("auto_renew", true)
        .neq("billing_status", "renewing")
        .lte("next_billing_at", cutoff);
 
     if (vaultsErr) throw vaultsErr;
     if (!vaults?.length) return ok({ success: true, dry_run: dryRun, billing_mode: billingMode, preview_days: horizonDays, message: "Nenhum Safe BM para cobrar", processed: 0, results: [] });
 
     const results = [];
     const waQueue: {phone:string;message:string;user_id:string;vault_id:string;due_at:string;stage:string;grace:Record<string,any>}[] = [];
 
     for (const vault of vaults) {
       const { data: paidRenewal, error: renewalError } = await admin.from("safe_bm_renewals").select("id,status").eq("vault_id", vault.id).in("status", ["pending","paid"]).limit(1);
       if (renewalError) throw renewalError;
       if (paidRenewal?.length) {
         results.push({ id: vault.id, status: "manual_renewal_hold" });
         continue;
       }
       const userId = vault.user_id;
       const {data:notice,error:noticeError}=await admin.from("safebm_price_notice_20261208").select("user_id").eq("user_id",userId).is("acknowledged_at",null).maybeSingle();
       if(noticeError) throw noticeError;
       if(notice) {results.push({id:vault.id,status:"price_notice_pending"});continue;}
       if(!vault.bm_link || vault.bm_link === "https://business.facebook.com") {results.push({id:vault.id,status:"configuration_pending"});continue;}
       const {data:cycle,error:cycleError}=await admin.from("safebm_card_cycles").select("state").eq("vault_id",vault.id).eq("due_at",vault.next_billing_at).maybeSingle();
       if(cycleError) throw cycleError;
       if(cycle) {results.push({id:vault.id,status:"card_review"});continue;}
       if(new Date(vault.next_billing_at).getTime()>Date.now()) {results.push({id:vault.id,status:"future_due",due_at:vault.next_billing_at});continue;}
       const price = Number(vault.subscription_price);
       if (!Number.isFinite(price) || price !== 39.90) { results.push({id:vault.id,status:"invalid_price"}); continue; }
       
       // Fetch user profile for balance and contact
       const { data: profile } = await admin.from("profiles").select("full_name, phone, balance").eq("user_id", userId).single();
       if (!profile) continue;
 
       const currentBalance = Number(profile.balance || 0);
 
       if (currentBalance >= price) {
         if (!dryRun) {
           const {data: outcome,error: debitError}=await admin.rpc("safebm_debit_once",{p_vault:vault.id,p_due:vault.next_billing_at});
           if(debitError) throw debitError;
           results.push({id:vault.id,status:outcome,amount:outcome==="paid"?price:0});
         } else {
           results.push({id:vault.id,status:"would_pay",amount:price});
         }
       } else {
        if (!dryRun) {
          // Do not charge a saved card or suspend service during the wallet-only rollout.
          results.push({id:vault.id,status:"insufficient_wallet_review"});
          const phone = profile.phone ? normalizePhone(profile.phone) : "";
          // Only the authenticated scheduler sends; admin-initiated runs do not.
          if (isCron && /^\d{10,15}$/.test(phone)) {
            try {
              const {data:claimed,error:claimError}=await admin.rpc("safebm_claim_expiry_notice",{p_vault:vault.id,p_due:vault.next_billing_at});
              if (claimError) {
                results.push({id:vault.id,status:"expiry_notice_claim_failed"});
              } else if (claimed === true) {
                const nome = String(profile.full_name || "").trim().split(/\s+/)[0].slice(0,60);
                const greeting = nome ? "Olá, "+nome+"! Tudo bem?" : "Olá! Tudo bem?";
                const bm = String(vault.bm_name || "").replace(/\s+/g," ").trim().slice(0,120);
                const message = greeting+" Aqui é a equipe Safe BM da FBFLIX. A proteção da sua BM"+(bm?" ("+bm+")":"")+" venceu e ainda não foi renovada. Quer ajuda pra renovar?";
                const {data:sent,error:sendError}=await admin.functions.invoke("wapi-send",{
                  body:{action:"send-text",phone,message,user_id:userId,event_key:"safebm_expired_auto",metadata:{vault_id:vault.id,due_at:vault.next_billing_at}}
                });
                results.push({id:vault.id,status:!sendError&&sent?.success===true?"expiry_notice_sent":sent?.skipped?"expiry_notice_skipped":"expiry_notice_unconfirmed"});
              }
            } catch {
              results.push({id:vault.id,status:"expiry_notice_unconfirmed"});
            }
          }
          continue;
        }
        // Simulation only: no provider calls or customer notifications.

        // No donor available -> GRACE PERIOD LOGIC
         const diff = daysDiff(vault.next_billing_at);
         const grace = (vault.grace_notifications || {}) as Record<string, any>;
         let stage = "";
 
         if (diff >= 5 && !grace["d5_cancelled"]) stage = "d5_cancelled";
         else if (diff >= 3 && diff < 5 && !grace["d3"]) stage = "d3";
         else if (diff >= 0 && diff < 3 && !grace["d0"]) stage = "d0";
 
         if (stage) {
           let msg = "";
           const nome = profile.full_name || "Cliente";
           const phone = profile.phone;
 
           if (stage === "d0") {
             msg = `Olá ${nome} ⚠️\n\n🔴 *Aviso de renovação Safe BM*\n\nA renovação do seu *Safe BM (${vault.bm_name})* venceu hoje, mas você não possui saldo suficiente (R$ ${price.toFixed(2)}).\n\nPor favor, recarregue seu saldo para evitar a suspensão da proteção.\n\nfbflix.com.br/wallet`;
           } else if (stage === "d3") {
             msg = `Olá ${nome} 🚨\n\n*URGENTE: Safe BM expirado*\n\nSeu *Safe BM (${vault.bm_name})* está com a renovação pendente há 3 dias. Se o saldo não for regularizado em 48h, a proteção será desativada.\n\nRecarregue agora: fbflix.com.br/wallet`;
           } else if (stage === "d5_cancelled") {
             if (!dryRun) {
               const {data:suspended,error:suspendError} = await admin.from("safe_bm_vaults").update({status:"suspended",billing_status:"overdue"}).eq("id",vault.id).eq("next_billing_at",vault.next_billing_at).eq("auto_renew",true).neq("billing_status","renewing").select("id");
               if(suspendError) throw suspendError;
               if(!suspended?.length) continue;
             }
             msg = `❌ *Safe BM Desativado — ${nome}*\n\nSua proteção *Safe BM (${vault.bm_name})* foi desativada por falta de pagamento.\n\nPara reativar, adicione saldo e entre em contato com o suporte.`;
           }
 
           if (msg && phone && !dryRun) {
             waQueue.push({
               phone: normalizePhone(phone),
               message: msg,
               user_id: userId, vault_id: vault.id, due_at: vault.next_billing_at, stage, grace
             });
           }
 

           results.push({ id: vault.id, status: "grace", stage });
         } else {
           results.push({ id: vault.id, status: "pending_funds", diff });
         }
       }
     }
 
     // Send WhatsApp notifications
     for (const wa of waQueue) {
       const {data:sent,error:sendError}=await admin.functions.invoke("wapi-send", {
         body: {action:"send-text",phone:wa.phone,message:wa.message,user_id:wa.user_id,event_key:`safebm_${wa.stage}`,metadata:{vault_id:wa.vault_id,due_at:wa.due_at}}
       });
       if(sendError || sent?.success !== true) {
         results.push({id:wa.vault_id,status:sent?.skipped?"notification_skipped":"notification_failed",stage:wa.stage});
         continue;
       }
       const {error:markError}=await admin.from("safe_bm_vaults").update({grace_notifications:{...wa.grace,[wa.stage]:new Date().toISOString()}}).eq("id",wa.vault_id).eq("next_billing_at",wa.due_at).neq("billing_status","renewing");
       if(markError) results.push({id:wa.vault_id,status:"notification_record_failed",stage:wa.stage});
       else results.push({id:wa.vault_id,status:"notification_sent",stage:wa.stage});
     }
 
     return ok({ success: true, dry_run: dryRun, billing_mode: billingMode, preview_days: horizonDays, processed: vaults.length, results });
   } catch (error: any) {
     console.error("[safe-bm-lifecycle] Error:", error);
     return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: corsHeaders });
   }
 });