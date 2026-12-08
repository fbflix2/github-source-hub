CREATE OR REPLACE FUNCTION public.safebm_admin_reconciliation() RETURNS TABLE(vault_id uuid,review_reason text,category text,notice_confirmed boolean,verified_renewals bigint,open_renewals bigint,linked_wallet_entries bigint,linked_completed_payments bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
SELECT v.id,b.reason,
CASE WHEN v.subscription_price=0 THEN 'zero_price' WHEN a.open_count>0 THEN 'open_renewal' WHEN v.last_billing_at IS NOT NULL OR w.entry_count>0 OR a.verified_count>0 THEN 'financial_history' ELSE 'no_linked_history' END,
coalesce(n.acknowledged_at IS NOT NULL,false),a.verified_count,a.open_count,w.entry_count,a.completed_count
FROM public.safebm_billing_review_20261208 b JOIN public.safe_bm_vaults v ON v.id=b.vault_id
LEFT JOIN public.safebm_price_notice_20261208 n ON n.user_id=v.user_id
CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE r.status='verified') AS verified_count,count(*) FILTER(WHERE r.status IN ('pending','paid')) AS open_count,count(*) FILTER(WHERE r.status='verified' AND EXISTS(SELECT 1 FROM public.payments p WHERE p.order_id=r.order_id AND p.user_id=r.user_id AND p.status='completed')) AS completed_count FROM public.safe_bm_renewals r WHERE r.vault_id=v.id) a
CROSS JOIN LATERAL (SELECT count(*) AS entry_count FROM public.wallet_transactions t WHERE t.reference_id=v.id::text AND t.user_id=v.user_id AND t.amount<0) w
WHERE public.is_staff(auth.uid()) AND b.reason IN ('missing_due_overdue_review','suspended_review') AND v.auto_renew IS FALSE;
$$;
REVOKE ALL ON FUNCTION public.safebm_admin_reconciliation() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.safebm_admin_reconciliation() TO authenticated;