import { guardStaffMfa, verifiedAal } from "../_shared/staff-mfa.ts";
import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  const mfaDenial = await guardStaffMfa(req);
  if (mfaDenial) return mfaDenial;
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const appId = Deno.env.get('OPENPIX_APP_ID');
    if (!appId) throw new Error('OPENPIX_APP_ID não configurado');

    const { chargeId, correlationID, value, comment, updateOrder, customerPhone, customerName } = await req.json();
    if (!chargeId) throw new Error('chargeId é obrigatório');
    if (!value || value <= 0) throw new Error('value (centavos) é obrigatório');

    // Auth: verifica admin
    const authHeader = req.headers.get('Authorization') || '';
    const supa = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );
    const token = authHeader.replace('Bearer ', '');
    const { data: userData } = await supa.auth.getUser(token);
    if (!userData?.user) throw new Error('Não autenticado');
    const { data: roleRow } = await supa
      .from('user_roles')
      .select('role')
      .eq('user_id', userData.user.id)
      .eq('role','admin')
      .maybeSingle();
    if (!roleRow || verifiedAal(token)!=='aal2') throw new Error('Estorno exige administrador com autenticação de dois fatores');
    const [{data:byReference,error:refError},{data:byId,error:idError}]=await Promise.all([
      supa.from('payments').select('id,order_id').eq('gateway','openpix').eq('gateway_reference',chargeId).not('order_id','is',null).limit(1),
      typeof correlationID==='string'&&/^[0-9a-f-]{36}$/i.test(correlationID)?supa.from('payments').select('id,order_id').eq('id',correlationID).eq('gateway','openpix').not('order_id','is',null).limit(1):Promise.resolve({data:[],error:null})
    ]);
    if(refError||idError)throw new Error('Não foi possível validar vínculo da cobrança');
    if(byReference?.length||byId?.length)throw new Error('Cobrança de pedido FBFLIX: use Pedidos > Devolver Pix pela OpenPix para impedir estorno duplicado.');

    // Busca a transação PIX paga vinculada à charge para obter o transactionEndToEndId
    const txRes = await fetch(
      `https://api.openpix.com.br/api/v1/transaction?charge=${encodeURIComponent(chargeId)}`,
      { headers: { Authorization: appId } }
    );
    const txData = await txRes.json();
    if (!txRes.ok) {
      return new Response(
        JSON.stringify({ error: 'Falha ao buscar transação da cobrança', details: txData }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    const transactions = txData?.transactions || txData?.data || [];
    const paidTx = transactions.find((t: any) => t?.endToEndId) || transactions[0];
    const endToEndId = paidTx?.endToEndId || paidTx?.transactionEndToEndId;
    if (!endToEndId) {
      return new Response(
        JSON.stringify({
          error: 'Não foi possível localizar a transação PIX paga desta cobrança (endToEndId).',
          details: txData,
        }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const refundCorrelationID = `refund-${chargeId.slice(-12)}-${Date.now()}`;
    const refundRes = await fetch('https://api.openpix.com.br/api/v1/refund', {
      method: 'POST',
      headers: { Authorization: appId, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transactionEndToEndId: endToEndId,
        correlationID: refundCorrelationID,
        value, // em centavos
        comment: (comment || 'Estorno').slice(0, 140),
      }),
    });
    const refundData = await refundRes.json();
    if (!refundRes.ok) {
      return new Response(
        JSON.stringify({ error: refundData?.error || refundData?.message || 'Falha no estorno', details: refundData }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Atualiza pedido se solicitado
    let orderUpdated = false;
    let orderTotalCents = 0;
    let waPhone: string | null = customerPhone || null;
    let waName: string | null = customerName || null;
    let orderCode: string | null = null;
    if (updateOrder && correlationID) {
      const { data: pay } = await supa
        .from('payments')
        .select('id, order_id')
        .eq('id', correlationID)
        .maybeSingle();
      if (pay?.order_id) {
        const { data: ord } = await supa
          .from('orders')
          .select('id, code, total, user_id')
          .eq('id', pay.order_id)
          .maybeSingle();
        orderCode = ord?.code || null;
        orderTotalCents = Math.round(Number(ord?.total || 0) * 100);
        if (!waPhone && ord?.user_id) {
          const { data: prof } = await supa
            .from('profiles')
            .select('phone, full_name')
            .eq('user_id', ord.user_id)
            .maybeSingle();
          waPhone = prof?.phone || null;
          waName = waName || prof?.full_name || null;
        }
        await supa
          .from('orders')
          .update({ status: 'refunded', updated_at: new Date().toISOString() })
          .eq('id', pay.order_id);
        await supa
          .from('payments')
          .update({ status: 'refunded' })
          .eq('id', pay.id);
        orderUpdated = true;
      }
    }

    // Envia WhatsApp para o cliente
    let whatsappSent = false;
    if (waPhone) {
      try {
        const reais = (value / 100).toFixed(2).replace('.', ',');
        const isPartial = orderTotalCents > 0 && value < orderTotalCents;
        const firstName = (waName || '').split(' ')[0] || 'Olá';
        const refText = orderCode ? ` do pedido *${orderCode}*` : '';
        const partialLine = isPartial
          ? `Efetuamos um estorno *parcial* no valor de *R$ ${reais}*${refText}.`
          : `Efetuamos o *estorno total* no valor de *R$ ${reais}*${refText}.`;
        const message =
          `Olá, ${firstName}! 👋\n\n` +
          `${partialLine}\n\n` +
          `O valor será devolvido em sua chave PIX de origem em até *1 hora útil*. ` +
          `Caso não receba, entre em contato com nosso suporte.\n\n` +
          `Obrigado!`;
        const waRes = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/wapi-send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${Deno.env.get('SUPABASE_ANON_KEY')}`,
          },
          body: JSON.stringify({ action: 'send-text', phone: waPhone, message }),
        });
        whatsappSent = waRes.ok;
      } catch (e) {
        console.error('wapi-send failed:', e);
      }
    }

    return new Response(
      JSON.stringify({ success: true, refund: refundData?.refund || refundData, orderUpdated, whatsappSent }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (e: any) {
    return new Response(JSON.stringify({ error: String(e?.message || e) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});