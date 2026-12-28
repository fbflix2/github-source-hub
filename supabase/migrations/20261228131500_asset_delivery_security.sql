
-- Bound customer-side asset mutations to the fields that the UI actually owns.
-- These trigger functions run with caller privileges; legitimate staff/service
-- and trusted server-defined RPCs retain their existing privileges.
CREATE SCHEMA IF NOT EXISTS asset_security;
REVOKE ALL ON SCHEMA asset_security FROM PUBLIC, anon, authenticated;
CREATE TABLE IF NOT EXISTS asset_security.settings(id boolean PRIMARY KEY DEFAULT true CHECK(id), enabled boolean NOT NULL DEFAULT false);
INSERT INTO asset_security.settings(id,enabled) VALUES(true,false) ON CONFLICT(id) DO NOTHING;
REVOKE ALL ON TABLE asset_security.settings FROM PUBLIC,anon,authenticated;
-- Read-only invoker-safe flag exposed via definer helper; customer cannot set it.
CREATE OR REPLACE FUNCTION asset_security.enforced() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT COALESCE((SELECT enabled FROM asset_security.settings WHERE id=true),false) $$;
GRANT USAGE ON SCHEMA asset_security TO authenticated;
GRANT EXECUTE ON FUNCTION asset_security.enforced() TO authenticated;

