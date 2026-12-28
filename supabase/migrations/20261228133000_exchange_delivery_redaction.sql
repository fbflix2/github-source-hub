
-- Exchange and blocked asset redaction. Activate only with the matching storefront.
ALTER TABLE asset_security.settings ADD COLUMN IF NOT EXISTS read_redaction_enabled boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION asset_security.redaction_enabled() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce((SELECT read_redaction_enabled FROM asset_security.settings WHERE id),false)
$$;
CREATE OR REPLACE FUNCTION asset_security.item_locked(item_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.order_items oi WHERE oi.id=item_id AND
   (coalesce(oi.delivery_data->>'_exchange_locked','')<>'' OR coalesce(oi.delivery_data->>'_exchange_pending_payment','')<>''))
$$;
CREATE OR REPLACE FUNCTION asset_security.item_hidden(item_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT asset_security.item_locked(item_id) OR EXISTS(
  SELECT 1 FROM public.stock_items s WHERE s.order_item_id=item_id AND s.deleted_at IS NULL AND s.status='bloqueado')
$$;
CREATE OR REPLACE FUNCTION asset_security.stock_hidden(stock_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.stock_items s LEFT JOIN public.stock_items p ON p.id=s.parent_id WHERE s.id=stock_id AND
      (s.status='bloqueado' OR p.status='bloqueado' OR s.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL OR asset_security.item_locked(s.order_item_id)
        OR EXISTS (SELECT 1 FROM public.stock_items child WHERE child.parent_id=s.id AND child.order_item_id=s.order_item_id AND child.deleted_at IS NULL AND child.status='bloqueado')))
$$;
-- Helpers are not exposed through the Data API. A boolean policy helper never returns data.
REVOKE ALL ON FUNCTION asset_security.redaction_enabled(), asset_security.item_locked(uuid),
 asset_security.item_hidden(uuid), asset_security.stock_hidden(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION asset_security.redaction_enabled(),asset_security.item_hidden(uuid),asset_security.stock_hidden(uuid) TO authenticated;
DROP POLICY IF EXISTS restricted_delivery_snapshot ON public.order_items;
CREATE POLICY restricted_delivery_snapshot ON public.order_items AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_staff(auth.uid()) OR NOT asset_security.redaction_enabled() OR NOT asset_security.item_hidden(id));
DROP POLICY IF EXISTS restricted_delivery_stock ON public.stock_items;
CREATE POLICY restricted_delivery_stock ON public.stock_items AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_staff(auth.uid()) OR NOT asset_security.redaction_enabled() OR NOT asset_security.stock_hidden(id));

