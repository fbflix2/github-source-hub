-- Full Pix refunds are distinct from wallet credits and remain held until provider confirmation.
CREATE SCHEMA IF NOT EXISTS order_refund_private;
REVOKE ALL ON SCHEMA order_refund_private FROM PUBLIC,anon,authenticated;
CREATE TABLE order_refund_private.refunds(
 order_id uuid PRIMARY KEY, payment_id uuid UNIQUE NOT NULL, correlation_id text UNIQUE NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0), requested_by uuid NOT NULL,
 status text NOT NULL CHECK(status IN ('reserved','processing','unknown','confirmed','failed')),
 refund_end_to_end text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 notice_status text NOT NULL DEFAULT 'pending' CHECK(notice_status IN ('pending','sending','sent','failed','unknown','skipped')),
 receipt_path text, notice_provider_id text
);
ALTER TABLE order_refund_private.refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_refund_private.refunds FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA order_refund_private TO service_role;
GRANT SELECT,INSERT,UPDATE ON order_refund_private.refunds TO service_role;

CREATE OR REPLACE FUNCTION public.openpix_order_refund_context(p_order uuid,p_admin uuid,p_reserve boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE o public.orders%rowtype; p public.payments%rowtype; client public.profiles%rowtype; r order_refund_private.refunds%rowtype; n integer; wallet_net numeric; cid text;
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
 END IF;
 RETURN jsonb_build_object('order_id',o.id,'code',o.code,'user_id',o.user_id,'payment_id',p.id,'charge_id',p.gateway_reference,'amount_cents',(o.total*100)::bigint,'correlation_id',cid,'status',coalesce(r.status,'not_started'),'notice_status',coalesce(r.notice_status,'pending'),'refund_end_to_end',r.refund_end_to_end,'client_name',client.full_name,'phone',client.phone,'receipt_path',r.receipt_path);
END $fn$;
REVOKE ALL ON FUNCTION public.openpix_order_refund_context(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_order_refund_context(uuid,uuid,boolean) TO service_role;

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
  UPDATE public.payments SET status='refunded',updated_at=now(),metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('openpix_refund_correlation_id',p_correlation,'openpix_refund_end_to_end',p_end_to_end,'openpix_refund_status','CONFIRMED') WHERE id=r.payment_id;
  UPDATE public.orders SET status='refunded',updated_at=now() WHERE id=p_order;
 END IF;
END $fn$;
REVOKE ALL ON FUNCTION public.openpix_order_refund_result(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_order_refund_result(uuid,text,text,text) TO service_role;

-- Pending refunds cannot be reopened or refunded to wallet by an operator.
CREATE OR REPLACE FUNCTION order_refund_private.guard_pending_order() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 IF OLD.status='refund_pending' AND NEW.status IS DISTINCT FROM OLD.status AND auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Devolução Pix pendente: consulte a OpenPix antes de alterar o pedido';END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER guard_openpix_refund_pending BEFORE UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION order_refund_private.guard_pending_order();

CREATE OR REPLACE FUNCTION public.openpix_refund_notice_claim(p_order uuid,p_receipt text)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $fn$
BEGIN
 UPDATE order_refund_private.refunds SET notice_status='sending',receipt_path=p_receipt,updated_at=now()
 WHERE order_id=p_order AND status='confirmed' AND notice_status='pending';
 RETURN FOUND;
END $fn$;
REVOKE ALL ON FUNCTION public.openpix_refund_notice_claim(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_refund_notice_claim(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.openpix_refund_notice_finish(p_order uuid,p_notice_status text,p_provider_id text)
RETURNS void LANGUAGE sql SET search_path='' AS $fn$
 UPDATE order_refund_private.refunds SET notice_status=p_notice_status,notice_provider_id=p_provider_id,updated_at=now()
 WHERE order_id=p_order AND status='confirmed' AND notice_status='sending' AND p_notice_status IN ('sent','failed','unknown','skipped')
$fn$;
REVOKE ALL ON FUNCTION public.openpix_refund_notice_finish(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_refund_notice_finish(uuid,text,text) TO service_role;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
 VALUES('fbflix-refund-receipts','fbflix-refund-receipts',false,5242880,ARRAY['application/pdf']) ON CONFLICT(id) DO NOTHING;
CREATE POLICY refund_receipts_private ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated,anon USING (bucket_id <> 'fbflix-refund-receipts') WITH CHECK (bucket_id <> 'fbflix-refund-receipts');
NOTIFY pgrst,'reload schema';

-- A scoped secret authorizes only polling existing refund rows. No external
-- refund can be initiated by the scheduler.
CREATE TABLE order_refund_private.poll_secret(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),secret text NOT NULL);
ALTER TABLE order_refund_private.poll_secret ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON order_refund_private.poll_secret FROM PUBLIC,anon,authenticated;
GRANT SELECT ON order_refund_private.poll_secret TO service_role;
INSERT INTO order_refund_private.poll_secret(singleton,secret) VALUES(true,replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''));
CREATE OR REPLACE FUNCTION public.openpix_refund_poll_authorize(p_secret text,p_order uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path='' AS $fn$
 SELECT r.requested_by FROM order_refund_private.refunds r
 WHERE r.order_id=p_order AND r.created_at>now()-interval '7 days'
 AND (r.status IN ('reserved','processing','unknown') OR (r.status='confirmed' AND r.notice_status='pending'))
 AND EXISTS(SELECT 1 FROM order_refund_private.poll_secret s WHERE s.singleton AND s.secret=p_secret)
$fn$;
REVOKE ALL ON FUNCTION public.openpix_refund_poll_authorize(text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.openpix_refund_poll_authorize(text,uuid) TO service_role;
CREATE OR REPLACE FUNCTION order_refund_private.schedule_checks() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r record; poll_key text;
BEGIN
 SELECT secret INTO poll_key FROM order_refund_private.poll_secret WHERE singleton;
 FOR r IN SELECT order_id FROM order_refund_private.refunds WHERE created_at>now()-interval '7 days'
 AND (status IN ('reserved','processing','unknown') OR (status='confirmed' AND notice_status='pending')) ORDER BY updated_at LIMIT 5
 LOOP
  PERFORM net.http_post(url:='https://mxnlerkeygfvdnznoxld.supabase.co/functions/v1/openpix-order-refund',headers:=jsonb_build_object('Content-Type','application/json','X-Refund-Cron-Key',poll_key),body:=jsonb_build_object('mode','check','order_id',r.order_id),timeout_milliseconds:=30000);
 END LOOP;
END $fn$;
REVOKE ALL ON FUNCTION order_refund_private.schedule_checks() FROM PUBLIC,anon,authenticated;
SELECT cron.schedule('fbflix-openpix-refund-reconcile','*/5 * * * *','SELECT order_refund_private.schedule_checks()');
