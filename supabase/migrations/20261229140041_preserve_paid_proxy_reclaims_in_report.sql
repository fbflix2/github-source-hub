-- Read-only, admin-only reliable proxy FBFLIX sales reporting; never includes credentials.
CREATE OR REPLACE FUNCTION public.admin_proxyfbflix_sales_report(p_period text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
 v_start timestamptz; v_end timestamptz := ((v_today+1)::timestamp AT TIME ZONE 'America/Sao_Paulo'); v_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Acesso administrativo necessário' USING ERRCODE='42501'; END IF;
 IF public.staff_mfa_required(auth.uid()) AND coalesce(auth.jwt()->>'aal','')<>'aal2' THEN RAISE EXCEPTION 'Confirmação de dois fatores necessária' USING ERRCODE='42501'; END IF;
 IF p_period IS NULL OR p_period NOT IN ('today','7d','30d','90d','all') THEN RAISE EXCEPTION 'Período inválido' USING ERRCODE='22023'; END IF;
 v_start := CASE p_period WHEN 'today' THEN v_today::timestamp AT TIME ZONE 'America/Sao_Paulo' WHEN '7d' THEN (v_today-6)::timestamp AT TIME ZONE 'America/Sao_Paulo' WHEN '30d' THEN (v_today-29)::timestamp AT TIME ZONE 'America/Sao_Paulo' WHEN '90d' THEN (v_today-89)::timestamp AT TIME ZONE 'America/Sao_Paulo' ELSE '-infinity'::timestamptz END;
 WITH qualifying AS (
 SELECT o.id AS order_id,o.created_at,o.user_id,o.total,o.payment_method,i.id AS item_id,i.name,i.quantity,i.price,
  coalesce(i.delivery_data->>'type','') IN ('proxy_renewal','proxy_renewal_migration') AS renewal,
  CASE WHEN lower(array_to_string(p.tags,' '))~'(^|[^a-z])(us|usa|americano)([^a-z]|$)' OR lower(i.name)~'(american[ao]|(^|[^a-z])us([^a-z]|$))' THEN 'US' ELSE 'BR' END AS country,
  (SELECT sum(ii.price*ii.quantity) FROM public.order_items ii WHERE ii.order_id=o.id AND ii.quantity>0 AND ii.price>=0) AS line_total,
  (SELECT min(t.paid_at) FROM (
    SELECT pay.updated_at AS paid_at FROM public.payments pay WHERE pay.order_id=o.id AND pay.user_id=o.user_id AND pay.status='completed' AND pay.amount=o.total AND nullif(pay.gateway_reference,'') IS NOT NULL
    UNION ALL SELECT w.created_at FROM public.wallet_checkout_receipts w WHERE w.order_id=o.id AND w.user_id=o.user_id AND w.amount=o.total
    UNION ALL SELECT w.created_at FROM public.wallet_transactions w WHERE w.reference_id=o.id::text AND w.user_id=o.user_id AND w.type='purchase' AND w.amount=-o.total AND o.payment_method='saldo' AND w.balance_after>=0
    UNION ALL SELECT min(w.created_at) FROM public.wallet_transactions w JOIN public.subscriptions sr ON sr.id::text=w.reference_id AND sr.user_id=o.user_id AND sr.name=i.delivery_data->>'subscription_code' AND sr.type IN ('proxyfbflix','webshare')
     WHERE i.delivery_data->>'type' IN ('proxy_renewal','proxy_renewal_migration') AND w.user_id=o.user_id AND w.type='purchase' AND w.amount=-o.total AND w.balance_after>=0 AND abs(extract(epoch FROM w.created_at-o.created_at))<=120
       AND (SELECT count(DISTINCT oo.id) FROM public.orders oo JOIN public.order_items ix ON oo.id=ix.order_id WHERE oo.user_id=o.user_id AND oo.status IN ('completed','paid','delivered') AND oo.total=o.total AND ix.delivery_data->>'subscription_code'=sr.name AND ix.delivery_data->>'type' IN ('proxy_renewal','proxy_renewal_migration') AND abs(extract(epoch FROM w.created_at-oo.created_at))<=120)=1
     HAVING count(*)=1
  ) t) AS paid_at
 FROM public.orders o JOIN public.order_items i ON i.order_id=o.id LEFT JOIN public.products p ON p.id=i.product_id
 WHERE o.status IN ('completed','paid','delivered') AND o.total>0 AND o.total::text NOT IN('NaN','Infinity','-Infinity')
 AND i.price>0 AND i.quantity>0 AND i.price::text NOT IN('NaN','Infinity','-Infinity')
 AND (
   (coalesce(i.delivery_data->>'type','') NOT IN ('proxy_renewal','proxy_renewal_migration') AND p.icon_type='proxy' AND nullif(p.external_id,'') IS NULL AND NOT EXISTS(SELECT 1 FROM unnest(coalesce(p.tags,ARRAY[]::text[])) t WHERE lower(t)='rotativo'))
   OR
   (i.delivery_data->>'type' IN ('proxy_renewal','proxy_renewal_migration') AND EXISTS (
      SELECT 1 FROM public.subscriptions s WHERE s.name=i.delivery_data->>'subscription_code' AND s.user_id=o.user_id AND s.type IN ('proxyfbflix','webshare') AND (coalesce(s.raw_data->>'security_hold','false')<>'true' OR (s.status='cancelled' AND s.raw_data->>'admin_reclaimed'='true' AND s.raw_data->>'security_hold_reason'='admin_reclaimed_awaiting_provider_revocation'))
   ))
 )
), lines AS (
 SELECT order_id,item_id,name,quantity,renewal,country,paid_at,created_at,
   (total*price*quantity/nullif(line_total,0)) AS revenue
 FROM qualifying WHERE line_total>0 AND total<=line_total
), current_lines AS (SELECT * FROM lines WHERE coalesce(paid_at,created_at)>=v_start AND coalesce(paid_at,created_at)<v_end), paid AS (SELECT * FROM current_lines WHERE paid_at IS NOT NULL),
 per_day AS(SELECT (paid_at AT TIME ZONE 'America/Sao_Paulo')::date AS day, sum(revenue) revenue,sum(quantity) FILTER(WHERE NOT renewal) sales,sum(quantity) FILTER(WHERE renewal) renewals FROM paid GROUP BY 1),
 per_product AS(SELECT name,sum(quantity) AS quantity,sum(revenue) AS revenue FROM paid GROUP BY 1)
 SELECT jsonb_build_object(
  'revenue',coalesce((SELECT round(sum(revenue),2) FROM paid),0),
  'new_units',coalesce((SELECT sum(quantity) FROM paid WHERE NOT renewal),0),
  'sale_orders',coalesce((SELECT count(DISTINCT order_id) FROM paid WHERE NOT renewal),0),
  'renewal_units',coalesce((SELECT sum(quantity) FROM paid WHERE renewal),0),
  'renewal_orders',coalesce((SELECT count(DISTINCT order_id) FROM paid WHERE renewal),0),
  'unverified_orders',coalesce((SELECT count(DISTINCT order_id) FROM current_lines WHERE paid_at IS NULL),0),
  'unverified_revenue',coalesce((SELECT round(sum(revenue),2) FROM current_lines WHERE paid_at IS NULL),0),
  'br_units',coalesce((SELECT sum(quantity) FROM paid WHERE NOT renewal AND country='BR'),0),
  'us_units',coalesce((SELECT sum(quantity) FROM paid WHERE NOT renewal AND country='US'),0),
  'daily',coalesce((SELECT jsonb_agg(jsonb_build_object('date',day,'receita',round(revenue,2),'vendas',coalesce(sales,0),'renovacoes',coalesce(renewals,0)) ORDER BY day) FROM per_day),'[]'::jsonb),
  'products',coalesce((SELECT jsonb_agg(jsonb_build_object('name',name,'qty',quantity,'revenue',round(revenue,2)) ORDER BY revenue DESC) FROM per_product),'[]'::jsonb),
  'start_at',CASE WHEN p_period='all' THEN NULL ELSE v_start END,
  'end_at',v_end,'timezone','America/Sao_Paulo'
 ) INTO v_result;
 RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.admin_proxyfbflix_sales_report(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_proxyfbflix_sales_report(text) TO authenticated;
