CREATE TABLE IF NOT EXISTS public.safebm_external_orders (
 order_id uuid PRIMARY KEY REFERENCES public.orders(id),user_id uuid NOT NULL,item_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('purchase','renewal')),quantity integer NOT NULL CHECK(quantity>0),
 expected_amount numeric NOT NULL,renewal_ids uuid[] NOT NULL DEFAULT '{}',
 state text NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','completed')),payment_id uuid UNIQUE,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.safebm_external_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_external_orders FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.safebm_external_orders TO service_role;
DO $$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_prepare_external(uuid,uuid,numeric,uuid[])'::regprocedure) INTO s;
IF position('safebm_external_orders' in s)=0 THEN
s:=replace(s,'RETURN ''purchase'';', 'INSERT INTO public.safebm_external_orders(order_id,user_id,item_id,kind,quantity,expected_amount) VALUES(p_order,p_user,it.id,''purchase'',n,p_amount); RETURN ''purchase'';');
s:=replace(s,'RETURN ''renewal'';', 'INSERT INTO public.safebm_external_orders(order_id,user_id,item_id,kind,quantity,expected_amount,renewal_ids) VALUES(p_order,p_user,it.id,''renewal'',n,p_amount,p_renewals); RETURN ''renewal'';');
IF position('safebm_external_orders' in s)=0 THEN RAISE EXCEPTION 'prepare snapshot mismatch'; END IF;
EXECUTE s; END IF; END $$;
CREATE OR REPLACE FUNCTION public.safebm_complete_external(p_payment uuid,p_gateway text,p_amount numeric,p_reference text) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE pay public.payments%ROWTYPE; o public.orders%ROWTYPE; s public.safebm_external_orders%ROWTYPE; it public.order_items%ROWTYPE; v public.safe_bm_vaults%ROWTYPE; ids uuid[]; cname text; bal numeric; BEGIN
SELECT * INTO pay FROM public.payments WHERE id=p_payment;
IF NOT FOUND OR pay.order_id IS NULL THEN RETURN 'other'; END IF;
SELECT * INTO o FROM public.orders WHERE id=pay.order_id FOR UPDATE;
SELECT * INTO s FROM public.safebm_external_orders WHERE order_id=pay.order_id FOR UPDATE;
IF NOT FOUND THEN
IF EXISTS(SELECT 1 FROM public.order_items WHERE order_id=pay.order_id AND (product_id='e5118c63-ed52-4f4e-8983-f44c1ba0d17b' OR name='Renovação Safe BM')) THEN RETURN 'review'; END IF;
RETURN 'other'; END IF;
IF s.state='completed' THEN RETURN CASE WHEN s.payment_id=p_payment THEN 'completed' ELSE 'review' END; END IF;
SELECT * INTO pay FROM public.payments WHERE id=p_payment FOR UPDATE;
IF NOT FOUND OR pay.user_id IS DISTINCT FROM s.user_id OR o.user_id IS DISTINCT FROM s.user_id OR pay.order_id IS DISTINCT FROM s.order_id OR pay.gateway IS DISTINCT FROM p_gateway OR pay.amount IS DISTINCT FROM s.expected_amount OR p_amount IS DISTINCT FROM s.expected_amount OR p_reference IS NULL OR p_reference='' OR (pay.gateway_reference IS NOT NULL AND pay.gateway_reference<>p_reference) OR pay.status NOT IN ('pending','completed') OR o.status IN ('cancelled','refunded') THEN RETURN 'review'; END IF;
IF (SELECT count(*) FROM public.order_items WHERE order_id=s.order_id)<>1 THEN RETURN 'review'; END IF;
SELECT * INTO it FROM public.order_items WHERE id=s.item_id AND order_id=s.order_id FOR UPDATE;
IF NOT FOUND THEN RETURN 'review'; END IF;
IF s.kind='purchase' THEN
IF it.product_id IS DISTINCT FROM 'e5118c63-ed52-4f4e-8983-f44c1ba0d17b'::uuid OR it.quantity IS DISTINCT FROM s.quantity OR it.price IS DISTINCT FROM 39.90::numeric THEN RETURN 'review'; END IF;
ELSE
SELECT array_agg(DISTINCT vault_id ORDER BY vault_id) INTO ids FROM public.safe_bm_renewals WHERE id=ANY(s.renewal_ids) AND order_id=s.order_id AND user_id=s.user_id AND status='pending' AND amount=39.90;
IF coalesce(cardinality(ids),0)<>s.quantity THEN RETURN 'review'; END IF;
FOR v IN SELECT * FROM public.safe_bm_vaults WHERE id=ANY(ids) ORDER BY id FOR UPDATE LOOP
IF v.user_id IS DISTINCT FROM s.user_id OR EXISTS(SELECT 1 FROM public.safebm_card_cycles WHERE vault_id=v.id AND due_at=v.next_billing_at) THEN RETURN 'review'; END IF;
END LOOP;
END IF;
SELECT full_name,balance INTO cname,bal FROM public.profiles WHERE user_id=s.user_id;
IF NOT FOUND THEN RETURN 'review'; END IF;
UPDATE public.payments SET status='completed',gateway_reference=p_reference WHERE id=p_payment;
UPDATE public.safebm_external_orders SET state='completed',payment_id=p_payment WHERE order_id=s.order_id;
IF s.kind='purchase' THEN
INSERT INTO public.safe_bm_vaults(user_id,client_name,bm_name,bm_link,status,subscription_price,billing_status,auto_renew,purchase_date) SELECT s.user_id,cname,'BM '||i,'https://business.facebook.com','active',39.90,'paid',true,now() FROM generate_series(1,s.quantity) i;
ELSE
UPDATE public.safe_bm_renewals SET status='paid',paid_at=now() WHERE id=ANY(s.renewal_ids) AND status='pending';
UPDATE public.safe_bm_vaults SET billing_status='renewing' WHERE id=ANY(ids);
END IF;
UPDATE public.order_items SET delivery_data=jsonb_build_object('type','safe_bm','fulfilled',true,'count',s.quantity) WHERE id=s.item_id;
UPDATE public.orders SET status='completed',subtotal=s.expected_amount,total=s.expected_amount,discount=0,coupon_code=NULL WHERE id=s.order_id;
INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id) VALUES(s.user_id,'debit','Compra SafeBM via '||p_gateway,-s.expected_amount,coalesce(bal,0),s.order_id::text);
RETURN 'completed'; END; $$;
REVOKE ALL ON FUNCTION public.safebm_complete_external(uuid,text,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_complete_external(uuid,text,numeric,text) TO service_role;
CREATE OR REPLACE FUNCTION public.process_safe_bm_renewals() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$ BEGIN
-- SafeBM wallet and verified external payment functions update renewal and vault together.
RETURN NEW;
END; $$;
CREATE OR REPLACE FUNCTION public.safebm_guard_order_complete() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$ BEGIN
IF current_user IN ('authenticated','anon') AND NEW.status='completed' AND OLD.status IS DISTINCT FROM 'completed' AND NOT public.is_staff(auth.uid()) AND EXISTS(SELECT 1 FROM public.order_items WHERE order_id=NEW.id AND (product_id='e5118c63-ed52-4f4e-8983-f44c1ba0d17b' OR name='Renovação Safe BM')) THEN RAISE EXCEPTION 'A confirmação de SafeBM deve ocorrer pelo servidor'; END IF; RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS safebm_guard_order_complete ON public.orders;
CREATE TRIGGER safebm_guard_order_complete BEFORE UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION public.safebm_guard_order_complete();