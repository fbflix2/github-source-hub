-- Send a conditional support-hours notice to existing unassigned CRM chats.
-- Explicitly routed non-Support chats never receive it. No backlog or assignment changes.
CREATE OR REPLACE FUNCTION public.wa_claim_support_away(p_phone text, p_message_id text, p_event_at timestamp with time zone, p_secret text)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE curr record; event_window record; support_department uuid; conversation_department uuid;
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
  SELECT c.department_id INTO conversation_department
    FROM public.whatsapp_conversations c WHERE c.phone=p_phone FOR SHARE OF c;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF conversation_department IS NOT NULL THEN
    PERFORM 1 FROM public.departments d WHERE d.id=conversation_department
      AND d.id=support_department AND d.active AND lower(btrim(d.name))='suporte'
      FOR SHARE OF d;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.wa_new_contact_notice_attempts WHERE source_message_id=p_message_id)
  THEN RETURN NULL; END IF;
  INSERT INTO public.wa_support_away_attempts(phone,window_start,source_message_id)
    VALUES (p_phone,curr.window_start,p_message_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN CASE WHEN conversation_department IS NULL THEN 'unassigned_' || curr.kind ELSE curr.kind END;
END;
$function$;
