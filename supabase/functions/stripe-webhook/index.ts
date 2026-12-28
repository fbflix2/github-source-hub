import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, stripe-signature',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Verificação da assinatura do webhook (HMAC SHA-256, esquema oficial da Stripe)
async function verifySignature(payload: string, header: string, secret: string): Promise<boolean> {
  const parts = Object.fromEntries(
    header.split(',').map((p) => {
      const [k, ...rest] = p.split('=')
      return [k.trim(), rest.join('=')]
    }),
  ) as Record<string, string>

  const timestamp = parts['t']
  const signature = parts['v1']
  if (!timestamp || !signature || !Number.isFinite(Number(timestamp)) || Math.abs(Date.now()/1000-Number(timestamp))>300) return false

  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`))
  const expected = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

  if (expected.length !== signature.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i)
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  const webhookSecret = (Deno.env.get('STRIPE_WEBHOOK_SECRET') || '').trim()
  const payload = await req.text()
  const signature = req.headers.get('stripe-signature') || ''

  if (!webhookSecret) return new Response('verification unavailable',{status:503,headers:corsHeaders})
  {
    const valid = await verifySignature(payload, signature, webhookSecret)
    if (!valid) {
      console.error('[stripe-webhook] assinatura inválida')
      return new Response('invalid signature', { status: 400, headers: corsHeaders })
    }
  }

  const admin = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  try {
    const event = JSON.parse(payload)
    const type = String(event?.type || '')
    const object = event?.data?.object || {}
    console.log('[stripe-webhook] evento', type, object?.id)

    if (type === 'payment_intent.succeeded') {
      const paymentId = object?.metadata?.payment_id
      const orderId = object?.metadata?.order_id

      // The event is not financial proof: verify the intent using Stripe's API.
      const stripeSecret=(Deno.env.get('STRIPE_SECRET_KEY') || '').trim()
      if (!stripeSecret || !object?.id || !paymentId) return new Response('verification unavailable',{status:503,headers:corsHeaders})
      const verify=await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(object.id)}`,{headers:{Authorization:`Bearer ${stripeSecret}`}})
      if(!verify.ok) return new Response('verification unavailable',{status:503,headers:corsHeaders})
      const intent=await verify.json()
      if(intent.status!=='succeeded' || intent.currency!=='brl' || intent.metadata?.payment_id!==paymentId || (intent.metadata?.order_id||'')!==(orderId||'')) return new Response('payment not verified',{status:409,headers:corsHeaders})
      const {data:payment,error:paymentError}=await admin.from('payments')
        .select('id,gateway,gateway_reference,user_id,order_id,amount,status,metadata')
        .eq('id',paymentId).maybeSingle()
      if(paymentError || !payment || payment.gateway!=='stripe' || payment.gateway_reference!==intent.id ||
         payment.user_id!==intent.metadata?.user_id || (payment.order_id||'')!==(orderId||'') ||
         !Number.isFinite(Number(intent.amount_received)) || Number(intent.amount_received)!==Math.round(Number(payment.amount)*100))
        return new Response('payment not verified',{status:409,headers:corsHeaders})
      if(!orderId) {
        if ((payment.metadata?.type||'wallet_recharge')!=='wallet_recharge') return new Response('payment reconciliation required',{status:409,headers:corsHeaders})
        const {data:result,error}=await admin.rpc('finance_credit_verified_recharge',{p_payment:paymentId,p_gateway:'stripe',p_amount:Number(intent.amount_received)/100,p_reference:intent.id})
        if(error || !['completed','already_completed'].includes(result)) return new Response('payment reconciliation required',{status:409,headers:corsHeaders})
        return new Response(JSON.stringify({received:true,recharge_confirmed:true}),{headers:{...corsHeaders,'Content-Type':'application/json'}})
      }
      const {data:boundOrder,error:boundError}=await admin.from('orders').select('user_id,total,status').eq('id',orderId).maybeSingle()
      if(boundError || !boundOrder || boundOrder.user_id!==payment.user_id || Math.round(Number(boundOrder.total)*100)!==Number(intent.amount_received) || ['cancelled','refunded'].includes(boundOrder.status)) return new Response('order reconciliation required',{status:409,headers:corsHeaders})
      const {data: safeResult,error: safeError}=await admin.rpc('safebm_complete_external',{p_payment:paymentId,p_gateway:'stripe',p_amount:Number(intent.amount_received)/100,p_reference:intent.id})
      if(safeError) return new Response('SafeBM reconciliation required',{status:503,headers:corsHeaders})
      if(safeResult==='completed') return new Response(JSON.stringify({received:true,safe_bm:true}),{headers:{...corsHeaders,'Content-Type':'application/json'}})
      if(safeResult==='review') return new Response('SafeBM reconciliation required',{status:409,headers:corsHeaders})

      if (payment.status !== 'completed') {
        if (!['pending','processing'].includes(payment.status)) return new Response('payment reconciliation required',{status:409,headers:corsHeaders})
        const {error:completeError}=await admin.from('payments').update({status:'completed'}).eq('id',paymentId).in('status',['pending','processing'])
        if(completeError)return new Response('payment reconciliation required',{status:409,headers:corsHeaders})
      }

      if (orderId) {
        const { data: order } = await admin
          .from('orders')
          .select('id, status')
          .eq('id', orderId)
          .maybeSingle()

        if (order && !['refunded', 'cancelled'].includes(String(order.status))) {
          // Commit verified order status before attempting delivery; replay may repair missing items.
          const {error:orderError}=await admin.from('orders').update({status:'completed'}).eq('id',orderId).in('status',['pending','processing','abandoned','payment_failed','pending_fulfillment','completed'])
          if(orderError)return new Response('order reconciliation required',{status:409,headers:corsHeaders})
          const { data: items, error: itemsError } = await admin
            .from('order_items')
            .select('id, product_id, delivery_data')
            .eq('order_id', orderId)

          if(itemsError)return new Response('delivery review required',{status:503,headers:corsHeaders})
          let deliveryPending=false
          for (const item of items || []) {
            if (!item.product_id) continue
            const dd = item.delivery_data && typeof item.delivery_data === 'object'
              ? (item.delivery_data as Record<string, unknown>)
              : null
            if (dd?.type || dd?.bmLinks || dd?.linkPerfil || dd?.idPerfil) continue

            const { data: prod } = await admin
              .from('products')
              .select('icon_type')
              .eq('id', item.product_id)
              .maybeSingle()
            if (prod?.icon_type === 'proxy') continue

            const {data:fulfilled,error:fulfillError}=await admin.rpc('fulfill_order_item', {
              p_order_item_id: item.id,
              p_product_id: item.product_id,
            })
            if(fulfillError || fulfilled?.success===false)deliveryPending=true
          }
          if(deliveryPending){
            await admin.from('orders').update({status:'pending_fulfillment'}).eq('id',orderId).eq('status','completed')
            return new Response('delivery review required',{status:503,headers:corsHeaders})
          }
        }
      }
    }

    if (type === 'payment_intent.payment_failed') {
      const paymentId = object?.metadata?.payment_id
      const orderId = object?.metadata?.order_id
      if (paymentId && object?.id) await admin.from('payments').update({ status: 'failed' }).eq('id', paymentId).eq('gateway','stripe').eq('gateway_reference',object.id).in('status',['pending','processing'])
    }

    if (type === 'charge.refunded') {
      const pi = object?.payment_intent
      if (pi) await admin.from('payments').update({ status: 'refunded' }).eq('gateway_reference', pi).eq('gateway','stripe').eq('status','completed')
    }

    return new Response(JSON.stringify({ received: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[stripe-webhook] erro', err)
    return new Response('error', { status: 500, headers: corsHeaders })
  }
})