CREATE OR REPLACE FUNCTION asset_security.guard_stock_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR OLD.order_item_id IS NULL OR OLD.deleted_at IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id JOIN public.profiles p ON p.user_id=o.user_id
    WHERE oi.id=OLD.order_item_id AND o.user_id=auth.uid() AND o.status='completed' AND p.status='active'
  ) THEN RAISE EXCEPTION 'Item não disponível' USING ERRCODE='42501'; END IF;
  IF (to_jsonb(NEW)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','updated_at'])
    OR (NEW.status IS DISTINCT FROM OLD.status AND (OLD.status NOT IN ('vendido','ok','revisado') OR NEW.status NOT IN ('ok','bloqueado')))
  THEN RAISE EXCEPTION 'Alteração de estoque não autorizada' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS asset_guard_stock_update ON public.stock_items;
CREATE TRIGGER asset_guard_stock_update BEFORE UPDATE ON public.stock_items FOR EACH ROW EXECUTE FUNCTION asset_security.guard_stock_update();

CREATE OR REPLACE FUNCTION asset_security.guard_order_item_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE parent public.orders%ROWTYPE; old_data jsonb; new_data jsonb; item_kind text; settled boolean; k text; v jsonb;
        draft_keys text[]:=ARRAY['type','product_variant_id','api_product_id','variant_location','quantity','interval','target_city'];
        safe_customer_keys text[]:=ARRAY['_credentials_accessed_at','pageProfileLinks','allOnOneProfile','pageRequestedAt','pageLinkInvalid','pageLinkInvalidReason','pageReceivedByClient','pageReceivedAt'];
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF NOT asset_security.enforced() THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=auth.uid() AND p.status='active')
     THEN RAISE EXCEPTION 'Sessão indisponível' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.created_at IS DISTINCT FROM OLD.created_at)
     THEN RAISE EXCEPTION 'Vínculo de pedido imutável' USING ERRCODE='42501'; END IF;
  SELECT * INTO parent FROM public.orders WHERE id=NEW.order_id AND user_id=auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido não encontrado' USING ERRCODE='42501'; END IF;
  new_data:=coalesce(NEW.delivery_data,'{}'::jsonb);
  IF jsonb_typeof(new_data)<>'object' OR length(new_data::text)>500000
     THEN RAISE EXCEPTION 'Metadados inválidos'; END IF;
  SELECT icon_type INTO item_kind FROM public.products WHERE id=NEW.product_id;
  settled:=EXISTS(SELECT 1 FROM public.payments p WHERE p.user_id=auth.uid()
      AND (p.order_id=parent.id OR p.metadata->>'order_id'=parent.id::text) AND p.status IN ('pending','completed','approved'));
  IF parent.status IN ('processing','pending','abandoned','payment_failed') AND NOT settled THEN
    IF (new_data-draft_keys) <> '{}'::jsonb OR (new_data ? 'type' AND new_data->>'type' IS DISTINCT FROM 'proxy_contract')
      OR (new_data<>'{}'::jsonb AND item_kind IS DISTINCT FROM 'proxy')
      THEN RAISE EXCEPTION 'Metadados de entrega não autorizados' USING ERRCODE='42501'; END IF;
    IF NEW.quantity IS NULL OR NEW.quantity<1 OR NEW.quantity>100 OR NEW.price<0
      THEN RAISE EXCEPTION 'Item inválido'; END IF;
    IF TG_OP='INSERT' THEN NEW.created_at:=now(); END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN RAISE EXCEPTION 'Pedido não aceita novos itens' USING ERRCODE='42501'; END IF;
  IF parent.status<>'completed' OR (to_jsonb(NEW)-'delivery_data') IS DISTINCT FROM (to_jsonb(OLD)-'delivery_data')
    THEN RAISE EXCEPTION 'Item de pedido imutável' USING ERRCODE='42501'; END IF;
  old_data:=coalesce(OLD.delivery_data,'{}'::jsonb);
  IF jsonb_typeof(old_data)<>'object' OR (new_data-safe_customer_keys) IS DISTINCT FROM (old_data-safe_customer_keys)
    THEN RAISE EXCEPTION 'Dados de entrega protegidos' USING ERRCODE='42501'; END IF;
  -- Credential access can be recorded, never removed or backdated by the client.
  IF new_data->'_credentials_accessed_at' IS DISTINCT FROM old_data->'_credentials_accessed_at' THEN
    IF old_data ? '_credentials_accessed_at' AND old_data->>'_credentials_accessed_at' IS NOT NULL
      THEN new_data:=jsonb_set(new_data,'{_credentials_accessed_at}',old_data->'_credentials_accessed_at',true);
    ELSE new_data:=jsonb_set(new_data,'{_credentials_accessed_at}',to_jsonb(now()),true); END IF;
  END IF;
  FOREACH k IN ARRAY safe_customer_keys LOOP
    IF k<>'_credentials_accessed_at' AND new_data->k IS DISTINCT FROM old_data->k AND item_kind IS DISTINCT FROM 'page'
      THEN RAISE EXCEPTION 'Metadados exclusivos de páginas' USING ERRCODE='42501'; END IF;
  END LOOP;
  IF new_data->'pageProfileLinks' IS DISTINCT FROM old_data->'pageProfileLinks' THEN
    IF jsonb_typeof(new_data->'pageProfileLinks') IS DISTINCT FROM 'array' OR jsonb_array_length(new_data->'pageProfileLinks')>NEW.quantity
       THEN RAISE EXCEPTION 'Lista de páginas inválida'; END IF;
    FOR v IN SELECT value FROM jsonb_array_elements(new_data->'pageProfileLinks') LOOP
      IF jsonb_typeof(v)<>'string' OR length(v #>> '{}')>2000 THEN RAISE EXCEPTION 'Link inválido'; END IF;
    END LOOP;
  END IF;
  IF new_data->'pageLinkInvalid' IS DISTINCT FROM old_data->'pageLinkInvalid' AND new_data->>'pageLinkInvalid' IS DISTINCT FROM 'false'
     THEN RAISE EXCEPTION 'Estado de revisão reservado ao suporte' USING ERRCODE='42501'; END IF;
  IF new_data->'pageLinkInvalidReason' IS DISTINCT FROM old_data->'pageLinkInvalidReason' AND new_data->>'pageLinkInvalidReason' IS NOT NULL
     THEN RAISE EXCEPTION 'Estado de revisão reservado ao suporte' USING ERRCODE='42501'; END IF;
  IF new_data->'pageReceivedByClient' IS DISTINCT FROM old_data->'pageReceivedByClient' AND
     (new_data->>'pageReceivedByClient' IS DISTINCT FROM 'true' OR old_data->>'pageConfirmedAt' IS NULL)
     THEN RAISE EXCEPTION 'Página ainda não confirmada pelo suporte' USING ERRCODE='42501'; END IF;
  IF new_data->'pageRequestedAt' IS DISTINCT FROM old_data->'pageRequestedAt'
     THEN new_data:=jsonb_set(new_data,'{pageRequestedAt}',to_jsonb(now()),true); END IF;
  IF new_data->'pageReceivedAt' IS DISTINCT FROM old_data->'pageReceivedAt' THEN
    IF new_data->>'pageReceivedByClient' IS DISTINCT FROM 'true' OR old_data->>'pageConfirmedAt' IS NULL
       THEN RAISE EXCEPTION 'Recebimento inválido' USING ERRCODE='42501'; END IF;
    new_data:=jsonb_set(new_data,'{pageReceivedAt}',to_jsonb(now()),true);
  END IF;
  IF new_data ? 'allOnOneProfile' AND jsonb_typeof(new_data->'allOnOneProfile') <> 'boolean'
     THEN RAISE EXCEPTION 'Opção de páginas inválida'; END IF;
  NEW.delivery_data:=new_data;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS asset_guard_order_item_write ON public.order_items;
CREATE TRIGGER asset_guard_order_item_write BEFORE INSERT OR UPDATE ON public.order_items FOR EACH ROW EXECUTE FUNCTION asset_security.guard_order_item_write();

CREATE OR REPLACE FUNCTION asset_security.guard_page_request() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE expected_order text; expected_quantity int; expected_name text;
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF NEW.user_id IS DISTINCT FROM auth.uid() OR auth.uid() IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=auth.uid() AND status='active')
    THEN RAISE EXCEPTION 'Solicitação indisponível' USING ERRCODE='42501'; END IF;
  SELECT o.code,oi.quantity,oi.name INTO expected_order,expected_quantity,expected_name
  FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id JOIN public.products pr ON pr.id=oi.product_id
  WHERE oi.id=NEW.order_item_id AND o.user_id=auth.uid() AND o.status='completed' AND pr.icon_type='page';
  IF NOT FOUND OR NEW.order_code IS DISTINCT FROM expected_order OR NEW.quantity IS DISTINCT FROM expected_quantity
    THEN RAISE EXCEPTION 'Páginas vinculadas somente à compra do cliente' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'pending' OR NEW.confirmed_at IS NOT NULL OR NEW.confirmed_by IS NOT NULL
      THEN RAISE EXCEPTION 'Estado de solicitação inválido' USING ERRCODE='42501'; END IF;
    NEW.product_name:=expected_name; NEW.created_at:=now();
  ELSE
    IF (to_jsonb(NEW)-ARRAY['profile_links','all_on_one_profile','status','updated_at'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['profile_links','all_on_one_profile','status','updated_at'])
       THEN RAISE EXCEPTION 'Dados da solicitação protegidos' USING ERRCODE='42501'; END IF;
    IF NOT ((OLD.status IN ('pending','invalid_link') AND NEW.status='pending')
         OR (OLD.status='confirmed' AND NEW.status='completed')
         OR (OLD.status='completed' AND NEW.status='completed'))
      THEN RAISE EXCEPTION 'Estado da solicitação não autorizado' USING ERRCODE='42501'; END IF;
    IF OLD.status IN ('confirmed','completed') AND
       (NEW.profile_links IS DISTINCT FROM OLD.profile_links OR NEW.all_on_one_profile IS DISTINCT FROM OLD.all_on_one_profile)
      THEN RAISE EXCEPTION 'Links de página já confirmados' USING ERRCODE='42501'; END IF;
  END IF;
  IF coalesce(cardinality(NEW.profile_links),0)<1 OR cardinality(NEW.profile_links)>NEW.quantity
     THEN RAISE EXCEPTION 'Quantidade de links inválida'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS asset_guard_page_request ON public.page_requests;
CREATE TRIGGER asset_guard_page_request BEFORE INSERT OR UPDATE ON public.page_requests FOR EACH ROW EXECUTE FUNCTION asset_security.guard_page_request();

CREATE OR REPLACE FUNCTION asset_security.guard_subscription_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE a jsonb:=coalesce(OLD.raw_data,'{}'::jsonb); b jsonb:=coalesce(NEW.raw_data,'{}'::jsonb); k text;
BEGIN
  IF current_user NOT IN ('authenticated','anon') OR public.is_staff(auth.uid()) THEN RETURN NEW; END IF;
  IF auth.uid() IS NULL OR OLD.user_id IS DISTINCT FROM auth.uid() OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=auth.uid() AND status='active')
     THEN RAISE EXCEPTION 'Assinatura indisponível' USING ERRCODE='42501'; END IF;
  IF (to_jsonb(NEW)-ARRAY['raw_data','auto_renew','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['raw_data','auto_renew','updated_at'])
    THEN RAISE EXCEPTION 'Dados da assinatura protegidos' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(a)<>'object' OR jsonb_typeof(b)<>'object' THEN
    IF NEW.raw_data IS DISTINCT FROM OLD.raw_data THEN RAISE EXCEPTION 'Metadados protegidos' USING ERRCODE='42501'; END IF;
    RETURN NEW;
  END IF;
  FOR k IN SELECT key FROM jsonb_object_keys(a||b) AS key LOOP
    IF k='profile_tag' OR k LIKE 'profile\_tag\_%' ESCAPE '\' THEN
      IF b ? k AND jsonb_typeof(b->k) NOT IN ('string','null') THEN RAISE EXCEPTION 'Etiqueta inválida'; END IF;
      IF length(coalesce(b->>k,''))>200 OR length(k)>200 THEN RAISE EXCEPTION 'Etiqueta inválida'; END IF;
      a:=a-k; b:=b-k;
    END IF;
  END LOOP;
  IF a IS DISTINCT FROM b THEN RAISE EXCEPTION 'Credenciais de assinatura protegidas' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS asset_guard_subscription ON public.subscriptions;
CREATE TRIGGER asset_guard_subscription BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION asset_security.guard_subscription_update();
REVOKE EXECUTE ON FUNCTION public.get_supplier_account_credentials(uuid) FROM PUBLIC,anon;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA asset_security FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION asset_security.enforced() TO authenticated;

-- Preserve ordinary draft checkout metadata, but not credential-bearing
-- deliveries attached to an unpaid/canceled order. Staff retains access.
DROP POLICY IF EXISTS asset_order_item_read ON public.order_items;
CREATE POLICY asset_order_item_read ON public.order_items AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_staff(auth.uid()) OR (
  EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=auth.uid() AND p.status='active')
  AND (EXISTS(SELECT 1 FROM public.orders o WHERE o.id=order_items.order_id AND o.status='completed') OR
    (delivery_data IS NULL OR (jsonb_typeof(delivery_data)='object' AND
       (delivery_data-ARRAY['type','product_variant_id','api_product_id','variant_location','quantity','interval','target_city'])='{}'::jsonb
       AND (NOT(delivery_data ? 'type') OR delivery_data->>'type'='proxy_contract'))))
));
DROP POLICY IF EXISTS asset_stock_item_read ON public.stock_items;
CREATE POLICY asset_stock_item_read ON public.stock_items AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_staff(auth.uid()) OR (EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=auth.uid() AND p.status='active')
  AND EXISTS(SELECT 1 FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE oi.id=stock_items.order_item_id AND o.user_id=auth.uid() AND o.status='completed')));
