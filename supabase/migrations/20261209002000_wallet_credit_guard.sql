CREATE OR REPLACE FUNCTION public.guard_client_wallet_credit() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
IF TG_OP='INSERT' THEN
IF coalesce(NEW.balance,0)<>0 OR coalesce(NEW.fbx_balance,0)<>0 OR NEW.stripe_customer_id IS NOT NULL OR coalesce(NEW.card_payment_enabled,false) OR coalesce(NEW.is_api_authorized,false) OR NEW.proxy_fixed_price IS NOT NULL OR coalesce(NEW.proxy_price_multiplier,1)<>1 THEN RAISE EXCEPTION 'Campos financeiros e de autorização são gerenciados pelo servidor' USING ERRCODE='42501'; END IF;
ELSE
IF coalesce(NEW.balance,0)>coalesce(OLD.balance,0) OR coalesce(NEW.fbx_balance,0)>coalesce(OLD.fbx_balance,0) OR (NEW.balance IS DISTINCT FROM OLD.balance AND (NEW.balance IS NULL OR NEW.balance<0)) OR (NEW.fbx_balance IS DISTINCT FROM OLD.fbx_balance AND (NEW.fbx_balance IS NULL OR NEW.fbx_balance<0)) OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id OR NEW.card_payment_enabled IS DISTINCT FROM OLD.card_payment_enabled OR NEW.is_api_authorized IS DISTINCT FROM OLD.is_api_authorized OR NEW.proxy_fixed_price IS DISTINCT FROM OLD.proxy_fixed_price OR NEW.proxy_price_multiplier IS DISTINCT FROM OLD.proxy_price_multiplier THEN RAISE EXCEPTION 'Campos financeiros e de autorização são gerenciados pelo servidor' USING ERRCODE='42501'; END IF;
END IF;
RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS guard_client_wallet_credit ON public.profiles;
CREATE TRIGGER guard_client_wallet_credit BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_client_wallet_credit();
DROP POLICY IF EXISTS "Users can insert own payments" ON public.payments;
CREATE POLICY "Users can insert own payments" ON public.payments FOR INSERT TO authenticated WITH CHECK (auth.uid()=user_id AND status='pending' AND amount>0 AND gateway_reference IS NULL AND (order_id IS NULL OR EXISTS(SELECT 1 FROM public.orders o WHERE o.id=payments.order_id AND o.user_id=auth.uid())));
DROP POLICY IF EXISTS "Users can insert own transactions" ON public.wallet_transactions;
CREATE POLICY "Users can insert own transactions" ON public.wallet_transactions FOR INSERT TO authenticated WITH CHECK(auth.uid()=user_id AND amount<=0 AND type IN ('purchase','debit') AND balance_after>=0);