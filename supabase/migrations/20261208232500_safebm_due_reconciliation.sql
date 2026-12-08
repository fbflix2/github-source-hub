CREATE TABLE IF NOT EXISTS public.safebm_billing_review_20261208 (
 vault_id uuid PRIMARY KEY, previous_due timestamptz, calculated_due timestamptz, previous_auto_renew boolean, previous_status text, reason text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.safebm_billing_review_20261208 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_billing_review_20261208 FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.safebm_billing_review_20261208 TO service_role;
INSERT INTO public.safebm_billing_review_20261208(vault_id,previous_due,calculated_due,previous_auto_renew,previous_status,reason)
SELECT id,next_billing_at,coalesce(next_billing_at,protection_start+interval '1 month'),auto_renew,status,CASE WHEN status='suspended' THEN 'suspended_review' WHEN protection_start+interval '1 month'<=now() THEN 'missing_due_overdue_review' ELSE 'missing_due_future' END
FROM public.safe_bm_vaults WHERE (status='active' AND next_billing_at IS NULL AND protection_start IS NOT NULL AND last_billing_at IS NULL) OR status='suspended' ON CONFLICT DO NOTHING;
UPDATE public.safe_bm_vaults v SET next_billing_at=r.calculated_due,auto_renew=CASE WHEN r.reason='missing_due_overdue_review' THEN false ELSE v.auto_renew END FROM public.safebm_billing_review_20261208 r WHERE v.id=r.vault_id AND v.status='active' AND v.next_billing_at IS NULL AND r.reason IN ('missing_due_overdue_review','missing_due_future');
UPDATE public.safe_bm_vaults v SET auto_renew=false FROM public.safebm_billing_review_20261208 r WHERE v.id=r.vault_id AND v.status='suspended' AND r.reason='suspended_review' AND v.auto_renew;