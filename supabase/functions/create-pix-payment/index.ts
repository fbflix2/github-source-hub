import { signupWhatsAppGuard } from "../_shared/signup-whatsapp-guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildWooviCustomer } from "../_shared/woovi-customer.ts";
import { resolveOpenPixGateway } from "../_shared/openpix-gateway.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const OPENPIX_APP_ID = Deno.env.get("OPENPIX_APP_ID");
    if (!OPENPIX_APP_ID) {
      throw new Error("OPENPIX_APP_ID não configurado");
    }

    // Auth
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Não autorizado" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    if (userError || !userData?.user?.id) {
      return new Response(JSON.stringify({ error: "Token inválido" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const userId = userData.user.id;
    const signupDenied = await signupWhatsAppGuard(userId, corsHeaders);
    if (signupDenied) return signupDenied;
    const { amount, order_id, proxy_data, reseller_id, safe_bm_renewal_ids } = await req.json();
    const numericAmount = Number(amount);

    if (!Number.isFinite(numericAmount) || numericAmount < 1) {
      return new Response(JSON.stringify({ error: "Valor mínimo: R$ 1,00" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // --- Resolve gateway credentials (reseller-aware) ---
    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data: profile, error: profileError } = await adminClient.from("profiles").select("status").eq("user_id",userId).maybeSingle();
    if (profileError || profile?.status !== "active") return new Response(JSON.stringify({error:"Cliente indisponível"}),{status:403,headers:{...corsHeaders,"Content-Type":"application/json"}});
    if (order_id) {
      const {error: validationError}=await adminClient.rpc("safebm_prepare_external",{p_user:userId,p_order:order_id,p_amount:numericAmount,p_renewals:Array.isArray(safe_bm_renewal_ids)?safe_bm_renewal_ids:[]});
      if(validationError) return new Response(JSON.stringify({error:validationError.message}),{status:409,headers:{...corsHeaders,"Content-Type":"application/json"}});
    }

    // Blackproxy-only safety rule: never charge FBFLIX's OpenPix for a
    // customer order belonging to this reseller. Other resellers are unchanged.
    const BLACKPROXY_RESELLER_ID = "67b6094f-2988-497f-b666-3d4e9620cb0d";
    if (order_id) {
      const { data: orderOwner, error: orderOwnerError } = await adminClient
        .from("orders")
        .select("reseller_id, user_id")
        .eq("id", order_id)
        .maybeSingle();
      if (orderOwnerError) throw orderOwnerError;
      if (!orderOwner || orderOwner.user_id !== userId) {
        return new Response(JSON.stringify({ error: "Pedido não pertence ao usuário autenticado" }), {
          status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (orderOwner.reseller_id === BLACKPROXY_RESELLER_ID) {
        if (orderOwner.user_id !== userId) {
          return new Response(JSON.stringify({ error: "Pedido não pertence ao usuário autenticado" }), {
            status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        const { data: blackproxy, error: gatewayError } = await adminClient
          .from("resellers")
          .select("gateway_provider, gateway_openpix_app_id, gateway_mp_access_token, status")
          .eq("id", BLACKPROXY_RESELLER_ID)
          .maybeSingle();
        if (gatewayError) throw gatewayError;
        const ownOpenPix = blackproxy?.gateway_provider === "openpix" &&
          Boolean(String(blackproxy.gateway_openpix_app_id || "").trim()) &&
          ["active", "warning"].includes(String(blackproxy.status));
        const ownMp = blackproxy?.gateway_provider === "mercadopago" &&
          String(blackproxy.gateway_mp_access_token || "").trim().length > 20 &&
          ["active", "warning"].includes(String(blackproxy.status));
        if (ownMp) {
          return await createResellerMpPix({
            adminClient, supabase, userId, numericAmount, order_id, proxy_data,
            resellerId: BLACKPROXY_RESELLER_ID,
            accessToken: String(blackproxy!.gateway_mp_access_token).trim(),
            email: userData.user.email || "",
          });
        }
        if (!ownOpenPix) {
          const message = blackproxy?.gateway_provider === "mercadopago"
            ? "A Blackproxy selecionou Mercado Pago, mas o checkout PIX Mercado Pago ainda não está integrado. Nenhuma cobrança foi criada na FBFLIX."
            : "A Blackproxy precisa configurar e ativar seu próprio gateway antes de receber pagamentos.";
          return new Response(JSON.stringify({ error: message }), {
            status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
      }
    }

    const gw = await resolveOpenPixGateway(adminClient, {
      userId,
      resellerId: reseller_id || null,
      orderId: order_id || null,
    });
    if (order_id) {
      const { data: orderOwner } = await adminClient.from("orders").select("reseller_id").eq("id", order_id).maybeSingle();
      if (orderOwner?.reseller_id === BLACKPROXY_RESELLER_ID && (gw.owner !== "reseller" || gw.resellerId !== BLACKPROXY_RESELLER_ID)) {
        return new Response(JSON.stringify({ error: "Gateway próprio da Blackproxy não pôde ser validado. Cobrança não criada." }), {
          status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }
    const effectiveAppId = gw.appId || OPENPIX_APP_ID;
    const effectiveResellerId = gw.resellerId;

    // Make sure the order carries reseller_id (in case autofill did not run)
    if (effectiveResellerId && order_id) {
      await adminClient
        .from("orders")
        .update({ reseller_id: effectiveResellerId })
        .eq("id", order_id)
        .eq("user_id", userId)
        .is("reseller_id", null);
    }

    // Create payment record
    const paymentCode = `PIX-${Date.now()}`;
    const { data: payment, error: paymentError } = await adminClient
      .from("payments")
      .insert({
        user_id: userId,
        amount: numericAmount,
        code: paymentCode,
        gateway: "openpix",
        status: "pending",
        order_id: order_id || null,
        metadata: {
          type: order_id ? "order_payment" : "wallet_recharge",
          reseller_id: effectiveResellerId,
          gateway_owner: gw.owner,
        },
      })
      .select("id")
      .single();

    if (paymentError) {
      console.error("Payment insert error:", paymentError);
      throw new Error("Erro ao criar pagamento");
    }

    // Persist proxy_data if provided
    if (proxy_data && order_id) {
      const { data: orderItems } = await adminClient
        .from("order_items")
        .select("id")
        .eq("order_id", order_id);

      if (orderItems && orderItems.length > 0) {
        const deliveryData = {
          type: "proxy_contract",
          product_variant_id: proxy_data.product_variant_id,
          api_product_id: proxy_data.api_product_id,
          variant_location: proxy_data.variant_location,
          quantity: proxy_data.quantity || 1,
          interval: proxy_data.interval || "monthly",
        };
        await adminClient
          .from("order_items")
          .update({ delivery_data: deliveryData })
          .eq("id", orderItems[0].id);
      }
    }

    // Create OpenPix Charge
    // Ref: https://developers.openpix.com.br/api#tag/charge/paths/~1api~1v1~1charge/post
    const wooviCustomer = await buildWooviCustomer(adminClient as any, userId);
    if (!wooviCustomer) {
      console.warn("[create-pix-payment] Perfil sem dados fiscais completos — NFS-e automática indisponível");
    }
    // Official Woovi endpoint. Reuse the payment UUID on every retry (idempotency).
    const createCharge = async (withCustomer: boolean) => {
      const response = await fetch("https://api.woovi.com/api/v1/charge", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: effectiveAppId, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          correlationID: payment.id,
          value: Math.round(numericAmount * 100),
          comment: order_id ? `Pedido - ${paymentCode}` : `Recarga de saldo - ${paymentCode}`,
          ...(withCustomer && wooviCustomer ? { customer: wooviCustomer } : {}),
        }),
      });
      const raw = await response.text();
      let data: any = null;
      try { data = JSON.parse(raw); } catch { /* HTML or invalid response */ }
      return { response, data };
    };
    const requestCharge = async (withCustomer: boolean) => {
      for (let attempt=0; attempt<2; attempt++) {
        try {
          const result = await createCharge(withCustomer);
          const status = result.response.status;
          // Never retry a definitive authentication/validation refusal.
          if (attempt===0 && (status>=500 || (result.response.ok && !result.data))) {
            console.warn("[create-pix-payment] transient gateway response",status);
            continue;
          }
          return result;
        } catch (e) {
          if (attempt===1) throw e;
          console.warn("[create-pix-payment] transient gateway transport failure");
        }
      }
      throw new Error("Gateway indisponível");
    };
    const unavailable = () => new Response(JSON.stringify({
      error:"Não foi possível confirmar a geração do Pix. Aguarde alguns instantes antes de tentar novamente. Se já realizou o pagamento, não pague outra vez e procure o suporte.",
      code:"PIX_GATEWAY_UNCONFIRMED"
    }),{status:503,headers:{...corsHeaders,"Content-Type":"application/json"}});
    let result;
    try {
      result = await requestCharge(true);
      // Retry without fiscal details only on explicit customer validation failure.
      if ([400,422].includes(result.response.status) && result.data && wooviCustomer && /CPF|CNPJ|customer/i.test(JSON.stringify(result.data))) {
        result = await requestCharge(false);
      }
    } catch {
      console.error("[create-pix-payment] gateway confirmation unavailable",payment.id);
      return unavailable();
    }
    const {response:openPixResponse,data:opData}=result;
    if (!openPixResponse.ok || !opData) {
      console.error("[create-pix-payment] gateway rejected or invalid response",openPixResponse.status,payment.id);
      return unavailable();
    }
    const charge = opData.charge || opData;
    if (!charge?.identifier || typeof charge.brCode !== "string" || !charge.brCode.trim() ||
        charge.correlationID !== payment.id || Number(charge.value) !== Math.round(numericAmount*100) ||
        charge.status !== "ACTIVE") {
      console.error("[create-pix-payment] unexpected charge response",payment.id);
      return unavailable();
    }
    console.log("[create-pix-payment] charge confirmed",payment.id);
    
    // OpenPix returns the charge identifier and brCode.
    // To get the image, we can use the dedicated endpoint or the one returned in the charge.
    // OpenPix returns the charge identifier and brCode.
    // We'll prioritize the official Base64 endpoint, falling back to the image URL
    let qr_code_base64 = null;
    
    try {
      // Try official v1 endpoint for base64 qrcode
      const imgResponse = await fetch(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(charge.identifier)}/qrcode?format=base64`, {
        headers: { Authorization: effectiveAppId },
        redirect: "error", signal: AbortSignal.timeout(5000)
      });
      
      if (imgResponse.ok) {
        const imgData = await imgResponse.json();
        // The field in v1 is usually 'qrcodeBase64' or 'base64'
        const rawBase64 = imgData.qrcodeBase64 || imgData.base64 || imgData.imageBase64;
        if (rawBase64) {
          qr_code_base64 = rawBase64.replace(/^data:image\/[a-z]+;base64,/, "");
        }
      }
    } catch (e) {
      console.error("Error fetching QR base64:", e);
    }

    // Fallback: If no base64, use the URL provided in the charge
    if (!qr_code_base64 && charge.qrCodeImage) {
      qr_code_base64 = charge.qrCodeImage;
    }

    // Update payment with gateway reference
    const {error:referenceError} = await adminClient
      .from("payments")
      .update({
        gateway_reference: charge.identifier,
        metadata: {
          type: order_id ? "order_payment" : "wallet_recharge",
          reseller_id: effectiveResellerId,
          gateway_owner: effectiveResellerId && effectiveAppId !== OPENPIX_APP_ID ? "reseller" : "fbflix",
          openpix_charge_id: charge.identifier,
          openpix_status: charge.status,
        },
      })
      .eq("id", payment.id);
    if(referenceError){console.error("[create-pix-payment] failed to persist gateway reference",payment.id);return unavailable();}

    return new Response(
      JSON.stringify({
        payment_id: payment.id,
        openpix_charge_id: charge.identifier,
        qr_code: charge.brCode,
        qr_code_base64: qr_code_base64,
        payment_link: charge.paymentLinkUrl,
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error:", error);
    const msg = error instanceof Error ? error.message : "Erro desconhecido";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

// PIX charged on the RESELLER's own Mercado Pago account.
async function createResellerMpPix(p: {
  adminClient: any; supabase: any; userId: string; numericAmount: number;
  order_id: string; proxy_data: any; resellerId: string; accessToken: string; email: string;
}) {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
  const paymentCode = `PIX-${Date.now()}`;
  const { data: payment, error: paymentError } = await p.adminClient
    .from("payments")
    .insert({
      user_id: p.userId, amount: p.numericAmount, code: paymentCode,
      gateway: "mercadopago", status: "pending", order_id: p.order_id,
      metadata: { type: "order_payment", method: "pix", reseller_id: p.resellerId, gateway_owner: "reseller" },
    })
    .select("id").single();
  if (paymentError) { console.error("Payment insert error:", paymentError); throw new Error("Erro ao criar pagamento"); }

  if (p.proxy_data) {
    const { data: items } = await p.adminClient.from("order_items").select("id").eq("order_id", p.order_id);
    if (items?.length) {
      await p.adminClient.from("order_items").update({ delivery_data: {
        type: "proxy_contract",
        product_variant_id: p.proxy_data.product_variant_id,
        api_product_id: p.proxy_data.api_product_id,
        variant_location: p.proxy_data.variant_location,
        quantity: p.proxy_data.quantity || 1,
        interval: p.proxy_data.interval || "monthly",
      } }).eq("id", items[0].id);
    }
  }

  const { data: profile } = await p.adminClient.from("profiles").select("full_name").eq("user_id", p.userId).maybeSingle();
  const [firstName, ...rest] = String(profile?.full_name || "Cliente").trim().split(/\s+/);
  const notificationUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mercadopago-webhook?reseller_id=${p.resellerId}`;

  const mpRes = await fetch("https://api.mercadopago.com/v1/payments", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${p.accessToken}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key": payment.id,
    },
    body: JSON.stringify({
      transaction_amount: Number(p.numericAmount.toFixed(2)),
      description: `Pedido ${paymentCode}`,
      payment_method_id: "pix",
      external_reference: payment.id,
      notification_url: notificationUrl,
      date_of_expiration: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      payer: { email: p.email || "cliente@email.com", first_name: firstName, last_name: rest.join(" ") || firstName },
    }),
  });
  const mp = await mpRes.json();
  if (!mpRes.ok) {
    console.error("[create-pix-payment] Mercado Pago revenda erro:", mpRes.status, JSON.stringify(mp));
    await p.adminClient.from("payments").update({ status: "failed" }).eq("id", payment.id);
    return json({ error: `Mercado Pago recusou a cobrança: ${mp?.message || mpRes.status}` }, 502);
  }
  const tx = mp.point_of_interaction?.transaction_data || {};
  await p.adminClient.from("payments").update({
    gateway_reference: String(mp.id),
    metadata: { type: "order_payment", method: "pix", reseller_id: p.resellerId, gateway_owner: "reseller", mp_payment_id: mp.id, mp_status: mp.status },
  }).eq("id", payment.id);
  console.log(`[create-pix-payment] PIX Mercado Pago revenda ${p.resellerId} criado: ${mp.id}`);
  return json({
    payment_id: payment.id,
    qr_code: tx.qr_code,
    qr_code_base64: tx.qr_code_base64,
    payment_link: tx.ticket_url,
  });
}
