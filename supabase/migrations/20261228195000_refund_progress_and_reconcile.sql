-- Do not allow a second submission; reconcile verified provider-side refunds too.
ALTER TABLE order_refund_private.refunds ADD COLUMN IF NOT EXISTS provider_seen boolean;
ALTER TABLE order_refund_private.refunds ADD COLUMN IF NOT EXISTS provider_actual_correlation text;
ALTER TABLE order_refund_private.refunds ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;
ALTER TABLE order_refund_private.refunds ADD COLUMN IF NOT EXISTS provider_http_status integer;
CREATE OR REPLACE FUNCTION public.openpix_order_refund_context(p_order uuid,p_admin uuid,p_reserve boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE o public.orders%rowtype; p public.payments%rowtype; client public.profiles%rowtype; r order_refund_private.refunds%rowtype; n integer; wallet_net numeric; cid text; newly_reserved boolean:=false;
BEGIN
 IF p_admin IS NULL OR NOT public.has_role(p_admin,'admin'::public.app_role) OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=p_admin AND status='active') THEN RAISE EXCEPTION 'Acesso administrativo obrigatório' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order FOR UPDATE;
 IF NOT FOUND OR o.status NOT IN ('completed','refunded','refund_pending') OR o.payment_method<>'pix' OR o.reseller_id IS NOT NULL OR o.total<=0 THEN RAISE EXCEPTION 'Pedido Pix não elegível';END IF;
 SELECT * INTO r FROM order_refund_private.refunds WHERE order_id=o.id;
 SELECT count(*) INTO n FROM public.payments pay WHERE pay.order_id=o.id AND pay.gateway='openpix' AND pay.status IN ('completed','refunded');
 IF n<>1 THEN RAISE EXCEPTION 'É necessária uma cobrança OpenPix individual conciliada';END IF;
 SELECT * INTO p FROM public.payments pay WHERE pay.order_id=o.id AND pay.gateway='openpix' AND pay.status IN ('completed','refunded') FOR UPDATE;
 IF p.user_id IS DISTINCT FROM o.user_id OR p.amount IS DISTINCT FROM o.total OR p.metadata->>'gateway_owner' IS DISTINCT FROM 'fbflix' OR nullif(p.metadata->>'reseller_id','') IS NOT NULL OR p.metadata->>'openpix_status' IS DISTINCT FROM 'COMPLETED' OR p.gateway_reference IS NULL
 THEN RAISE EXCEPTION 'Cobrança ou proprietário não conciliado';END IF;
 SELECT * INTO client FROM public.profiles WHERE user_id=o.user_id FOR SHARE;
 IF NOT FOUND OR client.reseller_id IS NOT NULL THEN RAISE EXCEPTION 'Cliente de revendedor ou indisponível';END IF;
 -- Never combine cash refund with wallet credit for the same order.
 SELECT coalesce(sum(amount),0) INTO wallet_net FROM public.wallet_transactions
 WHERE user_id=o.user_id AND reference_id=o.id::text AND ((type='credit' AND title='Estorno do pedido '||o.code) OR (type='debit' AND title LIKE 'Reversão de crédito de estorno '||o.code||'%'));
 IF wallet_net<>0 THEN RAISE EXCEPTION 'Reverta integralmente o crédito do estorno na carteira antes de devolver pelo Pix';END IF;
 IF p.status='refunded' AND r.status IS DISTINCT FROM 'confirmed' THEN RAISE EXCEPTION 'Pagamento já marcado como reembolsado; concilie na OpenPix antes de repetir';END IF;
 cid:='fbflix-refund-'||p.id::text;
 IF p_reserve AND r.order_id IS NULL THEN
   INSERT INTO order_refund_private.refunds(order_id,payment_id,correlation_id,amount_cents,requested_by,status)
   VALUES(o.id,p.id,cid,(o.total*100)::bigint,p_admin,'reserved') RETURNING * INTO r;
   UPDATE public.orders SET status='refund_pending',updated_at=now() WHERE id=o.id;
   newly_reserved:=true;
 END IF;
 RETURN jsonb_build_object('order_id',o.id,'code',o.code,'user_id',o.user_id,'payment_id',p.id,'charge_id',p.gateway_reference,'amount_cents',(o.total*100)::bigint,'correlation_id',cid,'status',coalesce(r.status,'not_started'),'notice_status',coalesce(r.notice_status,'pending'),'refund_end_to_end',r.refund_end_to_end,'client_name',client.full_name,'phone',client.phone,'receipt_path',r.receipt_path,'newly_reserved',newly_reserved,'provider_seen',r.provider_seen,'provider_correlation',r.provider_actual_correlation,'checked_at',r.last_checked_at,'provider_http_status',r.provider_http_status);
END $fn$;
CREATE OR REPLACE FUNCTION public.openpix_order_refund_result(p_order uuid,p_correlation text,p_status text,p_end_to_end text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE r order_refund_private.refunds%rowtype;
BEGIN
 IF p_status NOT IN ('processing','unknown','confirmed','failed') THEN RAISE EXCEPTION 'Status inválido';END IF;
 SELECT * INTO r FROM order_refund_private.refunds WHERE order_id=p_order AND correlation_id=p_correlation FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reserva de estorno indisponível';END IF;
 IF r.status='confirmed' THEN RETURN;END IF;
 IF p_status='confirmed' AND (p_end_to_end IS NULL OR length(p_end_to_end) NOT BETWEEN 15 AND 100) THEN RAISE EXCEPTION 'Devolução sem identificador confirmado';END IF;
 UPDATE order_refund_private.refunds SET status=p_status,refund_end_to_end=coalesce(p_end_to_end,refund_end_to_end),updated_at=now() WHERE order_id=p_order;
 IF p_status='confirmed' THEN
  UPDATE public.payments SET status='refunded',updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('openpix_refund_correlation_id',coalesce(r.provider_actual_correlation,p_correlation),'openpix_refund_end_to_end',p_end_to_end,'openpix_refund_status','CONFIRMED') WHERE id=r.payment_id;
  UPDATE public.orders SET status='refunded',updated_at=now() WHERE id=p_order;
 END IF;
END $fn$;

CREATE OR REPLACE FUNCTION public.openpix_order_refund_provider_check(p_order uuid,p_seen boolean,p_correlation text DEFAULT NULL,p_http int DEFAULT NULL)
RETURNS void LANGUAGE sql SET search_path='' AS $fn$
 UPDATE order_refund_private.refunds SET provider_seen=p_seen,
 provider_actual_correlation=coalesce(p_correlation,provider_actual_correlation),
 last_checked_at=now(),provider_http_status=coalesce(p_http,provider_http_status)
 WHERE order_id=p_order
$fn$;
REVOKE ALL ON FUNCTION public.openpix_order_refund_provider_check(uuid,boolean,text,int) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_order_refund_provider_check(uuid,boolean,text,int) TO service_role;
NOTIFY pgrst,'reload schema';
