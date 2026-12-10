-- Transactional migration notifications. Disabled until verified and explicitly started.
create table public.migration_dispatch_control (
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false,
 next_attempt_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
insert into public.migration_dispatch_control(singleton) values(true);
create table public.migration_dispatch_jobs (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null unique,
 phone text not null unique check(phone ~ '^[1-9][0-9]{9,14}$'),
 status text not null default 'pending' check(status in ('pending','processing','accepted','failed','unknown','skipped')),
 created_at timestamptz not null default now(),
 attempted_at timestamptz,
 accepted_at timestamptz,
 provider_id text,
 error_code text
);
alter table public.migration_dispatch_control enable row level security;
alter table public.migration_dispatch_jobs enable row level security;
revoke all on public.migration_dispatch_control,public.migration_dispatch_jobs from public,anon,authenticated;
grant select,insert,update on public.migration_dispatch_control,public.migration_dispatch_jobs to service_role;
create index migration_dispatch_pending_idx on public.migration_dispatch_jobs(created_at,id) where status='pending';
create view public.migration_dispatch_candidates with (security_invoker=true) as
with normalized as (
 select p.user_id,p.status,p.reseller_id,p.balance,p.first_login_at,
 case when trim(coalesce(p.phone,'')) like '+%' then regexp_replace(p.phone,'[^0-9]','','g')
 when length(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')) in (10,11) then '55'||regexp_replace(p.phone,'[^0-9]','','g')
 else regexp_replace(coalesce(p.phone,''),'[^0-9]','','g') end as phone
 from public.profiles p
), counted as (
 select n.*,count(*) over(partition by phone) as phone_count from normalized n
)
select n.user_id,n.phone from counted n join auth.users u on u.id=n.user_id
join lateral (select e.user_id,e.authorized from public.migration_whatsapp_consent_events e where e.phone=n.phone order by e.event_seq desc limit 1) a on a.user_id=n.user_id and a.authorized
where n.status='active' and n.reseller_id is null and n.first_login_at is null and u.last_sign_in_at is null
and not public.is_staff(u.id) and n.phone_count=1 and n.phone ~ '^[1-9][0-9]{9,14}$'
and u.email is not null
and (u.raw_user_meta_data ? 'must_change_password' or nullif(u.raw_user_meta_data->>'migrated_at','') is not null or exists(select 1 from public.migration_tracking t where lower(t.email)=lower(u.email)))
and not exists(select 1 from public.migration_tracking t where lower(t.email)=lower(u.email) and t.contacted)
and (coalesce(n.balance,0)>0 or exists(select 1 from public.subscriptions s where s.user_id=n.user_id and s.status='active') or exists(select 1 from public.safe_bm_vaults b where b.user_id=n.user_id and b.status='active' and b.billing_status='paid' and b.next_billing_at>now()));
revoke all on public.migration_dispatch_candidates from public,anon,authenticated,service_role;

create function public.admin_migration_dispatch(p_action text default 'status') returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); result jsonb; inserted integer:=0;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 if p_action='prepare' then
   insert into public.migration_dispatch_jobs(user_id,phone)
   select c.user_id,c.phone from public.migration_dispatch_candidates c on conflict do nothing;
   get diagnostics inserted=row_count;
 elsif p_action='pause' then
   update public.migration_dispatch_control set enabled=false,updated_at=now() where singleton;
 elsif p_action is distinct from 'status' then raise exception 'Ação inválida'; end if;
 select jsonb_build_object('enabled',ctl.enabled,'next_attempt_at',ctl.next_attempt_at,'inserted',inserted,
 'eligible',(select count(*) from public.migration_dispatch_candidates),
 'pending',(select count(*) from public.migration_dispatch_jobs where status='pending'),
 'processing',(select count(*) from public.migration_dispatch_jobs where status='processing'),
 'accepted',(select count(*) from public.migration_dispatch_jobs where status='accepted'),
 'failed',(select count(*) from public.migration_dispatch_jobs where status='failed'),
 'unknown',(select count(*) from public.migration_dispatch_jobs where status='unknown'),
 'skipped',(select count(*) from public.migration_dispatch_jobs where status='skipped'),
 'migrated_after',(select count(*) from public.migration_dispatch_jobs j join public.profiles p on p.user_id=j.user_id where j.status='accepted' and p.first_login_at>=j.accepted_at),
 'recent',(select coalesce(jsonb_agg(to_jsonb(x) order by x.attempted_at desc),'[]'::jsonb) from (select id,status,attempted_at,accepted_at,error_code,right(phone,4) as phone_hint from public.migration_dispatch_jobs where attempted_at is not null order by attempted_at desc limit 25)x))
 into result from public.migration_dispatch_control ctl where singleton;
 return result;
end $$;
revoke all on function public.admin_migration_dispatch(text) from public,anon,authenticated;
grant execute on function public.admin_migration_dispatch(text) to authenticated;

create function public.migration_dispatch_start(p_scheduler_secret text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if length(coalesce(p_scheduler_secret,''))<32 or not exists(select 1 from vault.decrypted_secrets where name='migration_dispatch_cron_secret' and decrypted_secret=p_scheduler_secret) then return false; end if;
 if not exists(select 1 from public.migration_dispatch_jobs j join public.migration_dispatch_candidates c on c.user_id=j.user_id and c.phone=j.phone where j.status='pending') then return false; end if;
 update public.migration_dispatch_control set enabled=true,updated_at=now() where singleton;
 return true;
end $$;
revoke all on function public.migration_dispatch_start(text) from public,anon,authenticated;
grant execute on function public.migration_dispatch_start(text) to service_role;

create function public.migration_dispatch_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare ctl public.migration_dispatch_control%rowtype; job public.migration_dispatch_jobs%rowtype; local_time timestamp:=now() at time zone 'America/Sao_Paulo';
begin
 select * into ctl from public.migration_dispatch_control where singleton for update;
 update public.migration_dispatch_jobs set status='unknown',error_code='worker_timeout' where status='processing' and attempted_at<now()-interval '5 minutes';
 if found then update public.migration_dispatch_control set enabled=false,updated_at=now() where singleton; return null; end if;
 if not ctl.enabled or ctl.next_attempt_at>now() then return null; end if;
 if (extract(isodow from local_time)=1 and local_time::time<time '08:00') or (extract(isodow from local_time)=7 and local_time::time>=time '12:00') then return null; end if;
 if exists(select 1 from public.migration_dispatch_jobs where status='processing') then return null; end if;
 if (select count(*) from public.migration_dispatch_jobs where attempted_at>now()-interval '1 hour')>=10 then return null; end if;
 update public.migration_dispatch_jobs j set status='skipped',error_code='no_longer_eligible' where j.status='pending' and not exists(select 1 from public.migration_dispatch_candidates c where c.user_id=j.user_id and c.phone=j.phone);
 select j.* into job from public.migration_dispatch_jobs j where j.status='pending' order by j.created_at,j.id limit 1 for update skip locked;
 if not found then update public.migration_dispatch_control set enabled=false,updated_at=now() where singleton; return null; end if;
 update public.migration_dispatch_jobs set status='processing',attempted_at=clock_timestamp() where id=job.id;
 update public.migration_dispatch_control set next_attempt_at=clock_timestamp()+interval '6 minutes',updated_at=now() where singleton;
 return jsonb_build_object('id',job.id,'phone',job.phone);
end $$;
revoke all on function public.migration_dispatch_claim() from public,anon,authenticated;
grant execute on function public.migration_dispatch_claim() to service_role;

create function public.migration_dispatch_recheck(p_id uuid) returns boolean
language sql security definer set search_path='' as $$
 select exists(select 1 from public.migration_dispatch_jobs j join public.migration_dispatch_candidates c on c.user_id=j.user_id and c.phone=j.phone cross join public.migration_dispatch_control ctl where j.id=p_id and j.status='processing' and ctl.enabled);
$$;
revoke all on function public.migration_dispatch_recheck(uuid) from public,anon,authenticated;
grant execute on function public.migration_dispatch_recheck(uuid) to service_role;
create function public.migration_dispatch_finish(p_id uuid,p_status text,p_provider_id text default null,p_error text default null) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_status is null or p_status not in ('accepted','failed','unknown','skipped') or (p_status='accepted' and nullif(p_provider_id,'') is null) then raise exception 'Resultado inválido'; end if;
 update public.migration_dispatch_jobs set status=p_status,provider_id=p_provider_id,error_code=left(p_error,100),accepted_at=case when p_status='accepted' then now() else null end where id=p_id and status='processing';
 if not found then return false; end if;
 if p_status in ('unknown','failed') then update public.migration_dispatch_control set enabled=false,updated_at=now() where singleton; end if;
 return true;
end $$;
revoke all on function public.migration_dispatch_finish(uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.migration_dispatch_finish(uuid,text,text,text) to service_role;
create function public.migration_dispatch_tick() returns void language plpgsql set search_path='' as $$
declare secret text;
begin
 if not exists(select 1 from public.migration_dispatch_control where singleton and enabled and next_attempt_at<=now()) then return; end if;
 select decrypted_secret into secret from vault.decrypted_secrets where name='migration_dispatch_cron_secret' limit 1;
 if length(coalesce(secret,''))<32 then return; end if;
 perform net.http_post(url:='https://mxnlerkeygfvdnznoxld.supabase.co/functions/v1/migration-official-dispatch',headers:=jsonb_build_object('Content-Type','application/json','x-migration-cron-secret',secret),body:='{"action":"tick"}'::jsonb,timeout_milliseconds:=45000);
end $$;
revoke all on function public.migration_dispatch_tick() from public,anon,authenticated,service_role;
select cron.schedule('migration-official-dispatch','* * * * *','select public.migration_dispatch_tick();');
