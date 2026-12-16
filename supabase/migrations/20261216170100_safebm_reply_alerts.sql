CREATE SCHEMA IF NOT EXISTS private;
ALTER TABLE public.whatsapp_logs ADD COLUMN safebm_verified_inbound_id text;
CREATE TABLE private.safebm_reply_alert_config (
  id smallint PRIMARY KEY CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO private.safebm_reply_alert_config(id) VALUES (1);
ALTER TABLE private.safebm_reply_alert_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.safebm_reply_alert_config FROM PUBLIC,anon,authenticated;

CREATE TABLE private.safebm_reply_alerts (
  log_id uuid PRIMARY KEY,
  phone text NOT NULL,
  replied_at timestamptz NOT NULL,
  acknowledged_at timestamptz
);

ALTER TABLE private.safebm_reply_alerts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.safebm_reply_alerts FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.safebm_capture_reply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE inbound record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM private.safebm_reply_alert_config WHERE id=1 AND enabled) OR auth.role() IS DISTINCT FROM 'service_role' OR NEW.event_key IS NULL OR OLD.status IS NULL OR OLD.status NOT IN ('sent','delivered','read','replied') OR NEW.safebm_verified_inbound_id IS NULL OR NEW.phone IS NULL OR NEW.event_key NOT IN ('safebm_manual_expired','safebm_manual_restricted','safebm_expired_auto','safebm_d0')
    OR NEW.replied_at IS NULL OR NEW.replied_at <= NEW.created_at
    OR NEW.replied_at - NEW.created_at > interval '7 days'
    OR NEW.phone !~ '^[0-9]{8,15}$' OR NEW.wapi_message_id IS NULL
  THEN RETURN NEW; END IF;
  SELECT m.raw, m.created_at,
    COALESCE(m.raw #>> '{msgContent,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{msgcontent,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{message,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{message,message,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{data,msgContent,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{data,message,extendedTextMessage,contextInfo,stanzaId}',
             m.raw #>> '{data,message,message,extendedTextMessage,contextInfo,stanzaId}') AS quoted_id
    INTO inbound FROM public.whatsapp_messages m
   WHERE m.phone=NEW.phone AND m.direction='in' AND m.from_me IS FALSE
     AND m.message_type IS DISTINCT FROM 'reaction'
     AND m.raw->>'_fbflix_verified_safe_reply'='true'
     AND m.wapi_message_id=NEW.safebm_verified_inbound_id
     AND m.created_at BETWEEN greatest(NEW.created_at, NEW.replied_at-interval '15 seconds') AND NEW.replied_at
   ORDER BY m.created_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF inbound.quoted_id=NEW.wapi_message_id OR (
     inbound.quoted_id IS NULL AND NOT EXISTS (SELECT 1 FROM public.whatsapp_messages m
       WHERE m.phone=NEW.phone AND m.direction='out'
         AND m.created_at BETWEEN NEW.created_at AND inbound.created_at
         AND m.wapi_message_id IS DISTINCT FROM NEW.wapi_message_id)
  ) THEN
    INSERT INTO private.safebm_reply_alerts(log_id,phone,replied_at)
      VALUES(NEW.id,NEW.phone,NEW.replied_at) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Safe BM reply alert skipped (%)', SQLSTATE;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.safebm_capture_reply() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER safe_bm_customer_reply_alert AFTER UPDATE OF replied_at ON public.whatsapp_logs
FOR EACH ROW WHEN (OLD.replied_at IS DISTINCT FROM NEW.replied_at AND NEW.replied_at IS NOT NULL)
EXECUTE FUNCTION private.safebm_capture_reply();

CREATE FUNCTION private.safebm_is_assignee() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
SELECT auth.uid()='8deff1ff-830d-4c61-92d2-35f2b2656779'::uuid AND EXISTS(
  SELECT 1 FROM public.profiles p JOIN public.departments d ON d.id=p.department_id
   WHERE p.user_id=auth.uid() AND d.active AND lower(btrim(d.name))='assinaturas'
);
$$;
REVOKE ALL ON FUNCTION private.safebm_is_assignee() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.safebm_reply_inbox(p_ack uuid DEFAULT NULL)
RETURNS TABLE(alert_id uuid,conversation_phone text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF private.safebm_is_assignee() IS DISTINCT FROM TRUE OR NOT EXISTS (
    SELECT 1 FROM private.safebm_reply_alert_config WHERE id=1 AND enabled
  ) THEN RETURN; END IF;
  IF p_ack IS NOT NULL THEN
    UPDATE private.safebm_reply_alerts SET acknowledged_at=now()
      WHERE log_id=p_ack AND acknowledged_at IS NULL;
  END IF;
  RETURN QUERY SELECT a.log_id, c.phone
    FROM private.safebm_reply_alerts a LEFT JOIN public.whatsapp_conversations c
      ON c.phone=a.phone AND (c.assigned_to IS NULL OR c.assigned_to=auth.uid())
      AND (c.department_id IS NULL OR c.department_id=(SELECT p.department_id FROM public.profiles p WHERE p.user_id=auth.uid()))
   WHERE a.acknowledged_at IS NULL ORDER BY a.replied_at,a.log_id LIMIT 20;
END $$;
REVOKE ALL ON FUNCTION public.safebm_reply_inbox(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_reply_inbox(uuid) TO authenticated;

CREATE FUNCTION public.safebm_verify_reply_webhook(p_secret text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
SELECT auth.role()='service_role' AND EXISTS(SELECT 1 FROM private.safebm_reply_alert_config WHERE id=1 AND enabled) AND p_secret ~ '^[a-f0-9]{64}
  SELECT 1 FROM public.wa_new_contact_notice_settings WHERE id=1 AND webhook_secret=p_secret
);
$$;
REVOKE ALL ON FUNCTION public.safebm_verify_reply_webhook(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_verify_reply_webhook(text) TO service_role;
 AND EXISTS(
  SELECT 1 FROM public.wa_new_contact_notice_settings WHERE id=1 AND webhook_secret=p_secret
);
$$;
REVOKE ALL ON FUNCTION public.safebm_verify_reply_webhook(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_verify_reply_webhook(text) TO service_role;