-- Customers retain order metadata and lock state but never receive locked credentials.
-- Explicitly enforce ownership, account/OTP status and original draft metadata restriction.
CREATE OR REPLACE FUNCTION public.asset_list_order_items(p_order_ids uuid[]) RETURNS SETOF public.order_items
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE x public.order_items%ROWTYPE; staff boolean:=coalesce(public.is_staff(auth.uid()),false);
BEGIN
 IF auth.uid() IS NULL OR NOT signup_security.current_allowed() OR coalesce(cardinality(p_order_ids),0)>100
    OR (NOT staff AND NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=auth.uid() AND status='active')) THEN RETURN; END IF;
 FOR x IN SELECT oi.* FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id
   WHERE oi.order_id=ANY(p_order_ids) AND
    (staff OR o.user_id=auth.uid() OR EXISTS(SELECT 1 FROM public.resellers r WHERE r.id=o.reseller_id AND r.user_id=auth.uid()))
  LOOP
   IF NOT staff AND NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.id=x.order_id AND o.status='completed') THEN
     SELECT jsonb_object_agg(key,value) INTO x.delivery_data FROM jsonb_each(CASE WHEN jsonb_typeof(x.delivery_data)='object' THEN x.delivery_data ELSE '{}'::jsonb END)
     WHERE key=ANY(ARRAY['type','product_variant_id','api_product_id','variant_location','quantity','interval','target_city']);
   ELSIF NOT staff AND asset_security.item_hidden(x.id) THEN
     SELECT jsonb_object_agg(key,value) INTO x.delivery_data FROM jsonb_each(CASE WHEN jsonb_typeof(x.delivery_data)='object' THEN x.delivery_data ELSE '{}'::jsonb END)
     WHERE key=ANY(ARRAY['_exchange_pending_payment','_exchange_locked','_replaced','_replaced_at','_replaced_stock_item_ids','_credentials_accessed_at',
       'pageRequestedAt','allOnOneProfile','pageConfirmedAt','pageReceivedByClient','pageReceivedAt','pageLinkInvalid']);
   END IF;
   RETURN NEXT x;
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.asset_list_stock_items(p_order_item_ids uuid[]) RETURNS SETOF public.stock_items
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE x public.stock_items%ROWTYPE; staff boolean:=coalesce(public.is_staff(auth.uid()),false);
BEGIN
 IF auth.uid() IS NULL OR NOT signup_security.current_allowed() OR coalesce(cardinality(p_order_item_ids),0)>500
    OR (NOT staff AND NOT EXISTS(SELECT 1 FROM public.profiles WHERE user_id=auth.uid() AND status='active')) THEN RETURN; END IF;
 FOR x IN SELECT s.* FROM public.stock_items s JOIN public.order_items oi ON oi.id=s.order_item_id JOIN public.orders o ON o.id=oi.order_id
   WHERE oi.id=ANY(p_order_item_ids) AND s.deleted_at IS NULL AND (staff OR (o.user_id=auth.uid() AND o.status='completed'))
 LOOP
   IF NOT staff AND asset_security.stock_hidden(x.id) THEN
      x.data:=NULL; x.identification:=NULL; x.identification_link:=NULL; x.folder:=NULL;
      x.name:=CASE WHEN x.status='bloqueado' THEN 'Item bloqueado' ELSE 'Item protegido' END;
   END IF;
   RETURN NEXT x;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.asset_list_order_items(uuid[]),public.asset_list_stock_items(uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.asset_list_order_items(uuid[]),public.asset_list_stock_items(uuid[]) TO authenticated;

CREATE TABLE IF NOT EXISTS asset_security.exchange_receipts(order_id uuid NOT NULL REFERENCES public.orders(id), exchange_stamp text NOT NULL,
 user_id uuid NOT NULL, item_id uuid NOT NULL REFERENCES public.order_items(id), amount numeric NOT NULL CHECK(amount>0),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(order_id,exchange_stamp));
REVOKE ALL ON asset_security.exchange_receipts FROM PUBLIC,anon,authenticated;
-- The client submits only the exact item and exchange version displayed in the UI;
-- price, ownership, account state, debit, receipt and unlock are authoritative and atomic.
CREATE OR REPLACE FUNCTION public.asset_pay_exchange(p_item_id uuid,p_exchange_stamp text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_user uuid:=auth.uid(); v_order uuid; o public.orders%ROWTYPE; i public.order_items%ROWTYPE; amount_due numeric; wallet numeric;
BEGIN
 IF v_user IS NULL OR NOT signup_security.current_allowed() OR p_exchange_stamp IS NULL OR length(p_exchange_stamp)>100
   THEN RAISE EXCEPTION 'Sessão ou troca inválida'; END IF;
 SELECT order_id INTO v_order FROM public.order_items WHERE id=p_item_id;
 SELECT * INTO o FROM public.orders WHERE id=v_order AND user_id=v_user FOR UPDATE;
 IF NOT FOUND OR o.status<>'completed' THEN RAISE EXCEPTION 'Pedido indisponível'; END IF;
 SELECT * INTO i FROM public.order_items WHERE id=p_item_id AND order_id=v_order FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Item indisponível'; END IF;
 SELECT balance INTO wallet FROM public.profiles WHERE user_id=v_user AND status='active' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Conta indisponível'; END IF;
 IF EXISTS(SELECT 1 FROM asset_security.exchange_receipts r WHERE r.order_id=v_order AND r.exchange_stamp=p_exchange_stamp AND r.user_id=v_user AND r.item_id=p_item_id) THEN
   RETURN jsonb_build_object('success',true,'already_paid',true);
 END IF;
 IF i.delivery_data->'_exchange_pending_payment'->>'created_at' IS DISTINCT FROM p_exchange_stamp THEN RAISE EXCEPTION 'Troca alterada; atualize a página'; END IF;
 IF i.delivery_data->'_exchange_pending_payment'->>'ready' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Troca aguarda conferência do suporte'; END IF;
 IF (SELECT count(*) FROM public.order_items s WHERE s.order_id=v_order AND s.delivery_data->'_exchange_pending_payment'->>'created_at'=p_exchange_stamp)<>1
 THEN RAISE EXCEPTION 'Troca requer análise do suporte'; END IF;
 amount_due:=(i.delivery_data->'_exchange_pending_payment'->>'amount')::numeric;
 IF amount_due IS NULL OR amount_due<=0 OR amount_due>1000000 OR amount_due<>round(amount_due,2) THEN RAISE EXCEPTION 'Valor de troca inválido'; END IF;
 IF wallet IS NULL OR wallet<amount_due OR wallet>1000000000 THEN RAISE EXCEPTION 'Saldo insuficiente'; END IF;
 UPDATE public.profiles SET balance=balance-amount_due WHERE user_id=v_user;
 INSERT INTO public.wallet_transactions(user_id,type,title,amount,balance_after,reference_id)
 VALUES(v_user,'purchase','[Troca] Diferença de valor — '||o.code,-amount_due,wallet-amount_due,'exchange:'||v_order::text||':'||p_exchange_stamp);
 INSERT INTO asset_security.exchange_receipts(order_id,exchange_stamp,user_id,item_id,amount)
 VALUES(v_order,p_exchange_stamp,v_user,p_item_id,amount_due);
 UPDATE public.order_items SET delivery_data=delivery_data-ARRAY['_exchange_pending_payment','_exchange_locked'] WHERE order_id=v_order AND
    (id=p_item_id OR delivery_data->>'_exchange_locked'=p_exchange_stamp);
 RETURN jsonb_build_object('success',true,'amount',amount_due);
END $$;
REVOKE ALL ON FUNCTION public.asset_pay_exchange(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.asset_pay_exchange(uuid,text) TO authenticated;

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
  IF NOT v_staff AND asset_security.item_hidden(p_order_item_id) THEN
    RETURN jsonb_build_object('success',false,'error','Item em revisão ou aguardando pagamento');
  END IF;
  RETURN public.fulfill_order_item_unexposed_20261228(p_order_item_id,p_product_id);
END $$;
REVOKE ALL ON FUNCTION public.fulfill_order_item(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fulfill_order_item(uuid,uuid) TO authenticated,service_role;
