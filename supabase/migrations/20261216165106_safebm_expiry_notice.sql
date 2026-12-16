-- Disabled until the operator sets starts_at to the rollout timestamp.
CREATE TABLE public.safebm_expiry_notice_config (
  id smallint PRIMARY KEY CHECK (id=1),
  starts_at timestamptz
);
INSERT INTO public.safebm_expiry_notice_config(id) VALUES (1);
CREATE TABLE public.safebm_expiry_notice_attempts (
  vault_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vault_id,due_at)
);
ALTER TABLE public.safebm_expiry_notice_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safebm_expiry_notice_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_expiry_notice_config,public.safebm_expiry_notice_attempts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.safebm_expiry_notice_config TO service_role;
GRANT INSERT ON public.safebm_expiry_notice_attempts TO service_role;

CREATE FUNCTION public.safebm_claim_expiry_notice(p_vault uuid,p_due timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF p_due IS NULL OR p_due > now() OR p_due <= now()-interval '24 hours' THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.safebm_expiry_notice_config WHERE id=1 AND starts_at<=p_due) THEN RETURN false; END IF;
  PERFORM 1 FROM public.safe_bm_vaults v JOIN public.profiles p ON p.user_id=v.user_id
    WHERE v.id=p_vault AND v.next_billing_at=p_due AND v.status='active' AND v.auto_renew
      AND v.billing_status<>'renewing' AND coalesce(p.balance,0)<v.subscription_price
      AND v.subscription_price=39.90 FOR SHARE OF v,p;
  IF NOT FOUND THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.safe_bm_renewals WHERE vault_id=p_vault AND status IN ('pending','paid'))
    OR EXISTS (SELECT 1 FROM public.safebm_card_cycles WHERE vault_id=p_vault AND due_at=p_due)
    OR EXISTS (SELECT 1 FROM public.whatsapp_logs
      WHERE event_key IN ('safebm_manual_expired','safebm_d0','safebm_expired_auto')
        AND status IN ('queued','sent','delivered','read','replied')
        AND created_at>=p_due AND metadata::jsonb->>'vault_id'=p_vault::text)
  THEN RETURN false; END IF;
  INSERT INTO public.safebm_expiry_notice_attempts(vault_id,due_at) VALUES (p_vault,p_due) ON CONFLICT DO NOTHING;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.safebm_claim_expiry_notice(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.safebm_claim_expiry_notice(uuid,timestamptz) TO service_role;
