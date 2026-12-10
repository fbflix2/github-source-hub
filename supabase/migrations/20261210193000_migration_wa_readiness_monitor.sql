create table if not exists public.migration_wa_monitor_snapshots (
  hour_bucket timestamptz primary key,
  checked_at timestamptz not null default now(),
  pending bigint not null,
  eligible bigint not null,
  contacted bigint not null,
  authorized bigint not null
);
alter table public.migration_wa_monitor_snapshots enable row level security;
revoke all on public.migration_wa_monitor_snapshots from public,anon,authenticated;
create or replace function public.migration_wa_monitor_tick()
returns void language plpgsql security invoker set search_path='' as $$
declare local_time timestamp:=now() at time zone 'America/Sao_Paulo';
begin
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
end $$;
revoke all on function public.migration_wa_monitor_tick() from public,anon,authenticated,service_role;
create or replace function public.admin_migration_wa_monitor_history()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid(); result jsonb;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 select coalesce(jsonb_agg(to_jsonb(s) order by s.hour_bucket desc),'[]'::jsonb) into result from (select * from public.migration_wa_monitor_snapshots order by hour_bucket desc limit 24) s;
 return result;
end $$;
revoke all on function public.admin_migration_wa_monitor_history() from public,anon,authenticated;
grant execute on function public.admin_migration_wa_monitor_history() to authenticated;
select cron.schedule('migration-wa-readiness-monitor','0 * * * *','select public.migration_wa_monitor_tick();');
select public.migration_wa_monitor_tick();