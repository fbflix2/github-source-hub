CREATE OR REPLACE FUNCTION public.fulfill_order_item(p_order_item_id uuid, p_product_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_stock_item record;
  v_child record;
  v_current_stock integer;
  v_actual_stock integer;
  v_quantity integer;
  v_linked_count integer := 0;
  v_linked_ids jsonb := '[]'::jsonb;
  v_all_links text[] := '{}';
  v_final_data jsonb;
  v_first_stock_data jsonb;
  v_units_data jsonb := '[]'::jsonb;
  v_unit_item jsonb;
  v_product_icon_type text;
  v_order_id uuid;
  v_order_user_id uuid;
  v_product_name text;
  v_item_price numeric;
  v_client_name text;
  v_children_data jsonb := '[]'::jsonb;
BEGIN
  -- Get current product info
  SELECT stock, icon_type, name INTO v_current_stock, v_product_icon_type, v_product_name
  FROM products WHERE id = p_product_id FOR UPDATE;

  IF v_current_stock IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Produto não encontrado');
  END IF;

  -- Get order item info
  SELECT quantity, order_id, price INTO v_quantity, v_order_id, v_item_price
  FROM order_items WHERE id = p_order_item_id;
  IF v_quantity IS NULL OR v_quantity < 1 THEN v_quantity := 1; END IF;

  SELECT user_id INTO v_order_user_id FROM orders WHERE id = v_order_id;
  SELECT full_name INTO v_client_name FROM profiles WHERE user_id = v_order_user_id LIMIT 1;

  -- Check actual stock in stock_items table to avoid sync issues
  SELECT count(*) INTO v_actual_stock
  FROM stock_items
  WHERE product_id = p_product_id AND status = 'revisado' AND order_item_id IS NULL AND deleted_at IS NULL;

  -- If product.stock is out of sync, update it
  IF v_current_stock != v_actual_stock THEN
    UPDATE products SET stock = v_actual_stock WHERE id = p_product_id;
    v_current_stock := v_actual_stock;
  END IF;

  IF v_current_stock < v_quantity THEN
    RETURN jsonb_build_object('success', false, 'error', 'Produto sem estoque suficiente (Disponível: ' || v_current_stock || ')');
  END IF;

  FOR v_stock_item IN
    SELECT id, data, identification, identification_link, name, type
    FROM stock_items
    WHERE product_id = p_product_id AND status = 'revisado' AND order_item_id IS NULL AND deleted_at IS NULL
    ORDER BY created_at ASC, id ASC LIMIT v_quantity
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE stock_items SET order_item_id = p_order_item_id, status = 'vendido' WHERE id = v_stock_item.id;

    -- Also mark all children as sold
    UPDATE stock_items SET order_item_id = p_order_item_id, status = 'vendido' WHERE parent_id = v_stock_item.id AND deleted_at IS NULL;

    v_linked_count := v_linked_count + 1;
    v_linked_ids := v_linked_ids || to_jsonb(v_stock_item.id);

    IF v_stock_item.identification_link IS NOT NULL THEN
      -- Handle potential tab or label in identification_link
      v_all_links := array_append(v_all_links, split_part(v_stock_item.identification_link, '	', 2) || split_part(v_stock_item.identification_link, '	', 1));
      -- If no tab, split_part(..., 2) is empty, so we just use the whole thing
      IF split_part(v_stock_item.identification_link, '	', 2) = '' THEN
        v_all_links[array_upper(v_all_links, 1)] := v_stock_item.identification_link;
      ELSE
         v_all_links[array_upper(v_all_links, 1)] := trim(split_part(v_stock_item.identification_link, '	', 2));
      END IF;
    END IF;

    -- Collect children data for combos
    v_children_data := '[]'::jsonb;
    FOR v_child IN
      SELECT id, name, data, identification, identification_link
      FROM stock_items
      WHERE parent_id = v_stock_item.id AND deleted_at IS NULL
      ORDER BY created_at ASC, id ASC
    LOOP
      v_children_data := v_children_data || jsonb_build_object(
        'stock_item_id', v_child.id,
        'name', v_child.name,
        'identification', v_child.identification,
        'identification_link', v_child.identification_link,
        'data', COALESCE(v_child.data, '{}'::jsonb)
      );
      IF v_child.identification_link IS NOT NULL THEN
        v_all_links := array_append(v_all_links, trim(COALESCE(nullif(split_part(v_child.identification_link, '	', 2), ''), v_child.identification_link)));
      END IF;
    END LOOP;

    -- Preserve independent delivery snapshots per purchased stock unit.
    v_unit_item := COALESCE(v_stock_item.data, '{}'::jsonb) || jsonb_build_object('stock_item_id', v_stock_item.id, 'name', v_stock_item.name, 'type', v_stock_item.type);
    IF v_stock_item.identification IS NOT NULL THEN
      v_unit_item := v_unit_item || jsonb_build_object('idPerfil', v_stock_item.identification);
    END IF;
    IF v_stock_item.identification_link IS NOT NULL THEN
      v_unit_item := v_unit_item || jsonb_build_object('linkPerfil', v_stock_item.identification_link);
    END IF;
    IF jsonb_array_length(v_children_data) > 0 THEN
      v_unit_item := v_unit_item || jsonb_build_object('comboItems', v_children_data);
    END IF;
    v_units_data := v_units_data || jsonb_build_array(v_unit_item);
    IF v_first_stock_data IS NULL THEN v_first_stock_data := v_unit_item; END IF;

    -- Auto-track BM
    IF v_product_icon_type = 'bm' AND v_stock_item.identification_link IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.bm_tracking WHERE stock_item_id = v_stock_item.id) THEN
        UPDATE public.bm_tracking SET
          order_id = v_order_id,
          order_item_id = p_order_item_id,
          client_user_id = v_order_user_id,
          client_name = v_client_name,
          sale_price = COALESCE(v_item_price, 0),
          status = 'active',
          sold_at = now(),
          expires_at = now() + interval '7 days',
          updated_at = now()
        WHERE stock_item_id = v_stock_item.id;
      ELSE
        INSERT INTO public.bm_tracking (
          order_id, order_item_id, stock_item_id, client_user_id,
          client_name, product_name, bm_link, sale_price
        ) VALUES (
          v_order_id, p_order_item_id, v_stock_item.id, v_order_user_id,
          v_client_name, COALESCE(v_product_name, 'BM'), trim(COALESCE(nullif(split_part(v_stock_item.identification_link, '	', 2), ''), v_stock_item.identification_link)),
          COALESCE(v_item_price, 0)
        );
      END IF;
    END IF;
  END LOOP;

  v_final_data := COALESCE(v_first_stock_data, '{}'::jsonb) || jsonb_build_object('units',v_units_data,'stock_item_ids',v_linked_ids);
  IF v_product_icon_type = 'bm' AND array_length(v_all_links, 1) > 0 THEN
    v_final_data := v_final_data || jsonb_build_object('bmLinks', to_jsonb(v_all_links));
  END IF;

  IF v_linked_count > 0 THEN
    UPDATE order_items SET delivery_data = v_final_data WHERE id = p_order_item_id;
    
    UPDATE products
    SET stock = GREATEST(0, stock - v_linked_count), available = (stock - v_linked_count) > 0
    WHERE id = p_product_id;
    
    RETURN jsonb_build_object('success', true, 'linked_count', v_linked_count, 'stock_item_ids', v_linked_ids);
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Nenhum item de estoque disponível no momento da reserva');
  END IF;
