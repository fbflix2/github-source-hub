-- One service-owned transactional notice per verified page delivery.
CREATE SCHEMA IF NOT EXISTS page_delivery_private;
REVOKE ALL ON SCHEMA page_delivery_private FROM PUBLIC,anon,authenticated;
CREATE TABLE page_delivery_private.attempts(
 request_id uuid PRIMARY KEY,
 log_id uuid UNIQUE,
 status text NOT NULL CHECK(status IN ('pending','sent','failed','unknown','skipped')),
 created_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz
);
ALTER TABLE page_delivery_private.attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON page_delivery_private.attempts FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA page_delivery_private TO service_role;
GRANT SELECT,INSERT,UPDATE ON page_delivery_private.attempts TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_page_and_claim_notice(p_request uuid,p_operator uuid,p_page_name text)
RETURNS jsonb LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE r public.page_requests%rowtype; item public.order_items%rowtype; o public.orders%rowtype;
 client public.profiles%rowtype; attempt page_delivery_private.attempts%rowtype;
 page_name text; phone text; name text; links text; message text; log_id uuid; v_confirmed_at timestamptz:=now();
BEGIN
 IF p_operator IS NULL OR NOT public.is_staff(p_operator) OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=p_operator AND p.status='active') THEN
   RAISE EXCEPTION 'Operador não autorizado' USING ERRCODE='42501';
 END IF;
 page_name:=btrim(regexp_replace(coalesce(p_page_name,''),'[[:cntrl:]]',' ','g'));
 IF length(page_name) NOT BETWEEN 1 AND 200 THEN RAISE EXCEPTION 'Informe o nome da página enviada'; END IF;
 SELECT * INTO r FROM public.page_requests WHERE id=p_request FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Solicitação não encontrada'; END IF;
 SELECT * INTO attempt FROM page_delivery_private.attempts WHERE request_id=p_request;
 IF FOUND THEN RETURN jsonb_build_object('confirmed',true,'claimed',false,'notice_status',attempt.status); END IF;
 IF r.status<>'pending' THEN RAISE EXCEPTION 'Solicitação já processada; confira o histórico'; END IF;
 SELECT * INTO item FROM public.order_items WHERE id=r.order_item_id FOR UPDATE;
 IF NOT FOUND OR item.quantity IS DISTINCT FROM r.quantity THEN RAISE EXCEPTION 'Item inconsistente'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=item.order_id FOR SHARE;
 IF NOT FOUND OR o.user_id IS DISTINCT FROM r.user_id OR o.code IS DISTINCT FROM r.order_code OR o.status<>'completed'
   OR NOT public.asset_order_payment_proof(o.id) OR NOT EXISTS(SELECT 1 FROM public.products WHERE id=item.product_id AND icon_type='page') THEN
   RAISE EXCEPTION 'Não foi possível validar a compra da página'; END IF;
 SELECT * INTO client FROM public.profiles WHERE user_id=r.user_id FOR SHARE;
 IF NOT FOUND OR client.status<>'active' THEN RAISE EXCEPTION 'Cadastro do comprador indisponível'; END IF;
 UPDATE public.order_items SET delivery_data=coalesce(item.delivery_data,'{}'::jsonb)||jsonb_build_object('pageConfirmedAt',v_confirmed_at,'pageName',page_name)
  WHERE id=item.id;
 UPDATE public.page_requests SET status='confirmed',confirmed_at=v_confirmed_at,confirmed_by=p_operator,updated_at=now() WHERE id=r.id;
 -- Reseller and invalid contact exclusions are deliberate; confirmation itself succeeds.
 phone:=regexp_replace(coalesce(client.phone,''),'[^0-9]','','g');
 IF btrim(coalesce(client.phone,'')) NOT LIKE '+%' AND length(phone) IN (10,11) THEN phone:='55'||phone; END IF;
 IF client.reseller_id IS NOT NULL OR phone !~ '^[1-9][0-9]{9,14}$' THEN
  INSERT INTO page_delivery_private.attempts(request_id,status,completed_at) VALUES(r.id,'skipped',now());
  RETURN jsonb_build_object('confirmed',true,'claimed',false,'notice_status','skipped');
 END IF;
 name:=split_part(btrim(coalesce(client.full_name,'')),' ',1);
 IF name !~ '^[[:alpha:]]{2,35}$' THEN name:='cliente';END IF;
 -- Never produce arbitrary outbound text/links from the request or browser.
 SELECT string_agg('• '||left(l,500),E'\n' ORDER BY ord) INTO links
 FROM unnest(coalesce(r.profile_links,ARRAY[]::text[])) WITH ORDINALITY t(l,ord)
 WHERE l ~* '^https?://([a-z0-9-]+\.)?facebook\.com/[^[:space:][:cntrl:]]+$';
 message:='Olá, '||name||'! 👋'||E'\n\nAcabamos de enviar sua página para o perfil:\n'||coalesce(links,'informado no pedido')||
   E'\n\n📄 *Página enviada:* '||page_name||E'\n🧾 *Pedido:* '||o.code||E'\n\nQualquer dúvida é só chamar por aqui. Obrigado pela preferência! 🚀';
 log_id:=gen_random_uuid();
 -- 'pending' is intentionally not the existing scheduled queue status 'queued'.
 INSERT INTO public.whatsapp_logs(id,user_id,phone,message_sent,status,event_key,metadata,message_type)
 VALUES(log_id,r.user_id,phone,message,'pending','page_delivered',jsonb_build_object('page_request_id',r.id,'order_item_id',item.id,'order_code',o.code,'page_name',page_name),'text');
 INSERT INTO page_delivery_private.attempts(request_id,log_id,status) VALUES(r.id,log_id,'pending');
 RETURN jsonb_build_object('confirmed',true,'claimed',true,'notice_status','pending','log_id',log_id,'phone',phone,'message',message);
END $fn$;
REVOKE ALL ON FUNCTION public.confirm_page_and_claim_notice(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_page_and_claim_notice(uuid,uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.finish_page_delivery_notice(p_request uuid,p_status text,p_provider_id text)
RETURNS void LANGUAGE plpgsql SET search_path='' AS $fn$
DECLARE lid uuid;
BEGIN
 IF p_status NOT IN ('sent','failed','unknown') THEN RAISE EXCEPTION 'Status inválido';END IF;
 UPDATE page_delivery_private.attempts SET status=p_status,completed_at=now() WHERE request_id=p_request AND status='pending' RETURNING log_id INTO lid;
 IF lid IS NULL THEN RETURN; END IF;
 UPDATE public.whatsapp_logs SET status=p_status,wapi_message_id=p_provider_id,updated_at=now(),error_message=CASE WHEN p_status='sent' THEN NULL WHEN p_status='unknown' THEN 'Envio não confirmado; não repetir automaticamente' ELSE 'Provedor recusou o aviso' END WHERE id=lid;
END $fn$;
REVOKE ALL ON FUNCTION public.finish_page_delivery_notice(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_page_delivery_notice(uuid,text,text) TO service_role;
NOTIFY pgrst,'reload schema';
