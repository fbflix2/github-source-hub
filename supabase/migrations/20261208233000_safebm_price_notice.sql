CREATE TABLE IF NOT EXISTS public.safebm_price_notice_20261208 (
 user_id uuid PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(), acknowledged_at timestamptz
);
ALTER TABLE public.safebm_price_notice_20261208 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.safebm_price_notice_20261208 FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.safebm_price_notice_20261208 TO authenticated;
GRANT UPDATE(acknowledged_at) ON public.safebm_price_notice_20261208 TO authenticated;
GRANT SELECT,INSERT,UPDATE ON public.safebm_price_notice_20261208 TO service_role;
DROP POLICY IF EXISTS "Read own SafeBM price notice" ON public.safebm_price_notice_20261208;
CREATE POLICY "Read own SafeBM price notice" ON public.safebm_price_notice_20261208 FOR SELECT TO authenticated USING (auth.uid()=user_id);
DROP POLICY IF EXISTS "Acknowledge own SafeBM price notice" ON public.safebm_price_notice_20261208;
CREATE POLICY "Acknowledge own SafeBM price notice" ON public.safebm_price_notice_20261208 FOR UPDATE TO authenticated USING (auth.uid()=user_id AND acknowledged_at IS NULL) WITH CHECK (auth.uid()=user_id AND acknowledged_at IS NOT NULL);
INSERT INTO public.safebm_price_notice_20261208(user_id)
SELECT DISTINCT user_id FROM public.safe_bm_vaults WHERE created_at<'2026-12-08 00:00:00-03' AND status IN ('active','suspended') AND subscription_price>0 AND user_id IS NOT NULL ON CONFLICT DO NOTHING;