END;
$function$;

-- Only rebuild complete, existing stock allocations; no new reservations or payment changes.
WITH roots AS (
  SELECT oi.id AS item_id, oi.quantity, s.id AS stock_id, s.created_at,
    coalesce(s.data,'{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'stock_item_id',s.id,'name',s.name,'type',s.type,'idPerfil',s.identification,'linkPerfil',s.identification_link
    )) || CASE WHEN children.items IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('comboItems',children.items) END AS unit_data
  FROM public.order_items oi
  JOIN public.orders o ON o.id=oi.order_id
  JOIN public.stock_items s ON s.order_item_id=oi.id AND s.parent_id IS NULL AND s.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('stock_item_id',c.id,'name',c.name,'type',c.type,'identification',c.identification,'identification_link',c.identification_link,'data',coalesce(c.data,'{}'::jsonb)) ORDER BY c.created_at,c.id) AS items
    FROM public.stock_items c WHERE c.parent_id=s.id AND c.order_item_id=oi.id AND c.deleted_at IS NULL
  ) children ON true
  WHERE o.status='completed' AND oi.quantity>1 AND (oi.delivery_data->'units') IS NULL
), grouped AS (
  SELECT item_id,jsonb_agg(unit_data ORDER BY created_at,stock_id) AS units,jsonb_agg(stock_id ORDER BY created_at,stock_id) AS stock_ids
  FROM roots GROUP BY item_id,quantity HAVING count(*)=quantity
)
UPDATE public.order_items oi SET delivery_data=coalesce(oi.delivery_data,'{}'::jsonb)||jsonb_build_object('units',g.units,'stock_item_ids',g.stock_ids)
FROM grouped g WHERE oi.id=g.item_id AND (oi.delivery_data->'units') IS NULL;
