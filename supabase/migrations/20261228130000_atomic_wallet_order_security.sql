-- Financial authority belongs to authenticated server-side payment/checkout functions.
-- Staged rollout: direct client writes remain compatible until new checkout is published.
-- Server-originated payment quote/binding validation stays active throughout.
CREATE TABLE IF NOT EXISTS public.financial_security_rollout (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  enforce_client_writes boolean NOT NULL DEFAULT false
);
ALTER TABLE public.financial_security_rollout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.financial_security_rollout FROM PUBLIC,anon,authenticated;
GRANT SELECT,UPDATE ON public.financial_security_rollout TO service_role;
INSERT INTO public.financial_security_rollout(singleton,enforce_client_writes)
VALUES(true,false) ON CONFLICT(singleton) DO NOTHING;
CREATE OR REPLACE FUNCTION public.finance_client_guards_enabled()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT COALESCE((SELECT enforce_client_writes FROM public.financial_security_rollout WHERE singleton),true)
$$;
REVOKE ALL ON FUNCTION public.finance_client_guards_enabled() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_client_guards_enabled() TO authenticated,anon,service_role;

CREATE TABLE IF NOT EXISTS public.wallet_checkout_receipts (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id),
  user_id uuid NOT NULL,
  amount numeric NOT NULL CHECK(amount > 0 AND amount < 'Infinity'::numeric),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.wallet_checkout_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wallet_checkout_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.wallet_checkout_receipts TO service_role;

