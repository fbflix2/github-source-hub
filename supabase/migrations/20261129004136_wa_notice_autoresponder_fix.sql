-- Preserve previous attempts while allowing one atomic claim per activation.
create or replace function public.wa_notice_phone_key(p_phone text)
returns text language sql immutable security invoker set search_path='' as $$
  select case
    when length(digits) in (10,11) then '55' || digits
    else digits
  end
  from (select regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') as digits) d;
$$;
revoke all on function public.wa_notice_phone_key(text) from public, anon, authenticated;
grant execute on function public.wa_notice_phone_key(text) to service_role;

alter table public.wa_new_contact_notice_attempts add column activation_at timestamptz;
alter table public.wa_new_contact_notice_attempts add column contact_key text;
update public.wa_new_contact_notice_attempts a
set activation_at=case when a.claimed_at >= s.activated_at then s.activated_at else a.claimed_at end,
    contact_key=public.wa_notice_phone_key(a.phone)
from public.wa_new_contact_notice_settings s where s.id=1;
-- Keep legacy rows even if local and international forms were both recorded.
with ranked as (
 select source_message_id,row_number() over(partition by activation_at,contact_key order by claimed_at desc,source_message_id) as rn
 from public.wa_new_contact_notice_attempts
)
update public.wa_new_contact_notice_attempts a set activation_at=a.claimed_at - interval '1 microsecond'
from ranked r where r.source_message_id=a.source_message_id and r.rn>1;
alter table public.wa_new_contact_notice_attempts alter column activation_at set not null;
alter table public.wa_new_contact_notice_attempts alter column contact_key set not null;
alter table public.wa_new_contact_notice_attempts drop constraint wa_new_contact_notice_attempts_pkey;
alter table public.wa_new_contact_notice_attempts add primary key(activation_at,contact_key);

create or replace function public.wa_claim_new_contact_notice(p_phone text,p_message_id text,p_event_at timestamptz,p_secret text)
returns text language plpgsql security invoker set search_path='' as $$
declare
 cfg public.wa_new_contact_notice_settings%rowtype;
 claimed text;
 phone_key text;
 local_key text;
 br_legacy text;
begin
 if p_phone is null or p_phone !~ '^[0-9]{8,15}$' or p_message_id is null or char_length(p_message_id) not between 1 and 200 then return null; end if;
 select * into cfg from public.wa_new_contact_notice_settings where id=1 and enabled and webhook_secret=p_secret for share;
 if not found or cfg.activated_at is null or p_event_at is null or p_event_at < cfg.activated_at or p_event_at < now()-interval '15 minutes' or p_event_at > now()+interval '30 seconds' then return null; end if;
 phone_key := public.wa_notice_phone_key(p_phone);
 local_key := case when phone_key like '55%' and length(phone_key) in (12,13) then substring(phone_key from 3) else phone_key end;
 -- Conservative exclusion of reseller clients, including Brazilian local and legacy mobile formats.
 br_legacy := case when phone_key ~ '^55[0-9]{2}9[0-9]{8}$' then substring(phone_key from 1 for 4)||substring(phone_key from 6)
                   when phone_key ~ '^55[0-9]{2}[6-9][0-9]{7}$' then substring(phone_key from 1 for 4)||'9'||substring(phone_key from 5)
                   else phone_key end;
 if exists (
   select 1 from public.profiles p
   where p.reseller_id is not null
   and (public.wa_notice_phone_key(p.phone) in (phone_key,br_legacy)
     or regexp_replace(coalesce(p.phone,''),'[^0-9]','','g') in (p_phone,local_key))
 ) then return null; end if;
 -- No CRM-history exclusion. The unique key is the atomic anti-spam guard.
 -- Failed/unknown attempts are not repeated within an activation: provider outcome may be ambiguous.
 insert into public.wa_new_contact_notice_attempts(phone,source_message_id,activation_at,contact_key)
 values(p_phone,p_message_id,cfg.activated_at,phone_key)
 on conflict do nothing returning phone into claimed;
 if claimed is null then return null; end if;
 return cfg.message;
end;
$$;
revoke all on function public.wa_claim_new_contact_notice(text,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.wa_claim_new_contact_notice(text,text,timestamptz,text) to service_role;
