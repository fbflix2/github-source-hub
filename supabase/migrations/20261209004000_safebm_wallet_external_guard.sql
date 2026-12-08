DO $migration$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.safebm_checkout_wallet(uuid,uuid[])'::regprocedure) INTO s;
IF position('public.safebm_external_orders' in s)=0 THEN
s:=replace(s,'metadata->>''order_id''=p_order::text','(order_id=p_order OR metadata->>''order_id''=p_order::text)');
s:=replace(s,'IF o.status NOT IN (''processing'',''pending'') OR EXISTS','IF o.status NOT IN (''processing'',''pending'') OR EXISTS(SELECT 1 FROM public.safebm_external_orders WHERE order_id=p_order) OR EXISTS');
IF position('public.safebm_external_orders' in s)=0 OR position('order_id=p_order OR metadata' in s)=0 THEN RAISE EXCEPTION 'Checkout guard mismatch'; END IF;
EXECUTE s;
END IF;
END $migration$;