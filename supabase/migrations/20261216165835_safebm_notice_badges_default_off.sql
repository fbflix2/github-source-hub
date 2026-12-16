CREATE TABLE public.safebm_notice_badge_config (
  id smallint PRIMARY KEY CHECK (id=1),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO public.safebm_notice_badge_config(id) VALUES (1);
ALTER TABLE public.safebm_notice_badge_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_notice_badge_config FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.safebm_notice_badges(p_ids uuid[], p_by_client boolean)
RETURNS TABLE(entity_id uuid, notice_at timestamptz, notice_status text, notice_kind text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE actor uuid := auth.uid();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.safebm_notice_badge_config c WHERE c.id=1 AND c.enabled) THEN RETURN; END IF;
  IF actor IS NULL OR coalesce(cardinality(p_ids),0) NOT BETWEEN 1 AND 150
    OR p_by_client IS NULL OR NOT coalesce(public.is_staff(actor),false) THEN RETURN; END IF;
  IF coalesce(public.has_role(actor,'admin'),false) THEN
    IF (auth.jwt()->>'aal') IS DISTINCT FROM 'aal2' THEN RETURN; END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.moderator_permissions m
     WHERE m.user_id=actor AND '/admin/safe-bm'=ANY(m.allowed_paths)
        AND (NOT p_by_client OR '/admin/clientes'=ANY(m.allowed_paths))) THEN RETURN;
  END IF;

  RETURN QUERY
  WITH targets AS (
    SELECT l AS log, l.user_id AS entity
      FROM public.whatsapp_logs l
      WHERE p_by_client AND l.user_id=ANY(p_ids) AND nullif(l.metadata->>'vault_id','') IS NOT NULL
    UNION ALL
    SELECT l AS log, v.id AS entity
      FROM public.safe_bm_vaults v JOIN public.whatsapp_logs l
        ON (l.metadata->>'vault_id')=v.id::text AND l.user_id=v.user_id
      WHERE NOT p_by_client AND v.id=ANY(p_ids)
  ), matched AS (
    SELECT t.entity,
           l.created_at AS occurred,l.id AS log_id,
           CASE WHEN l.status='read' OR l.read_at IS NOT NULL THEN 'read'
                WHEN l.status='replied' OR l.replied_at IS NOT NULL THEN 'replied'
                WHEN l.status='delivered' OR l.delivered_at IS NOT NULL THEN 'delivered'
                ELSE 'sent' END AS confirmed,
           CASE WHEN l.event_key='safebm_manual_restricted' THEN 'restricted' ELSE 'expired' END AS kind
    FROM targets t CROSS JOIN LATERAL (SELECT (t.log).*) l
    WHERE l.event_key IN ('safebm_manual_expired','safebm_manual_restricted','safebm_expired_auto','safebm_d0','safebm_d3')
      AND l.status IN ('sent','delivered','read','replied')
  )
  SELECT DISTINCT ON (m.entity) m.entity,m.occurred,m.confirmed,m.kind
  FROM matched m ORDER BY m.entity,m.occurred DESC NULLS LAST,m.log_id DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.safebm_notice_badges(uuid[],boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.safebm_notice_badges(uuid[],boolean) TO authenticated;
