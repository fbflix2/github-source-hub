create table if not exists public.migration_whatsapp_consent_events (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 phone text not null check (phone ~ '^[1-9][0-9]{9,14}$'),
 authorized boolean not null,
 evidence_ref text not null check (length(trim(evidence_ref)) between 8 and 500),
 recorded_by uuid not null,
 created_at timestamptz not null default now()
);
alter table public.migration_whatsapp_consent_events enable row level security;
revoke all on public.migration_whatsapp_consent_events from public,anon,authenticated;
create index if not exists migration_wa_consent_phone_idx on public.migration_whatsapp_consent_events(phone,created_at desc,id desc);
create or replace function public.admin_migration_wa_record_consent(p_email text,p_authorized boolean,p_evidence text)
returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=auth.uid(); target uuid; v_phone text; n integer;
begin
 if uid is null or not public.has_role(uid,'admin'::public.app_role) then raise exception 'Acesso reservado à administração' using errcode='42501'; end if;
 if p_authorized is null or length(trim(coalesce(p_evidence,''))) not between 8 and 500 then raise exception 'Informe a referência do consentimento ou descadastro'; end if;
 select count(*),min(u.id::text)::uuid,min(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g')) into n,target,v_phone from auth.users u join public.profiles p on p.user_id=u.id where lower(u.email)=lower(trim(p_email)) and not public.is_staff(u.id) and p.reseller_id is null;
 if n<>1 or v_phone is null or v_phone='' then raise exception 'Cliente ou telefone não localizado'; end if;
 if length(v_phone) in (10,11) then v_phone:='55'||v_phone; end if;
 if v_phone !~ '^[1-9][0-9]{9,14}$' then raise exception 'Telefone inválido'; end if;
 insert into public.migration_whatsapp_consent_events(user_id,phone,authorized,evidence_ref,recorded_by) values(target,v_phone,p_authorized,trim(p_evidence),uid);
end $$;
revoke all on function public.admin_migration_wa_record_consent(text,boolean,text) from public,anon,authenticated;
grant execute on function public.admin_migration_wa_record_consent(text,boolean,text) to authenticated;
create or replace function public.admin_migration_wa_readiness()
returns jsonb language plpgsql stable security definer set search_path='' as $$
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
 select distinct on(phone) phone,user_id,authorized from public.migration_whatsapp_consent_events order by phone,created_at desc,id desc
 ), eligible as (
 select p.*,u.id as user_id,l.authorized,l.user_id as consent_user,count(*) over(partition by p.phone) as phone_count
 from pending p left join auth.users u on lower(u.email)=lower(p.email) left join latest l on l.phone=p.phone
 )
 select jsonb_build_object('pending',count(*),'contacted',count(*) filter(where contacted),'valid_phone',count(*) filter(where phone ~ '^[1-9][0-9]{9,14}$'),'authorized',count(*) filter(where authorized is true and user_id=consent_user),'revoked',count(*) filter(where authorized is false),'eligible',count(*) filter(where authorized is true and user_id=consent_user and not contacted and phone_count=1 and phone ~ '^[1-9][0-9]{9,14}$'),'missing_consent',count(*) filter(where authorized is null or (authorized is true and user_id is distinct from consent_user)),'enabled',false,'official_channel_verified',false,'hourly_limit',10,'sent',0) into result from eligible;
 return result;
end $$;
revoke all on function public.admin_migration_wa_readiness() from public,anon,authenticated;
grant execute on function public.admin_migration_wa_readiness() to authenticated;