CREATE TABLE IF NOT EXISTS public.checkout_payment_quotes (
  payment_id uuid PRIMARY KEY, order_id uuid NOT NULL, user_id uuid NOT NULL,
  amount numeric NOT NULL, cart_snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.checkout_payment_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.checkout_payment_quotes FROM PUBLIC,anon,authenticated;
GRANT SELECT, INSERT ON public.checkout_payment_quotes TO service_role;

-- Customer self-service never changes suspension or internal department authority.
CREATE OR REPLACE FUNCTION public.guard_profile_security_status()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'active' OR NEW.department IS NOT NULL THEN
      RAISE EXCEPTION 'Status e setor são gerenciados pela equipe' USING ERRCODE='42501';
    END IF;
  ELSE
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.department IS DISTINCT FROM OLD.department THEN
      RAISE EXCEPTION 'Status e setor são gerenciados pela equipe' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_profile_security_status() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_guard_profile_security_status ON public.profiles;
CREATE TRIGGER trg_guard_profile_security_status BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_profile_security_status();

-- Lock the order and validate the amount against the actual catalog, line items and coupon.
-- Server-only: caller identity is obtained by the gateway / atomic wallet function.
CREATE OR REPLACE FUNCTION public.finance_assert_order_total(p_user uuid,p_order uuid,p_amount numeric)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  o public.orders%ROWTYPE;
  p public.profiles%ROWTYPE;
  item public.order_items%ROWTYPE;
  prod public.products%ROWTYPE;
  c public.coupons%ROWTYPE;
  r public.resellers%ROWTYPE;
  subtotal numeric := 0;
  expected numeric;
  allowed_discount numeric := 0;
  reseller_cost numeric := 0;
  n integer := 0;
BEGIN
  IF p_user IS NULL OR p_order IS NULL OR p_amount IS NULL OR p_amount <= 0
     OR p_amount >= 'Infinity'::numeric OR p_amount<>round(p_amount,2) THEN
    RAISE EXCEPTION 'Valor financeiro inválido' USING ERRCODE='22023';
  END IF;
  SELECT * INTO o FROM public.orders WHERE id=p_order AND user_id=p_user FOR UPDATE;
  IF NOT FOUND OR o.status NOT IN ('pending','processing','payment_failed','abandoned') THEN
    RAISE EXCEPTION 'Pedido indisponível' USING ERRCODE='42501';
  END IF;
  SELECT * INTO p FROM public.profiles WHERE user_id=p_user;
  IF NOT FOUND OR p.status<>'active' THEN
    RAISE EXCEPTION 'Cliente indisponível' USING ERRCODE='42501';
  END IF;
  IF to_regprocedure('signup_security.allowed(uuid)') IS NOT NULL THEN
    IF NOT signup_security.allowed(p_user) THEN RAISE EXCEPTION 'Confirme seu WhatsApp' USING ERRCODE='42501'; END IF;
  END IF;

  IF o.reseller_id IS NOT NULL THEN
    SELECT * INTO r FROM public.resellers WHERE id=o.reseller_id;
    IF NOT FOUND OR r.status NOT IN ('active','warning') THEN RAISE EXCEPTION 'Revendedor indisponível'; END IF;
  END IF;

  FOR item IN SELECT * FROM public.order_items WHERE order_id=p_order ORDER BY id FOR UPDATE LOOP
    n := n+1;
    IF item.product_id IS NULL OR item.quantity IS NULL OR item.quantity<1 OR item.quantity>1000
       OR item.price IS NULL OR item.price < 0 OR item.price >= 'Infinity'::numeric THEN
      RAISE EXCEPTION 'Item inválido; recarregue o carrinho';
    END IF;
    IF item.product_id='e5118c63-ed52-4f4e-8983-f44c1ba0d17b'::uuid THEN
      RAISE EXCEPTION 'Finalize o SafeBM separadamente';
    END IF;
    SELECT * INTO prod FROM public.products WHERE id=item.product_id;
    IF NOT FOUND OR prod.available IS NOT TRUE OR prod.price IS NULL OR prod.price<0
       OR prod.price >= 'Infinity'::numeric THEN RAISE EXCEPTION 'Produto indisponível'; END IF;
    IF prod.icon_type IS DISTINCT FROM 'proxy' AND coalesce(prod.stock,0) <
      (SELECT sum(quantity) FROM public.order_items x WHERE x.order_id=p_order AND x.product_id=prod.id) THEN
      RAISE EXCEPTION 'Estoque insuficiente';
    END IF;
    expected := prod.price;
    IF o.reseller_id IS NOT NULL THEN
      SELECT final_price INTO expected FROM public.get_reseller_checkout_prices(r.slug,ARRAY[prod.id])
        WHERE product_id=prod.id AND enabled LIMIT 1;
      IF NOT FOUND OR expected IS NULL THEN RAISE EXCEPTION 'Produto indisponível na revenda'; END IF;
      reseller_cost := reseller_cost + greatest(coalesce(prod.reseller_cost,0),0)*item.quantity;
    ELSIF prod.icon_type='proxy' THEN
      -- Local products use server-managed account pricing; never client-supplied values.
      expected := coalesce(p.proxy_fixed_price,prod.price*coalesce(nullif(p.proxy_price_multiplier,0),1));
    END IF;
    -- Allow the public catalog price or a configured promotion attached to a distinct full-price item.
    IF round(item.price,2) IS DISTINCT FROM round(expected,2) THEN
      IF o.reseller_id IS NOT NULL OR item.quantity<>1 OR NOT EXISTS(
        SELECT 1 FROM public.order_bumps b
        JOIN public.order_items parent ON parent.order_id=p_order AND parent.product_id=b.product_id
        JOIN public.products parent_product ON parent_product.id=parent.product_id
        WHERE b.active AND b.bump_product_id=prod.id AND b.product_id<>prod.id
          AND round(parent.price,2)=round(parent_product.price,2)
          AND round(item.price,2)=round(coalesce(b.fixed_price,prod.price*(1-coalesce(b.discount_percent,0)/100)),2)
          AND (SELECT sum(x.quantity) FROM public.order_items x WHERE x.order_id=p_order AND x.product_id=prod.id)=1
      ) THEN RAISE EXCEPTION 'Preço do carrinho não confirmado'; END IF;
    END IF;
    subtotal:=subtotal+item.price*item.quantity;
  END LOOP;
  IF n=0 OR n>1000 OR subtotal<=0 OR subtotal >= 'Infinity'::numeric THEN RAISE EXCEPTION 'Carrinho inválido'; END IF;
  IF nullif(trim(o.coupon_code),'') IS NOT NULL THEN
    SELECT * INTO c FROM public.coupons WHERE upper(code)=upper(trim(o.coupon_code))
      AND reseller_id IS NOT DISTINCT FROM o.reseller_id AND status='active'
      AND (expires_at IS NULL OR expires_at>now())
      AND (max_uses IS NULL OR coalesce(used_count,0)<max_uses)
      AND (product_id IS NULL OR EXISTS(SELECT 1 FROM public.order_items WHERE order_id=p_order AND product_id=coupons.product_id))
      FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cupom inválido ou expirado'; END IF;
    IF c.discount_type='percent' AND c.discount_value BETWEEN 0 AND 100 THEN
      allowed_discount:=subtotal*c.discount_value/100;
    ELSIF c.discount_type IN ('fixed','value') AND c.discount_value>=0 AND c.discount_value<'Infinity'::numeric THEN
      allowed_discount:=c.discount_value;
    ELSE RAISE EXCEPTION 'Cupom inválido'; END IF;
    allowed_discount:=least(subtotal,allowed_discount);
    IF o.reseller_id IS NOT NULL THEN allowed_discount:=least(allowed_discount,greatest(0,subtotal-reseller_cost)); END IF;
  END IF;
  IF o.discount IS NULL OR o.discount<0 OR o.discount >= 'Infinity'::numeric
     OR o.discount > round(allowed_discount,2) OR round(o.subtotal,2) IS DISTINCT FROM round(subtotal,2)
     OR o.total IS DISTINCT FROM p_amount OR round(subtotal-o.discount,2) IS DISTINCT FROM p_amount
     OR p_amount<reseller_cost THEN RAISE EXCEPTION 'Total do pedido não confirmado'; END IF;
  RETURN p_amount;
END $$;
REVOKE ALL ON FUNCTION public.finance_assert_order_total(uuid,uuid,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_assert_order_total(uuid,uuid,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.finance_debit_wallet_order(p_user uuid,p_order uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid:=p_user; o public.orders%ROWTYPE; receipt public.wallet_checkout_receipts%ROWTYPE; b numeric; cost numeric;
BEGIN
  IF u IS NULL THEN RAISE EXCEPTION 'Login obrigatório'; END IF;
  SELECT * INTO o FROM public.orders WHERE id=p_order AND user_id=u FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido inválido'; END IF;
  SELECT * INTO receipt FROM public.wallet_checkout_receipts WHERE order_id=p_order AND user_id=u;
  IF FOUND THEN
    IF o.status NOT IN ('completed','pending_fulfillment') OR o.total<>receipt.amount THEN RAISE EXCEPTION 'Pedido exige conciliação'; END IF;
    RETURN jsonb_build_object('success',true,'already_paid',true,'amount',receipt.amount);
  END IF;
  IF EXISTS(SELECT 1 FROM public.payments WHERE order_id=p_order AND status IN ('pending','processing','completed','paid','approved')) THEN
    RAISE EXCEPTION 'Há uma cobrança vinculada. Consulte o histórico antes de pagar novamente';
  END IF;
  cost:=public.finance_assert_order_total(u,p_order,o.total);
  SELECT balance INTO b FROM public.profiles WHERE user_id=u AND status='active' FOR UPDATE;
  IF NOT FOUND OR b IS NULL OR b<cost OR b >= 'Infinity'::numeric THEN RAISE EXCEPTION 'Saldo insuficiente'; END IF;
  INSERT INTO public.wallet_checkout_receipts(order_id,user_id,amount) VALUES(p_order,u,cost);
  UPDATE public.profiles SET balance=b-cost WHERE user_id=u;
  INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id)
    VALUES(u,'purchase','Compra #'||o.code,-cost,b-cost,o.id::text);
  IF o.coupon_code IS NOT NULL THEN
    UPDATE public.coupons SET used_count=coalesce(used_count,0)+1
      WHERE upper(code)=upper(trim(o.coupon_code)) AND reseller_id IS NOT DISTINCT FROM o.reseller_id AND status='active';
  END IF;
  UPDATE public.orders SET status='completed',payment_method='saldo' WHERE id=p_order;
  RETURN jsonb_build_object('success',true,'amount',cost,'balance',b-cost);
END $$;
REVOKE ALL ON FUNCTION public.finance_debit_wallet_order(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_debit_wallet_order(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.checkout_wallet_order(p_order uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$ SELECT public.finance_debit_wallet_order(auth.uid(),p_order) $$;
REVOKE ALL ON FUNCTION public.checkout_wallet_order(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.checkout_wallet_order(uuid) TO authenticated;

-- A paid customer can report a delivery failure without changing financial data.
CREATE OR REPLACE FUNCTION public.mark_wallet_delivery_pending(p_order uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.orders o SET status='pending_fulfillment'
  WHERE o.id=p_order AND o.user_id=auth.uid() AND o.status='completed'
    AND EXISTS(SELECT 1 FROM public.wallet_checkout_receipts r WHERE r.order_id=o.id AND r.user_id=o.user_id AND r.amount=o.total);
END $$;
REVOKE ALL ON FUNCTION public.mark_wallet_delivery_pending(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mark_wallet_delivery_pending(uuid) TO authenticated;

-- Customers can create and edit a draft, not mark it paid or change a settled order.
CREATE OR REPLACE FUNCTION public.guard_order_financial_state() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF NOT public.finance_client_guards_enabled() THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR NEW.user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Pedido inválido' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status NOT IN ('processing','pending','abandoned','payment_failed') THEN
      RAISE EXCEPTION 'Confirmação financeira exclusiva do servidor' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.code IS DISTINCT FROM OLD.code
      OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.partner_id IS DISTINCT FROM OLD.partner_id
      OR NEW.reseller_id IS DISTINCT FROM OLD.reseller_id OR NEW.push_notified_at IS DISTINCT FROM OLD.push_notified_at THEN
    RAISE EXCEPTION 'Identidade do pedido imutável' USING ERRCODE='42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status NOT IN ('processing','pending','abandoned','payment_failed') OR
       NEW.status NOT IN ('processing','pending','abandoned','payment_failed') THEN
      RAISE EXCEPTION 'Confirmação financeira exclusiva do servidor' USING ERRCODE='42501'; END IF;
  END IF;
  IF OLD.status IN ('completed','pending_fulfillment','refunded','cancelled')
     OR EXISTS(SELECT 1 FROM public.payments WHERE order_id=OLD.id AND status IN ('pending','processing','completed','paid','approved')) THEN
    IF NEW.subtotal IS DISTINCT FROM OLD.subtotal OR NEW.discount IS DISTINCT FROM OLD.discount OR NEW.total IS DISTINCT FROM OLD.total
       OR NEW.coupon_code IS DISTINCT FROM OLD.coupon_code OR NEW.payment_method IS DISTINCT FROM OLD.payment_method THEN
      RAISE EXCEPTION 'Valores bloqueados após iniciar o pagamento' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_order_financial_state() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_guard_order_financial_state ON public.orders;
CREATE TRIGGER trg_guard_order_financial_state BEFORE INSERT OR UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.guard_order_financial_state();

-- Any newly attached external payment must fund the correct draft order, not merely
-- agree with the client's request. The specialized SafeBM routine retains its own snapshot.
CREATE OR REPLACE FUNCTION public.finance_cart_snapshot(p_order uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
SELECT jsonb_build_object(
  'total',o.total,'subtotal',o.subtotal,'discount',o.discount,'coupon',o.coupon_code,
  'items',COALESCE((SELECT jsonb_agg(jsonb_build_array(i.id,i.product_id,i.quantity,i.price) ORDER BY i.id)
    FROM public.order_items i WHERE i.order_id=o.id),'[]'::jsonb))
FROM public.orders o WHERE o.id=p_order $$;
REVOKE ALL ON FUNCTION public.finance_cart_snapshot(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_cart_snapshot(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_payment_order_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE o public.orders%ROWTYPE; snap public.checkout_payment_quotes%ROWTYPE;
BEGIN
  IF current_user IN ('authenticated','anon') AND NOT public.is_staff(auth.uid()) THEN
    IF NOT public.finance_client_guards_enabled() THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Cobranças são criadas pelo servidor' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' AND OLD.order_id IS NOT NULL AND (NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.amount IS DISTINCT FROM OLD.amount) THEN RAISE EXCEPTION 'Vínculo financeiro imutável'; END IF;
  IF NEW.order_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id AND NEW.amount IS NOT DISTINCT FROM OLD.amount AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    -- Existing payment state changes must still match the order before approval.
    IF NEW.status<>'completed' OR OLD.status='completed' THEN RETURN NEW; END IF;
    SELECT * INTO o FROM public.orders WHERE id=NEW.order_id FOR UPDATE;
    IF NOT FOUND OR o.user_id IS DISTINCT FROM NEW.user_id OR o.total IS DISTINCT FROM NEW.amount OR NEW.amount<=0
       OR NEW.amount >= 'Infinity'::numeric OR o.status IN ('cancelled','refunded') THEN
      RAISE EXCEPTION 'Pagamento e pedido exigem conciliação'; END IF;
    IF EXISTS(SELECT 1 FROM public.safebm_external_orders WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND expected_amount=NEW.amount) THEN RETURN NEW; END IF;
    SELECT * INTO snap FROM public.checkout_payment_quotes WHERE payment_id=NEW.id;
    IF FOUND THEN
      IF snap.order_id IS DISTINCT FROM NEW.order_id OR snap.user_id IS DISTINCT FROM NEW.user_id OR snap.amount IS DISTINCT FROM NEW.amount OR snap.cart_snapshot IS DISTINCT FROM public.finance_cart_snapshot(NEW.order_id) THEN
        RAISE EXCEPTION 'Carrinho alterado após iniciar pagamento'; END IF;
    ELSE
      PERFORM public.finance_assert_order_total(NEW.user_id,NEW.order_id,NEW.amount);
    END IF;
    IF o.coupon_code IS NOT NULL THEN UPDATE public.coupons SET used_count=coalesce(used_count,0)+1 WHERE upper(code)=upper(trim(o.coupon_code)) AND reseller_id IS NOT DISTINCT FROM o.reseller_id; END IF;
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.orders WHERE id=NEW.order_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.payments WHERE order_id=NEW.order_id AND id<>NEW.id AND status IN ('pending','processing','completed','paid','approved')) THEN
    RAISE EXCEPTION 'Já existe pagamento vinculado ao pedido'; END IF;
  IF EXISTS(SELECT 1 FROM public.safebm_external_orders WHERE order_id=NEW.order_id AND user_id=NEW.user_id AND expected_amount=NEW.amount AND state='prepared') THEN RETURN NEW; END IF;
  PERFORM public.finance_assert_order_total(NEW.user_id,NEW.order_id,NEW.amount);
  INSERT INTO public.checkout_payment_quotes(payment_id,order_id,user_id,amount,cart_snapshot)
    VALUES(NEW.id,NEW.order_id,NEW.user_id,NEW.amount,public.finance_cart_snapshot(NEW.order_id))
    ON CONFLICT(payment_id) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_payment_order_binding() FROM PUBLIC;
DROP TRIGGER IF EXISTS trg_guard_payment_order_binding ON public.payments;
CREATE TRIGGER trg_guard_payment_order_binding BEFORE INSERT OR UPDATE OF order_id,user_id,amount,status ON public.payments FOR EACH ROW EXECUTE FUNCTION public.guard_payment_order_binding();

-- Atomic wallet recharge after a server independently confirms the financial gateway.
CREATE OR REPLACE FUNCTION public.finance_credit_verified_recharge(p_payment uuid,p_gateway text,p_amount numeric,p_reference text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pay public.payments%ROWTYPE; p public.profiles%ROWTYPE; r public.resellers%ROWTYPE; b numeric; credits numeric;
BEGIN
  SELECT * INTO pay FROM public.payments WHERE id=p_payment FOR UPDATE;
  IF NOT FOUND OR pay.order_id IS NOT NULL OR pay.gateway IS DISTINCT FROM p_gateway
     OR p_gateway NOT IN ('openpix','mercadopago','stripe') OR pay.amount IS DISTINCT FROM p_amount
     OR p_amount IS NULL OR p_amount<=0 OR p_amount>='Infinity'::numeric
     OR nullif(trim(p_reference),'') IS NULL OR pay.gateway_reference IS DISTINCT FROM p_reference
     OR coalesce(pay.metadata->>'type','wallet_recharge')<>'wallet_recharge' THEN RETURN 'review'; END IF;
  IF pay.status='completed' THEN
    IF EXISTS(SELECT 1 FROM public.wallet_transactions WHERE user_id=pay.user_id AND type='deposit' AND reference_id=pay.id::text AND amount=p_amount) THEN RETURN 'already_completed'; END IF;
    RETURN 'review';
  END IF;
  IF pay.status NOT IN ('pending','processing') OR EXISTS(
    SELECT 1 FROM public.wallet_transactions WHERE reference_id=pay.id::text AND type='deposit'
  ) THEN RETURN 'review'; END IF;
  SELECT * INTO p FROM public.profiles WHERE user_id=pay.user_id AND status='active' FOR UPDATE;
  IF NOT FOUND OR p.balance IS NULL OR p.balance<0 OR p.balance>='Infinity'::numeric THEN RETURN 'review'; END IF;
  IF to_regprocedure('signup_security.allowed(uuid)') IS NOT NULL THEN
    IF NOT signup_security.allowed(pay.user_id) THEN RETURN 'review'; END IF;
  END IF;
  b:=p.balance+p_amount;
  UPDATE public.profiles SET balance=b WHERE user_id=pay.user_id;
  INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id)
    VALUES(pay.user_id,'deposit','Recarga via PIX',p_amount,b,pay.id::text);
  SELECT * INTO r FROM public.resellers WHERE user_id=pay.user_id AND status IN ('active','warning') FOR UPDATE;
  IF FOUND THEN
    credits:=coalesce(r.balance_credits,0)+p_amount;
    UPDATE public.resellers SET balance_credits=credits,updated_at=now() WHERE id=r.id;
    INSERT INTO public.reseller_credit_ledger(reseller_id,type,amount,balance_after,reference_id,description)
      VALUES(r.id,'recharge',p_amount,credits,pay.id,'Recarga convertida em créditos de revenda');
    UPDATE public.profiles SET balance=p.balance WHERE user_id=pay.user_id;
    INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id)
      VALUES(pay.user_id,'debit','Conversão em créditos de revenda',-p_amount,p.balance,pay.id::text);
  END IF;
  UPDATE public.payments SET status='completed' WHERE id=pay.id;
  RETURN 'completed';
END $$;
REVOKE ALL ON FUNCTION public.finance_credit_verified_recharge(uuid,text,numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_credit_verified_recharge(uuid,text,numeric,text) TO service_role;
