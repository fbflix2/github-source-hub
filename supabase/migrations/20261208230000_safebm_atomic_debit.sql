CREATE OR REPLACE FUNCTION public.safebm_debit_once(p_vault uuid,p_due timestamptz) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE v public.safe_bm_vaults%ROWTYPE; b numeric; n numeric; BEGIN
SELECT * INTO v FROM public.safe_bm_vaults WHERE id=p_vault FOR UPDATE;
IF NOT FOUND OR v.next_billing_at IS DISTINCT FROM p_due OR v.next_billing_at>now() OR NOT v.auto_renew OR v.status NOT IN ('active','suspended','pending') OR v.billing_status='renewing' OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status='paid') THEN RETURN 'skip'; END IF;
IF v.subscription_price IS NULL OR v.subscription_price<=0 THEN RETURN 'skip'; END IF;
SELECT balance INTO b FROM public.profiles WHERE user_id=v.user_id FOR UPDATE;
IF NOT FOUND THEN RETURN 'skip'; END IF;
IF coalesce(b,0)<v.subscription_price THEN RETURN 'insufficient'; END IF;
n:=b-v.subscription_price;
UPDATE public.profiles SET balance=n WHERE user_id=v.user_id;
INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id) VALUES(v.user_id,'purchase','Renovação Safe BM: '||coalesce(v.bm_name,''),-v.subscription_price,n,v.id::text);
UPDATE public.safe_bm_vaults SET last_billing_at=now(),next_billing_at=greatest(now(),v.next_billing_at)+interval '1 month',billing_status='paid',status='active',grace_notifications='{}'::jsonb WHERE id=v.id;
RETURN 'paid'; END; $$;
REVOKE ALL ON FUNCTION public.safebm_debit_once(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_debit_once(uuid,timestamptz) TO service_role;