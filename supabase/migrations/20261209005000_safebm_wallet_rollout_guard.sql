DO $migration$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_debit_once(uuid,timestamptz)'::regprocedure) INTO s;
IF position('v.status NOT IN (''active'',''suspended'',''pending'')' in s)>0 THEN
s:=replace(s,'v.status NOT IN (''active'',''suspended'',''pending'')','v.status IS DISTINCT FROM ''active'' OR v.bm_link IS NULL OR v.bm_link = ''https://business.facebook.com'' OR v.next_billing_at IS NULL OR v.auto_renew IS DISTINCT FROM true');
s:=replace(s,'v.subscription_price IS NULL OR v.subscription_price<=0','v.subscription_price IS DISTINCT FROM 39.90::numeric');
EXECUTE s;
END IF;
END $migration$;