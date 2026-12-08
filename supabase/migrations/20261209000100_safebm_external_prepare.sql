CREATE OR REPLACE FUNCTION public.safebm_prepare_external(p_user uuid,p_order uuid,p_amount numeric,p_renewals uuid[] DEFAULT '{}'::uuid[]) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE o public.orders%ROWTYPE; it public.order_items%ROWTYPE; n integer; ids uuid[]; v public.safe_bm_vaults%ROWTYPE; r public.safe_bm_renewals%ROWTYPE; BEGIN
SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
IF NOT FOUND OR o.user_id IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'Pedido inválido'; END IF;
IF NOT EXISTS(SELECT 1 FROM public.order_items WHERE order_id=p_order AND (product_id='e5118c63-ed52-4f4e-8983-f44c1ba0d17b' OR name='Renovação Safe BM')) THEN RETURN 'other'; END IF;
IF o.status NOT IN ('processing','pending') OR o.reseller_id IS NOT NULL OR EXISTS(SELECT 1 FROM public.payments WHERE order_id=p_order AND status IN ('pending','completed')) OR EXISTS(SELECT 1 FROM public.safebm_wallet_checkout_receipts WHERE order_id=p_order) THEN RAISE EXCEPTION 'Pedido SafeBM indisponível'; END IF;
IF (SELECT count(*) FROM public.order_items WHERE order_id=p_order)<>1 THEN RAISE EXCEPTION 'Finalize o SafeBM separadamente'; END IF;
SELECT * INTO it FROM public.order_items WHERE order_id=p_order FOR UPDATE;
IF it.product_id='e5118c63-ed52-4f4e-8983-f44c1ba0d17b' THEN
n:=it.quantity; IF n IS NULL OR n<1 OR n>100 OR p_amount IS DISTINCT FROM n*39.90 OR it.price IS DISTINCT FROM 39.90::numeric OR o.total IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'Valor SafeBM inválido'; END IF;
RETURN 'purchase';
END IF;
n:=coalesce(cardinality(p_renewals),0);
IF n<1 OR n>100 OR p_amount IS DISTINCT FROM n*39.90 OR o.total IS DISTINCT FROM p_amount OR it.price*it.quantity IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'Valor da renovação inválido'; END IF;
SELECT array_agg(DISTINCT vault_id ORDER BY vault_id) INTO ids FROM public.safe_bm_renewals WHERE id=ANY(p_renewals) AND user_id=p_user AND status='pending';
IF coalesce(cardinality(ids),0)<>n THEN RAISE EXCEPTION 'Renovações inválidas'; END IF;
FOR v IN SELECT * FROM public.safe_bm_vaults WHERE id=ANY(ids) ORDER BY id FOR UPDATE LOOP
IF v.user_id IS DISTINCT FROM p_user OR v.subscription_price IS DISTINCT FROM 39.90::numeric OR v.status NOT IN ('active','suspended') OR v.billing_status='renewing' OR v.next_billing_at IS NULL OR v.next_billing_at>now()+interval '7 days' OR EXISTS(SELECT 1 FROM public.safebm_card_cycles WHERE vault_id=v.id AND due_at=v.next_billing_at) THEN RAISE EXCEPTION 'Renovação indisponível'; END IF;
END LOOP;
FOR r IN SELECT * FROM public.safe_bm_renewals WHERE id=ANY(p_renewals) ORDER BY id FOR UPDATE LOOP
IF r.user_id IS DISTINCT FROM p_user OR r.status<>'pending' OR r.amount IS DISTINCT FROM 39.90::numeric OR r.paid_at IS NOT NULL OR (r.order_id IS NOT NULL AND r.order_id<>p_order) THEN RAISE EXCEPTION 'Renovação indisponível'; END IF;
END LOOP;
UPDATE public.safe_bm_renewals SET order_id=p_order WHERE id=ANY(p_renewals);
RETURN 'renewal'; END; $$;
REVOKE ALL ON FUNCTION public.safebm_prepare_external(uuid,uuid,numeric,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_prepare_external(uuid,uuid,numeric,uuid[]) TO service_role;