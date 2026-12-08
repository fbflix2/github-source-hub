DO $$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_debit_once(uuid,timestamptz)'::regprocedure) INTO s;
IF position('safebm_price_notice_20261208' in s)=0 THEN
s:=replace(s,'IF v.subscription_price IS NULL', 'IF EXISTS(SELECT 1 FROM public.safebm_price_notice_20261208 WHERE user_id=v.user_id AND acknowledged_at IS NULL) OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status IN (''pending'',''paid'')) THEN RETURN ''skip''; END IF; IF v.subscription_price IS NULL');
IF position('safebm_price_notice_20261208' in s)=0 THEN RAISE EXCEPTION 'wallet guard mismatch'; END IF; EXECUTE s; END IF;
SELECT pg_get_functiondef('public.safebm_claim_card(uuid,timestamptz)'::regprocedure) INTO s;
IF position('safebm_price_notice_20261208' in s)=0 THEN
s:=replace(s,'INSERT INTO public.safebm_card_cycles', 'IF EXISTS(SELECT 1 FROM public.safebm_price_notice_20261208 WHERE user_id=v.user_id AND acknowledged_at IS NULL) OR EXISTS(SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status IN (''pending'',''paid'')) THEN RETURN false; END IF; INSERT INTO public.safebm_card_cycles');
IF position('safebm_price_notice_20261208' in s)=0 THEN RAISE EXCEPTION 'card guard mismatch'; END IF; EXECUTE s; END IF;
END $$;