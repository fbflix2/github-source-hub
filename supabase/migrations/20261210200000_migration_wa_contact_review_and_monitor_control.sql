create or replace function public.admin_migration_wa_contact_review(p_filter text default 'eligible',p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid(); base jsonb; result jsonb;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 if p_filter is null or p_filter not in ('eligible','contacted','revoked') or p_offset is null or p_offset<0 or p_offset>100000 then raise exception 'Filtro inválido'; end if;
 base:=public.staff_migration_contacts();
 with pending_raw as (
 select x->>'email' as email,x->>'full_name' as full_name,coalesce((x->>'contacted')::boolean,false) as contacted,regexp_replace(coalesce(x->'profile_data'->>'phone',''),'[^0-9]','','g') as digits
 from jsonb_array_elements(base->'pending_users') x
 ), pending as (
 select *,case when length(digits) in (10,11) then '55'||digits else digits end as phone from pending_raw
 ), latest as (
 select distinct on(phone) phone,user_id,authorized,created_at from public.migration_whatsapp_consent_events order by phone,event_seq desc
 ), reviewed as (
 select p.*,u.id as user_id,l.authorized,l.user_id as consent_user,l.created_at as consent_at,count(*) over(partition by p.phone) as phone_count
 from pending p left join auth.users u on lower(u.email)=lower(p.email) left join latest l on l.phone=p.phone
 ), filtered as (
 select full_name,email,contacted,consent_at,case when phone ~ '^[1-9][0-9]{9,14}$' then '••••'||right(phone,4) else null end as phone_hint
 from reviewed where case p_filter
 when 'eligible' then authorized is true and user_id=consent_user and not contacted and phone_count=1 and phone ~ '^[1-9][0-9]{9,14}$'
 when 'contacted' then contacted
 when 'revoked' then authorized is false
 else false end
 ), page as (
 select * from filtered order by lower(email),email,full_name nulls last limit 25 offset p_offset
 )
 select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce((select jsonb_agg(to_jsonb(page) order by lower(email),email,full_name nulls last) from page),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.admin_migration_wa_contact_review(text,integer) from public,anon,authenticated;
grant execute on function public.admin_migration_wa_contact_review(text,integer) to authenticated;
create table if not exists public.migration_wa_monitor_control (
 singleton boolean primary key default true check(singleton),
 paused boolean not null default false,
 updated_at timestamptz not null default now(),
 updated_by uuid
);
alter table public.migration_wa_monitor_control enable row level security;
revoke all on public.migration_wa_monitor_control from public,anon,authenticated;
insert into public.migration_wa_monitor_control(singleton) values(true) on conflict do nothing;
create or replace function public.admin_migration_wa_monitor_control(p_paused boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); result jsonb;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 if p_paused is not null then update public.migration_wa_monitor_control set paused=p_paused,updated_at=clock_timestamp(),updated_by=uid where singleton; end if;
 select jsonb_build_object('paused',paused,'updated_at',updated_at,'dispatch_enabled',false) into result from public.migration_wa_monitor_control where singleton;
 return result;
end $$;
revoke all on function public.admin_migration_wa_monitor_control(boolean) from public,anon,authenticated;
grant execute on function public.admin_migration_wa_monitor_control(boolean) to authenticated;
CREATE OR REPLACE FUNCTION public.migration_wa_monitor_tick()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare local_time timestamp:=now() at time zone 'America/Sao_Paulo';
begin
  if coalesce((select paused from public.migration_wa_monitor_control where singleton),true) then return; end if;
  if (extract(isodow from local_time)=1 and local_time::time<time '08:00') or (extract(isodow from local_time)=7 and local_time::time>=time '12:00') then return; end if;
  with pending_raw as (
    select u.id,coalesce(t.contacted,false) as contacted,regexp_replace(coalesce(p.phone,''),'[^0-9]','','g') as digits
    from auth.users u left join public.profiles p on p.user_id=u.id
    left join lateral (select mt.* from public.migration_tracking mt where lower(mt.email)=lower(u.email) order by mt.created_at,mt.id limit 1) t on true
    where u.email is not null and p.reseller_id is null and not public.is_staff(u.id) and p.first_login_at is null and u.last_sign_in_at is null
      and (u.raw_user_meta_data ? 'must_change_password' or nullif(u.raw_user_meta_data->>'migrated_at','') is not null or t.id is not null)
    union all
    select null::uuid,coalesce(t.contacted,false),'' from public.migration_tracking t
    where not exists(select 1 from auth.users u where lower(u.email)=lower(t.email))
  ), normalized as (
    select *,case when length(digits) in (10,11) then '55'||digits else digits end as phone from pending_raw
  ), latest as (
    select distinct on(phone) phone,user_id,authorized from public.migration_whatsapp_consent_events order by phone,event_seq desc
  ), base as (
    select n.*,l.authorized,l.user_id as consent_user,count(*) over(partition by n.phone) as phone_count
    from normalized n left join latest l on l.phone=n.phone
  )
  insert into public.migration_wa_monitor_snapshots(hour_bucket,pending,eligible,contacted,authorized)
  select date_trunc('hour',now()),count(*),count(*) filter(where authorized is true and id=consent_user and not contacted and phone_count=1 and phone ~ '^[1-9][0-9]{9,14}$'),count(*) filter(where contacted),count(*) filter(where authorized is true and id=consent_user) from base
  on conflict(hour_bucket) do update set checked_at=now(),pending=excluded.pending,eligible=excluded.eligible,contacted=excluded.contacted,authorized=excluded.authorized;
  delete from public.migration_wa_monitor_snapshots where hour_bucket<now()-interval '30 days';
end $function$;
