alter table public.migration_whatsapp_consent_events add column if not exists event_seq bigint generated always as identity;
alter table public.migration_whatsapp_consent_events alter column created_at set default clock_timestamp();
create index if not exists migration_wa_consent_seq_idx on public.migration_whatsapp_consent_events(phone,event_seq desc);
CREATE OR REPLACE FUNCTION public.admin_migration_wa_readiness()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare uid uuid:=auth.uid(); base jsonb; result jsonb;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 base:=public.staff_migration_contacts();
 with pending_raw as (
 select x->>'email' as email,coalesce((x->>'contacted')::boolean,false) as contacted,regexp_replace(coalesce(x->'profile_data'->>'phone',''),'[^0-9]','','g') as digits
 from jsonb_array_elements(base->'pending_users') x
 ), pending as (
 select *,case when length(digits) in (10,11) then '55'||digits else digits end as phone from pending_raw
 ), latest as (
 select distinct on(phone) phone,user_id,authorized from public.migration_whatsapp_consent_events order by phone,event_seq desc
 ), eligible as (
 select p.*,u.id as user_id,l.authorized,l.user_id as consent_user,count(*) over(partition by p.phone) as phone_count
 from pending p left join auth.users u on lower(u.email)=lower(p.email) left join latest l on l.phone=p.phone
 )
 select jsonb_build_object('pending',count(*),'contacted',count(*) filter(where contacted),'valid_phone',count(*) filter(where phone ~ '^[1-9][0-9]{9,14}$'),'authorized',count(*) filter(where authorized is true and user_id=consent_user),'revoked',count(*) filter(where authorized is false),'eligible',count(*) filter(where authorized is true and user_id=consent_user and not contacted and phone_count=1 and phone ~ '^[1-9][0-9]{9,14}$'),'missing_consent',count(*) filter(where authorized is null or (authorized is true and user_id is distinct from consent_user)),'enabled',false,'official_channel_verified',false,'hourly_limit',10,'sent',0) into result from eligible;
 return result;
end $function$;