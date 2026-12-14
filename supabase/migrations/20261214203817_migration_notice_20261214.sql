-- One-time owner instruction, separate from individual consent records.
CREATE TABLE public.migration_notice_20261214 (
 user_id uuid primary key references auth.users(id) on delete cascade,
 phone text unique not null,
 created_at timestamptz not null default now()
);
ALTER TABLE public.migration_notice_20261214 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.migration_notice_20261214 FROM public,anon,authenticated,service_role;
CREATE OR REPLACE VIEW public.migration_dispatch_candidates WITH (security_invoker=true) AS
 WITH normalized AS (
         SELECT p.user_id,
            p.status,
            p.reseller_id,
            p.balance,
            p.first_login_at,
                CASE
                    WHEN TRIM(BOTH FROM COALESCE(p.phone, ''::text)) ~~ '+%'::text THEN regexp_replace(p.phone, '[^0-9]'::text, ''::text, 'g'::text)
                    WHEN length(regexp_replace(COALESCE(p.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) = ANY (ARRAY[10, 11]) THEN '55'::text || regexp_replace(p.phone, '[^0-9]'::text, ''::text, 'g'::text)
                    ELSE regexp_replace(COALESCE(p.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)
                END AS phone
           FROM profiles p
        ), counted AS (
         SELECT n_1.user_id,
            n_1.status,
            n_1.reseller_id,
            n_1.balance,
            n_1.first_login_at,
            n_1.phone,
            count(*) OVER (PARTITION BY n_1.phone) AS phone_count
           FROM normalized n_1
        )
 SELECT n.user_id,
    n.phone
   FROM counted n
     JOIN auth.users u ON u.id = n.user_id
     JOIN LATERAL ( SELECT e.user_id,
            e.authorized
           FROM migration_whatsapp_consent_events e
          WHERE e.phone = n.phone
          ORDER BY e.event_seq DESC
         LIMIT 1) a ON a.user_id = n.user_id AND a.authorized
  WHERE n.status = 'active'::text AND n.reseller_id IS NULL AND n.first_login_at IS NULL AND u.last_sign_in_at IS NULL AND NOT is_staff(u.id) AND n.phone_count = 1 AND n.phone ~ '^[1-9][0-9]{9,14}$'::text AND u.email IS NOT NULL AND (u.raw_user_meta_data ? 'must_change_password'::text OR NULLIF(u.raw_user_meta_data ->> 'migrated_at'::text, ''::text) IS NOT NULL OR (EXISTS ( SELECT 1
           FROM migration_tracking t
          WHERE lower(t.email) = lower(u.email::text)))) AND NOT (EXISTS ( SELECT 1
           FROM migration_tracking t
          WHERE lower(t.email) = lower(u.email::text) AND t.contacted)) AND (COALESCE(n.balance, 0::numeric) > 0::numeric OR (EXISTS ( SELECT 1
           FROM subscriptions s
          WHERE s.user_id = n.user_id AND s.status = 'active'::text)) OR (EXISTS ( SELECT 1
           FROM safe_bm_vaults b
          WHERE b.user_id = n.user_id AND b.status = 'active'::text AND b.billing_status = 'paid'::text AND b.next_billing_at > now())))
UNION
( WITH normalized AS (
         SELECT p.user_id,
            p.status,
            p.reseller_id,
            p.balance,
            p.first_login_at,
                CASE
                    WHEN TRIM(BOTH FROM COALESCE(p.phone, ''::text)) ~~ '+%'::text THEN regexp_replace(p.phone, '[^0-9]'::text, ''::text, 'g'::text)
                    WHEN length(regexp_replace(COALESCE(p.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)) = ANY (ARRAY[10, 11]) THEN '55'::text || regexp_replace(p.phone, '[^0-9]'::text, ''::text, 'g'::text)
                    ELSE regexp_replace(COALESCE(p.phone, ''::text), '[^0-9]'::text, ''::text, 'g'::text)
                END AS phone
           FROM profiles p
        ), counted AS (
         SELECT n_1.user_id,
            n_1.status,
            n_1.reseller_id,
            n_1.balance,
            n_1.first_login_at,
            n_1.phone,
            count(*) OVER (PARTITION BY n_1.phone) AS phone_count
           FROM normalized n_1
        )
 SELECT n.user_id,
    n.phone
   FROM counted n
     JOIN auth.users u ON u.id = n.user_id
  WHERE n.status = 'active'::text AND n.reseller_id IS NULL AND n.first_login_at IS NULL AND u.last_sign_in_at IS NULL AND NOT is_staff(u.id) AND n.phone_count = 1 AND n.phone ~ '^[1-9][0-9]{9,14}$'::text AND u.email IS NOT NULL AND (u.raw_user_meta_data ? 'must_change_password'::text OR NULLIF(u.raw_user_meta_data ->> 'migrated_at'::text, ''::text) IS NOT NULL OR (EXISTS ( SELECT 1
           FROM migration_tracking t
          WHERE lower(t.email) = lower(u.email::text)))) AND NOT (EXISTS ( SELECT 1
           FROM migration_tracking t
          WHERE lower(t.email) = lower(u.email::text) AND t.contacted)) AND NOT EXISTS(select 1 from public.migration_whatsapp_consent_events e where (e.phone=n.phone or e.user_id=n.user_id) and not e.authorized) AND (n.phone NOT LIKE '55%' OR n.phone ~ '^55[1-9][0-9](9[0-9]{8}|[2-5][0-9]{7})$')
 AND NOT EXISTS (SELECT FROM public.whatsapp_messages m WHERE m.phone=n.phone AND m.direction='in' AND lower(trim(m.body)) ~ '^(sair|stop|cancelar|parar|descadastrar|remover|não quero receber|nao quero receber)')
 AND EXISTS (SELECT FROM public.migration_notice_20261214 b WHERE b.user_id=n.user_id and b.phone=n.phone));