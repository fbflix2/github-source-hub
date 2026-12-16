-- The service operator explicitly enables a single Support department after deployment.
CREATE TABLE public.wa_support_away_config (
  id smallint PRIMARY KEY CHECK (id=1),
  enabled boolean NOT NULL DEFAULT false,
  department_id uuid REFERENCES public.departments(id) ON DELETE RESTRICT,
  CHECK (NOT enabled OR department_id IS NOT NULL)
);
INSERT INTO public.wa_support_away_config (id) VALUES (1);
ALTER TABLE public.wa_support_away_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_support_away_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.wa_support_away_config TO service_role;
CREATE TABLE public.wa_support_away_attempts (
  phone text NOT NULL,
  window_start timestamp NOT NULL,
  source_message_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','unknown')),
  provider_message_id text,
  error text,
  completed_at timestamptz,
  PRIMARY KEY (phone,window_start)
);
ALTER TABLE public.wa_support_away_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wa_support_away_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.wa_support_away_attempts TO service_role;

CREATE FUNCTION public.wa_support_away_window(p_at timestamptz)
RETURNS TABLE(window_start timestamp, kind text)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH local_clock AS (SELECT p_at AT TIME ZONE 'America/Sao_Paulo' AS t),
  p AS (SELECT t::date AS d,t::time AS h,extract(isodow FROM t)::int AS w FROM local_clock)
  SELECT CASE
    WHEN w <= 5 AND h >= time '12:00' AND h < time '13:00' THEN d+time '12:00'
    WHEN w <= 5 AND h >= time '18:00' THEN d+time '18:00'
    WHEN w = 6 AND h >= time '12:00' THEN d+time '12:00'
    WHEN w = 7 THEN (d-1)+time '12:00'
    WHEN w = 1 AND h < time '09:00' THEN (d-2)+time '12:00'
    WHEN h < time '09:00' THEN (d-1)+time '18:00'
  END,
  CASE WHEN w <= 5 AND h >= time '12:00' AND h < time '13:00' THEN 'lunch' ELSE 'closed' END
  FROM p;
$$;
REVOKE ALL ON FUNCTION public.wa_support_away_window(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_support_away_window(timestamptz) TO service_role;

CREATE FUNCTION public.wa_claim_support_away(p_phone text,p_message_id text,p_event_at timestamptz,p_secret text)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE curr record; event_window record; support_department uuid;
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\d{8,15}$' OR p_message_id IS NULL
      OR length(p_message_id) NOT BETWEEN 1 AND 180 OR p_event_at IS NULL
      OR p_event_at < now()-interval '2 minutes' OR p_event_at > now()+interval '10 seconds'
      OR p_secret IS NULL OR p_secret !~ '^[a-f0-9]{64}$' THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.wa_new_contact_notice_settings
    WHERE id=1 AND webhook_secret=p_secret FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT department_id INTO support_department FROM public.wa_support_away_config WHERE id=1 AND enabled FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO curr FROM public.wa_support_away_window(now());
  SELECT * INTO event_window FROM public.wa_support_away_window(p_event_at);
  IF curr.window_start IS NULL OR curr.window_start IS DISTINCT FROM event_window.window_start THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.whatsapp_conversations c JOIN public.departments d ON d.id=c.department_id
    WHERE c.phone=p_phone AND d.id=support_department AND d.active
      AND lower(btrim(d.name))='suporte' FOR SHARE OF c, d;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.wa_new_contact_notice_attempts WHERE source_message_id=p_message_id)
  THEN RETURN NULL; END IF;
  INSERT INTO public.wa_support_away_attempts(phone,window_start,source_message_id)
    VALUES (p_phone,curr.window_start,p_message_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN curr.kind;
END;
$$;
REVOKE ALL ON FUNCTION public.wa_claim_support_away(text,text,timestamptz,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wa_claim_support_away(text,text,timestamptz,text) TO service_role;