DROP POLICY IF EXISTS asset_subscription_read ON public.subscriptions;
CREATE POLICY asset_subscription_read ON public.subscriptions AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_staff(auth.uid()) OR EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=auth.uid() AND p.status='active'));

-- Stock fulfillment authorization is separate from cart UI, payment proof
-- always originates in trusted gateway confirmation or atomic wallet receipt.
CREATE OR REPLACE FUNCTION public.asset_order_payment_proof(p_order_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
SELECT EXISTS(
  SELECT 1 FROM public.orders o WHERE o.id=p_order_id AND o.total>0 AND (
    EXISTS(SELECT 1 FROM public.payments p
      WHERE p.user_id=o.user_id AND (p.order_id=o.id OR p.metadata->>'order_id'=o.id::text)
      AND p.status='completed' AND p.amount=o.total AND p.gateway_reference IS NOT NULL
      AND p.gateway IN ('openpix','stripe','mercadopago','appmax'))
    OR EXISTS(SELECT 1 FROM public.wallet_checkout_receipts w WHERE w.order_id=o.id AND w.user_id=o.user_id AND w.amount=o.total)
    OR EXISTS(SELECT 1 FROM public.safebm_wallet_checkout_receipts w WHERE w.order_id=o.id AND w.user_id=o.user_id AND w.amount=o.total)
  )
);
$$;
REVOKE ALL ON FUNCTION public.asset_order_payment_proof(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.asset_order_payment_proof(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.asset_customer_delivery_ready() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT asset_security.enforced() $$;
REVOKE ALL ON FUNCTION public.asset_customer_delivery_ready() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.asset_customer_delivery_ready() TO service_role;

DO $$
BEGIN
  IF to_regprocedure('public.fulfill_order_item_unexposed_20261228(uuid,uuid)') IS NULL THEN
    ALTER FUNCTION public.fulfill_order_item(uuid,uuid) RENAME TO fulfill_order_item_unexposed_20261228;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.fulfill_order_item_unexposed_20261228(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.fulfill_order_item(p_order_item_id uuid,p_product_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.orders%ROWTYPE; v_order uuid; v_service boolean; v_staff boolean; v_user uuid:=auth.uid();
BEGIN
  IF NOT asset_security.enforced() THEN
    RETURN public.fulfill_order_item_unexposed_20261228(p_order_item_id,p_product_id);
  END IF;
  v_service:=coalesce(auth.role(),'')='service_role';
  v_staff:=v_user IS NOT NULL AND public.is_staff(v_user);
  SELECT order_id INTO v_order FROM public.order_items WHERE id=p_order_item_id AND product_id=p_product_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Pedido ou item não autorizado'); END IF;
  SELECT * INTO o FROM public.orders WHERE id=v_order FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=o.user_id AND status='active')
    OR (NOT v_service AND NOT v_staff AND (v_user IS NULL OR o.user_id IS DISTINCT FROM v_user))
    OR (v_staff AND o.status NOT IN ('completed','pending_fulfillment'))
    OR (NOT v_staff AND (NOT public.asset_order_payment_proof(o.id)
         OR (v_service AND o.status NOT IN ('processing','completed','pending_fulfillment'))
         OR (NOT v_service AND o.status<>'completed')))
    THEN RETURN jsonb_build_object('success',false,'error','Pagamento ou acesso não autorizado'); END IF;
  PERFORM 1 FROM public.order_items WHERE id=p_order_item_id AND order_id=o.id AND product_id=p_product_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',false,'error','Pedido ou item não autorizado'); END IF;
  RETURN public.fulfill_order_item_unexposed_20261228(p_order_item_id,p_product_id);
END $$;
REVOKE ALL ON FUNCTION public.fulfill_order_item(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fulfill_order_item(uuid,uuid) TO authenticated,service_role;
