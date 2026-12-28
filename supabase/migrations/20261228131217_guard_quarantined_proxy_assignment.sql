-- Quarantine proxy identifiers that were issued without an authorized payment.
-- Retain the cancelled historical subscription and prevent re-use until handled by security.
CREATE OR REPLACE FUNCTION public.proxy_security_hold_identifiers(payload jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $function$
  WITH entries(item) AS (
    SELECT coalesce(payload, '{}'::jsonb)
    UNION ALL
    SELECT e FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(payload #> '{proxies,data}') = 'array'
           THEN payload #> '{proxies,data}' ELSE '[]'::jsonb END
    ) AS e
    UNION ALL
    SELECT e FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(payload #> '{subscription,proxies,data}') = 'array'
           THEN payload #> '{subscription,proxies,data}' ELSE '[]'::jsonb END
    ) AS e
  ), keys(key) AS (
    SELECT 'id:' || nullif(btrim(value), '')
      FROM entries CROSS JOIN LATERAL (VALUES
        (item->>'fbflix_proxy_id'), (item->>'webshare_proxy_id'),
        (item->>'proxyfbflix_proxy_id'), (item->>'proxy_id'), (item->>'id')
      ) k(value)
    UNION ALL
    SELECT 'ip:' || nullif(lower(btrim(value)), '')
      FROM entries CROSS JOIN LATERAL (VALUES
        (item->>'proxy_address'), (item->>'ip'), (item#>>'{parsed,ip}')
      ) k(value)
  )
  SELECT coalesce(array_agg(DISTINCT key ORDER BY key) FILTER (WHERE key IS NOT NULL), ARRAY[]::text[])
  FROM keys
$function$;
REVOKE ALL ON FUNCTION public.proxy_security_hold_identifiers(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.proxy_security_hold_identifiers(jsonb) TO service_role;

CREATE INDEX IF NOT EXISTS subscriptions_security_hold_idx ON public.subscriptions(id)
WHERE (raw_data->>'security_hold') = 'true';

CREATE OR REPLACE FUNCTION public.guard_quarantined_proxy_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  old_held boolean := false;
  new_held boolean := false;
  keys text[];
  key text;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') THEN old_held := coalesce(OLD.raw_data->>'security_hold' = 'true', false); END IF;
  IF TG_OP = 'DELETE' THEN
    IF old_held THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Assinatura sob quarentena de segurança: preservação obrigatória'; END IF;
    RETURN OLD;
  END IF;
  new_held := coalesce(NEW.raw_data->>'security_hold' = 'true', false);
  IF old_held AND (NOT new_held OR NEW.status IS DISTINCT FROM 'cancelled' OR NEW.user_id IS DISTINCT FROM OLD.user_id OR
      public.proxy_security_hold_identifiers(NEW.raw_data) IS DISTINCT FROM public.proxy_security_hold_identifiers(OLD.raw_data)) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Assinatura sob quarentena de segurança: alteração não permitida';
  END IF;
  IF new_held AND NEW.status IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Assinatura sob quarentena de segurança deve permanecer cancelada';
  END IF;
  IF NEW.type NOT IN ('proxy','proxybr','proxyfbflix','proxyfbflix_rotating','webshare','webshare_rotating') THEN RETURN NEW; END IF;
  -- Skip unrelated updates and historical cancelled rows. Existing quarantine markers still cannot be removed.
  IF NOT new_held AND NEW.status IN ('cancelled', 'migrated') THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.raw_data IS NOT DISTINCT FROM OLD.raw_data AND
     NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id AND NEW.type IS NOT DISTINCT FROM OLD.type THEN RETURN NEW; END IF;
  keys := public.proxy_security_hold_identifiers(NEW.raw_data);
  FOREACH key IN ARRAY keys LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('proxy-security-hold:' || key, 0));
  END LOOP;
  IF NOT new_held AND EXISTS (
    SELECT 1 FROM public.subscriptions s
     WHERE s.id IS DISTINCT FROM NEW.id AND (s.raw_data->>'security_hold') = 'true'
       AND public.proxy_security_hold_identifiers(s.raw_data) && keys
  ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Proxy indisponível por quarentena de segurança';
  END IF;
  IF new_held AND EXISTS (
    SELECT 1 FROM public.subscriptions s
     WHERE s.id IS DISTINCT FROM NEW.id AND s.status NOT IN ('cancelled','migrated')
       AND s.type IN ('proxy','proxybr','proxyfbflix','proxyfbflix_rotating','webshare','webshare_rotating')
       AND public.proxy_security_hold_identifiers(s.raw_data) && keys
  ) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Quarentena exige verificar outra assinatura vinculada';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.guard_quarantined_proxy_assignment() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_quarantined_proxy_assignment ON public.subscriptions;
CREATE TRIGGER guard_quarantined_proxy_assignment
BEFORE INSERT OR UPDATE OF status, raw_data, user_id, type OR DELETE ON public.subscriptions
FOR EACH ROW EXECUTE FUNCTION public.guard_quarantined_proxy_assignment();
