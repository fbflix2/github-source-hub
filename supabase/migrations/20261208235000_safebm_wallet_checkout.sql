CREATE TABLE IF NOT EXISTS public.safebm_wallet_checkout_receipts (
 order_id uuid PRIMARY KEY REFERENCES public.orders(id), user_id uuid NOT NULL, amount numeric NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.safebm_wallet_checkout_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_wallet_checkout_receipts FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.safebm_checkout_wallet(p_order uuid,p_renewals uuid[] DEFAULT '{}'::uuid[]) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=auth.uid(); o public.orders%ROWTYPE; it public.order_items%ROWTYPE; v public.safe_bm_vaults%ROWTYPE; r public.safe_bm_renewals%ROWTYPE; n integer; cnt integer; cost numeric; bal numeric; cname text; ids uuid[]; BEGIN
IF u IS NULL THEN RAISE EXCEPTION 'Login required'; END IF;
SELECT * INTO o FROM public.orders WHERE id=p_order AND user_id=u FOR UPDATE;
IF NOT FOUND OR o.reseller_id IS NOT NULL THEN RAISE EXCEPTION 'Invalid order'; END IF;
IF EXISTS(SELECT 1 FROM public.safebm_wallet_checkout_receipts WHERE order_id=p_order AND user_id=u) THEN RETURN jsonb_build_object('success',true,'already_paid',true); END IF;
IF o.status NOT IN ('processing','pending') OR EXISTS(SELECT 1 FROM public.payments WHERE user_id=u AND metadata->>'order_id'=p_order::text AND status IN ('pending','completed')) THEN RAISE EXCEPTION 'Order unavailable'; END IF;
SELECT count(*) INTO cnt FROM public.order_items WHERE order_id=p_order;
IF cnt<>1 THEN RAISE EXCEPTION 'SafeBM requires a separate checkout'; END IF;
SELECT * INTO it FROM public.order_items WHERE order_id=p_order FOR UPDATE;
n:=coalesce(cardinality(p_renewals),0);
IF n>0 THEN
IF it.product_id IS NOT NULL OR it.name<>'Renovação Safe BM' OR n>100 OR (SELECT count(DISTINCT x) FROM unnest(p_renewals) x)<>n THEN RAISE EXCEPTION 'Invalid renewal selection'; END IF;
SELECT array_agg(DISTINCT vault_id ORDER BY vault_id) INTO ids FROM public.safe_bm_renewals WHERE id=ANY(p_renewals) AND user_id=u AND status='pending';
IF coalesce(cardinality(ids),0)<>n THEN RAISE EXCEPTION 'Invalid or duplicate renewals'; END IF;
FOR v IN SELECT * FROM public.safe_bm_vaults WHERE id=ANY(ids) ORDER BY id FOR UPDATE LOOP
IF v.user_id<>u OR v.subscription_price<>39.90 OR v.status NOT IN ('active','suspended') OR v.billing_status='renewing' OR v.next_billing_at IS NULL OR v.next_billing_at>now()+interval '7 days' OR EXISTS(SELECT 1 FROM public.safebm_card_cycles WHERE vault_id=v.id AND due_at=v.next_billing_at) THEN RAISE EXCEPTION 'Renewal unavailable'; END IF;
END LOOP;
FOR r IN SELECT * FROM public.safe_bm_renewals WHERE id=ANY(p_renewals) ORDER BY id FOR UPDATE LOOP
IF r.user_id<>u OR r.status<>'pending' OR r.amount<>39.90 OR (r.order_id IS NOT NULL AND r.order_id<>p_order) OR r.paid_at IS NOT NULL THEN RAISE EXCEPTION 'Renewal unavailable'; END IF;
END LOOP;
ELSE
IF it.product_id IS DISTINCT FROM 'e5118c63-ed52-4f4e-8983-f44c1ba0d17b'::uuid OR it.quantity IS NULL OR it.quantity<1 OR it.quantity>100 THEN RAISE EXCEPTION 'Invalid SafeBM product'; END IF;
n:=it.quantity;
END IF;
cost:=n*39.90;
SELECT balance,full_name INTO bal,cname FROM public.profiles WHERE user_id=u FOR UPDATE;
IF NOT FOUND OR coalesce(bal,0)<cost THEN RAISE EXCEPTION 'Saldo insuficiente'; END IF;
INSERT INTO public.safebm_wallet_checkout_receipts(order_id,user_id,amount) VALUES(p_order,u,cost);
UPDATE public.profiles SET balance=bal-cost WHERE user_id=u;
INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id) VALUES(u,'purchase','SafeBM — '||o.code,-cost,bal-cost,p_order::text);
IF coalesce(cardinality(p_renewals),0)>0 THEN
UPDATE public.safe_bm_renewals SET order_id=p_order,status='paid',paid_at=now() WHERE id=ANY(p_renewals);
UPDATE public.safe_bm_vaults SET billing_status='renewing' WHERE id=ANY(ids);
ELSE
INSERT INTO public.safe_bm_vaults(user_id,client_name,bm_name,bm_link,status,subscription_price,billing_status,auto_renew,purchase_date) SELECT u,cname,'BM '||i,'https://business.facebook.com','active',39.90,'paid',true,now() FROM generate_series(1,n) i;
END IF;
UPDATE public.order_items SET price=CASE WHEN coalesce(cardinality(p_renewals),0)>0 THEN cost ELSE 39.90 END,quantity=CASE WHEN coalesce(cardinality(p_renewals),0)>0 THEN 1 ELSE n END,delivery_data=jsonb_build_object('type','safe_bm','fulfilled',true,'count',n) WHERE id=it.id;
UPDATE public.orders SET subtotal=cost,total=cost,discount=0,coupon_code=NULL,payment_method='saldo',status='completed' WHERE id=p_order;
RETURN jsonb_build_object('success',true,'amount',cost,'count',n); END; $$;
REVOKE ALL ON FUNCTION public.safebm_checkout_wallet(uuid,uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.safebm_checkout_wallet(uuid,uuid[]) TO authenticated;