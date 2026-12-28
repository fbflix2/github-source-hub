-- Proxy fulfillment: service-only payment proof, claim, and internal job authorization.
CREATE TABLE IF NOT EXISTS public.proxy_security_secret (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 secret text NOT NULL
);
ALTER TABLE public.proxy_security_secret ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_security_secret FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.proxy_security_secret TO service_role;
INSERT INTO public.proxy_security_secret(singleton,secret)
VALUES(true,encode(extensions.gen_random_bytes(32),'hex')) ON CONFLICT(singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.proxy_allocation_claims (
 order_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('direct','rotating','proxybr','included')),
 user_id uuid NOT NULL,
 quantity integer NOT NULL CHECK(quantity>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 PRIMARY KEY(order_id,scope_id,kind)
);
ALTER TABLE public.proxy_allocation_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_allocation_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT,UPDATE ON TABLE public.proxy_allocation_claims TO service_role;

CREATE OR REPLACE FUNCTION public.proxy_order_has_payment(p_order uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
 SELECT * INTO o FROM public.orders WHERE id=p_order;
 IF NOT FOUND OR o.total IS NULL OR o.total<=0 OR o.total::text IN ('NaN','Infinity','-Infinity')
    OR o.status NOT IN ('paid','completed','delivered','processing','pending_fulfillment') THEN RETURN false; END IF;
 IF EXISTS (SELECT 1 FROM public.wallet_checkout_receipts r WHERE r.order_id=o.id AND r.user_id=o.user_id AND r.amount=o.total) THEN RETURN true; END IF;
 RETURN EXISTS (
  SELECT 1 FROM public.payments a WHERE a.order_id=o.id AND a.user_id=o.user_id
   AND a.status='completed' AND a.amount=o.total AND a.amount>0 AND a.gateway_reference IS NOT NULL
   AND a.gateway IN ('openpix','stripe','mercadopago','appmax')
 );
END $$;

CREATE OR REPLACE FUNCTION public.proxy_claim_paid_allocation(
 p_user uuid,p_order uuid,p_product uuid,p_qty integer,p_kind text,p_item uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE o public.orders%ROWTYPE; expected integer; scope uuid; c public.proxy_allocation_claims%ROWTYPE;
 existing_count integer; product public.products%ROWTYPE;
BEGIN
 SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND OR o.user_id<>p_user OR NOT public.proxy_order_has_payment(p_order)
 THEN RAISE EXCEPTION 'Pedido não possui pagamento autorizado'; END IF;
 IF p_qty IS NULL OR p_qty<1 OR p_qty>100 THEN RAISE EXCEPTION 'Quantidade inválida'; END IF;
 IF p_kind='included' THEN
  SELECT oi.quantity*coalesce(p.included_proxy_qty,0) INTO expected
  FROM public.order_items oi JOIN public.products p ON p.id=oi.product_id
  WHERE oi.id=p_item AND oi.order_id=p_order AND p.included_proxy_product_id=p_product;
  scope:=p_item;
 ELSE
  SELECT * INTO product FROM public.products WHERE id=p_product;
  IF NOT FOUND OR product.icon_type IS DISTINCT FROM 'proxy' THEN RAISE EXCEPTION 'Produto não é proxy'; END IF;
  IF (p_kind='proxybr' AND nullif(product.external_id,'') IS NULL)
     OR (p_kind<>'proxybr' AND nullif(product.external_id,'') IS NOT NULL)
     OR (p_kind='rotating' AND NOT EXISTS(SELECT 1 FROM unnest(coalesce(product.tags,ARRAY[]::text[])) t WHERE lower(t)='rotativo'))
     OR (p_kind='direct' AND EXISTS(SELECT 1 FROM unnest(coalesce(product.tags,ARRAY[]::text[])) t WHERE lower(t)='rotativo'))
  THEN RAISE EXCEPTION 'Tipo de proxy incompatível'; END IF;
  SELECT sum(quantity)::integer INTO expected FROM public.order_items WHERE order_id=p_order AND product_id=p_product;
  scope:=p_product;
 END IF;
 IF expected IS NULL OR expected<>p_qty OR scope IS NULL THEN RAISE EXCEPTION 'Item ou quantidade não corresponde ao pedido'; END IF;
 SELECT * INTO c FROM public.proxy_allocation_claims WHERE order_id=p_order AND scope_id=scope AND kind=p_kind;
 IF FOUND THEN
  IF c.completed_at IS NOT NULL THEN RETURN jsonb_build_object('already_allocated',true,'quantity',c.quantity); END IF;
  RAISE EXCEPTION 'Alocação já iniciada; revisão do suporte necessária';
 END IF;
 SELECT count(*) INTO existing_count FROM public.subscriptions s
 WHERE s.user_id=p_user AND s.product_id=p_product AND s.raw_data->>'order_id'=p_order::text
   AND (p_kind<>'included' OR s.raw_data->>'included_order_item_id'=p_item::text);
 IF existing_count>=expected THEN RETURN jsonb_build_object('already_allocated',true,'quantity',existing_count); END IF;
 IF existing_count>0 THEN RAISE EXCEPTION 'Entrega anterior parcial; revisão do suporte necessária'; END IF;
 IF p_kind<>'included' AND EXISTS(SELECT 1 FROM public.order_items i WHERE i.order_id=p_order AND i.product_id=p_product AND i.delivery_data->>'fulfilled'='true') THEN RAISE EXCEPTION 'Item marcado como entregue; revisão necessária'; END IF;
 INSERT INTO public.proxy_allocation_claims(order_id,scope_id,kind,user_id,quantity)
 VALUES(p_order,scope,p_kind,p_user,expected);
 RETURN jsonb_build_object('already_allocated',false,'quantity',expected);
END $$;

REVOKE ALL ON FUNCTION public.proxy_order_has_payment(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.proxy_claim_paid_allocation(uuid,uuid,uuid,integer,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.proxy_order_has_payment(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.proxy_claim_paid_allocation(uuid,uuid,uuid,integer,text,uuid) TO service_role;

-- Existing order trigger authenticates to the Edge function with a secret known only to trusted roles.
CREATE OR REPLACE FUNCTION public.trg_provision_included_proxies()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE v_has boolean; v_secret text;
BEGIN
 IF NEW.status NOT IN ('paid','completed','delivered','processing','pending_fulfillment') THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.status=NEW.status THEN RETURN NEW; END IF;
 SELECT EXISTS(SELECT 1 FROM public.order_items i JOIN public.products p ON p.id=i.product_id
   WHERE i.order_id=NEW.id AND coalesce(i.delivery_data->>'type','') NOT IN ('proxy_renewal','proxy_renewal_migration') AND p.included_proxy_product_id IS NOT NULL AND coalesce(p.included_proxy_qty,0)>0) INTO v_has;
 IF NOT v_has OR NOT public.proxy_order_has_payment(NEW.id) THEN RETURN NEW; END IF;
 SELECT secret INTO v_secret FROM public.proxy_security_secret WHERE singleton;
 PERFORM net.http_post(url:='https://mxnlerkeygfvdnznoxld.supabase.co/functions/v1/proxyfbflix-api',
  headers:=jsonb_build_object('Content-Type','application/json','x-proxy-internal-secret',v_secret),
  body:=jsonb_build_object('action','internal-allocate-included-proxy','order_id',NEW.id));
 RETURN NEW;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'Solicitação de entrega de proxy incluído pendente';
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.trg_provision_included_proxies() FROM PUBLIC, anon, authenticated;

-- Cron callers previously used a public key. Keep schedule, but use the private internal credential.
CREATE OR REPLACE FUNCTION public.invoke_proxy_scheduled_job(p_job text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE v_secret text;
BEGIN
 IF p_job NOT IN ('proxy-lifecycle','sync-subscriptions-cron') THEN RAISE EXCEPTION 'Tarefa inválida'; END IF;
 SELECT secret INTO v_secret FROM public.proxy_security_secret WHERE singleton;
 PERFORM net.http_post(url:='https://mxnlerkeygfvdnznoxld.supabase.co/functions/v1/'||p_job,
  headers:=jsonb_build_object('Content-Type','application/json','x-proxy-internal-secret',v_secret),
  body:='{}'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.invoke_proxy_scheduled_job(text) FROM PUBLIC, anon, authenticated;
-- Cron job commands must change at the same time as deployed Edge functions.
DO $$
DECLARE j bigint;
BEGIN
 SELECT jobid INTO j FROM cron.job WHERE jobname='proxy-lifecycle-daily';
 IF j IS NOT NULL THEN PERFORM cron.alter_job(j,command:='SELECT public.invoke_proxy_scheduled_job(''proxy-lifecycle'');'); END IF;
 SELECT jobid INTO j FROM cron.job WHERE jobname='sync-proxybr-subscriptions';
 IF j IS NOT NULL THEN PERFORM cron.alter_job(j,command:='SELECT public.invoke_proxy_scheduled_job(''sync-subscriptions-cron'');'); END IF;
END $$;
-- Reserve wallet for a server-priced proxy renewal exactly once per observed period/item.
CREATE TABLE IF NOT EXISTS public.proxy_renewal_claims(
 subscription_id uuid NOT NULL,
 observed_period text NOT NULL,
 proxy_index integer NOT NULL DEFAULT 0,
 order_id uuid NOT NULL,
 user_id uuid NOT NULL,
 amount numeric NOT NULL CHECK(amount>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(subscription_id,observed_period,proxy_index)
);
ALTER TABLE public.proxy_renewal_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.proxy_renewal_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.proxy_renewal_claims TO service_role;
CREATE OR REPLACE FUNCTION public.finance_reserve_proxy_renewal(
 p_user uuid,p_subscription uuid,p_observed_end timestamptz,p_proxy_index integer,p_amount numeric
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $$
DECLARE s public.subscriptions%ROWTYPE; v_balance numeric; v_order uuid; v_code text;
 v_period text; v_count integer:=1;
BEGIN
 IF p_amount IS NULL OR p_amount<=0 OR p_amount::text IN ('NaN','Infinity','-Infinity') OR p_amount<>round(p_amount,2) THEN RAISE EXCEPTION 'Preço de renovação inválido'; END IF;
 SELECT * INTO s FROM public.subscriptions WHERE id=p_subscription FOR UPDATE;
 IF NOT FOUND OR s.user_id<>p_user OR s.type NOT IN('webshare','proxyfbflix','proxybr','webshare_rotating','proxyfbflix_rotating')
 OR s.raw_data->>'security_hold'='true' OR s.end_date IS DISTINCT FROM p_observed_end
 OR s.status NOT IN ('active','expiring','expired','cancelled','pending_renewal')
 THEN RAISE EXCEPTION 'Assinatura indisponível ou já renovada'; END IF;
 IF jsonb_typeof(s.raw_data #> '{proxies,data}')='array' THEN v_count:=greatest(jsonb_array_length(s.raw_data #> '{proxies,data}'),1); END IF;
 IF p_proxy_index IS NULL OR p_proxy_index<0 OR p_proxy_index>v_count THEN RAISE EXCEPTION 'Índice inválido'; END IF;
 IF p_proxy_index>0 AND EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.raw_data->'migrated_proxies')='array' THEN s.raw_data->'migrated_proxies' ELSE '[]'::jsonb END) q WHERE q::text=p_proxy_index::text) THEN
  RAISE EXCEPTION 'Proxy já migrado';
 END IF;
 IF v_count<=1 AND s.status NOT IN ('cancelled','expired') AND s.end_date>now()+interval '7 days' THEN RAISE EXCEPTION 'Ainda não está no período de renovação'; END IF;
 v_period:=coalesce(s.end_date::text,'none');
 IF EXISTS(SELECT 1 FROM public.proxy_renewal_claims WHERE subscription_id=s.id AND observed_period=v_period AND proxy_index=p_proxy_index) THEN RAISE EXCEPTION 'Renovação já iniciada; contate o suporte'; END IF;
 SELECT balance INTO v_balance FROM public.profiles WHERE user_id=p_user AND status='active' FOR UPDATE;
 IF NOT FOUND OR v_balance IS NULL OR v_balance<p_amount THEN RAISE EXCEPTION 'Saldo insuficiente ou conta indisponível'; END IF;
 v_balance:=v_balance-p_amount;
 UPDATE public.profiles SET balance=v_balance,updated_at=now() WHERE user_id=p_user;
 v_code:='REN-'||replace(gen_random_uuid()::text,'-','');
 INSERT INTO public.orders(user_id,code,subtotal,total,discount,status,payment_method)
 VALUES(p_user,v_code,p_amount,p_amount,0,'pending_fulfillment','saldo') RETURNING id INTO v_order;
 INSERT INTO public.order_items(order_id,product_id,name,price,quantity,delivery_data)
 VALUES(v_order,s.product_id,'Renovação de Proxy',p_amount,1,jsonb_build_object('type','proxy_renewal','subscription_code',s.name));
 INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id)
 VALUES(p_user,'purchase','Renovação de Proxy',-p_amount,v_balance,v_order::text);
 INSERT INTO public.wallet_checkout_receipts(order_id,user_id,amount) VALUES(v_order,p_user,p_amount);
 INSERT INTO public.proxy_renewal_claims(subscription_id,observed_period,proxy_index,order_id,user_id,amount)
 VALUES(s.id,v_period,p_proxy_index,v_order,p_user,p_amount);
 RETURN jsonb_build_object('order_id',v_order,'balance',v_balance);
END $$;
REVOKE ALL ON FUNCTION public.finance_reserve_proxy_renewal(uuid,uuid,timestamptz,integer,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_reserve_proxy_renewal(uuid,uuid,timestamptz,integer,numeric) TO service_role;
