DO $migration$ DECLARE s text; BEGIN
SELECT pg_get_functiondef('public.fulfill_order_item(uuid,uuid)'::regprocedure) INTO s;
IF position('FBFLIX_FULFILL_GUARD' in s)=0 THEN
s:=replace(s,'  -- Get current product info', $guard$  -- FBFLIX_FULFILL_GUARD
  PERFORM 1 FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id
    WHERE oi.id=p_order_item_id AND oi.product_id=p_product_id
    AND (coalesce(auth.role(),'')='service_role' OR public.is_staff(auth.uid()) OR (auth.uid() IS NOT NULL AND o.user_id=auth.uid() AND o.status='completed'))
    FOR UPDATE OF oi;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Pedido ou item não autorizado'); END IF;
  SELECT count(*) INTO v_linked_count FROM public.stock_items WHERE order_item_id=p_order_item_id AND parent_id IS NULL AND deleted_at IS NULL;
  IF v_linked_count>0 THEN RETURN jsonb_build_object('success',true,'linked_count',v_linked_count,'already_fulfilled',true); END IF;
  v_linked_count:=0;
  -- Get current product info$guard$);
IF position('FBFLIX_FULFILL_GUARD' in s)=0 THEN RAISE EXCEPTION 'fulfillment guard mismatch'; END IF;
EXECUTE s; END IF;
END $migration$;
REVOKE EXECUTE ON FUNCTION public.fulfill_order_item(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fulfill_order_item(uuid,uuid) TO authenticated,service_role;