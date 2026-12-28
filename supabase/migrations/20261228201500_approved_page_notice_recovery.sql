-- Recover explicitly approved legacy page-delivery logs without re-confirming assets.
create table if not exists page_delivery_private.notice_recovery_claims(
  log_id uuid primary key references public.whatsapp_logs(id),
  token uuid not null,
  expires_at timestamptz not null,
  claimed_at timestamptz
);
revoke all on table page_delivery_private.notice_recovery_claims from public,anon,authenticated,service_role;
create or replace function public.claim_approved_page_notice_recovery(p_log uuid,p_token uuid)
returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  l public.whatsapp_logs%rowtype;
  o public.orders%rowtype;
  p public.profiles%rowtype;
  verified_qty integer;
  verified_n integer;
begin
  if not exists(select 1 from page_delivery_private.notice_recovery_claims c where c.log_id=p_log and c.token=p_token and c.expires_at>now() and c.claimed_at is null for update) then return null; end if;
  select * into l from public.whatsapp_logs where id=p_log for update;
  if l.id is null or l.status is distinct from 'pending' or l.event_key is distinct from 'page_delivered'
    or l.message_type is distinct from 'text' or l.wapi_message_id is not null or l.delivered_at is not null or l.read_at is not null
    or l.metadata->>'recovery_20261228' is distinct from 'true' or l.message_sent is null or length(l.message_sent)>1500
    or jsonb_typeof(l.metadata->'page_request_ids') is distinct from 'array' then return null; end if;
  select * into o from public.orders where code=l.metadata->>'order_code' and user_id=l.user_id for update;
  if o.id is null or o.status is distinct from 'completed' or o.reseller_id is not null or not coalesce(public.asset_order_payment_proof(o.id),false) then return null; end if;
  select * into p from public.profiles where user_id=l.user_id;
  -- Only the explicitly authorized Brazilian legacy notices are accepted here.
  if p.user_id is null or p.status is distinct from 'active' or regexp_replace(l.phone,'[^0-9]','','g') is distinct from ('55'||regexp_replace(p.phone,'[^0-9]','','g'))
    or regexp_replace(l.phone,'[^0-9]','','g') !~ '^55[0-9]{11}$' then return null; end if;
  select count(*),coalesce(sum(r.quantity),0) into verified_n,verified_qty
  from public.page_requests r where r.user_id=l.user_id and r.order_code=o.code and r.status='confirmed' and r.confirmed_at is not null
    and r.id::text in(select jsonb_array_elements_text(l.metadata->'page_request_ids'));
  if verified_n<>jsonb_array_length(l.metadata->'page_request_ids') or verified_qty::text is distinct from l.metadata->>'quantity' then return null; end if;
  if exists(select 1 from public.whatsapp_logs x where x.id<>l.id and x.user_id=l.user_id and x.event_key=l.event_key and x.metadata->>'order_code'=o.code and x.status in ('sent','delivered','read')) then return null; end if;
  if exists(select 1 from public.whatsapp_messages x where x.direction='out' and x.body=l.message_sent and regexp_replace(x.phone,'[^0-9]','','g')=regexp_replace(l.phone,'[^0-9]','','g')) then return null; end if;
  update page_delivery_private.notice_recovery_claims set claimed_at=now() where log_id=p_log;
  return jsonb_build_object('phone',regexp_replace(l.phone,'[^0-9]','','g'),'message',l.message_sent);
end $$;
revoke all on function public.claim_approved_page_notice_recovery(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_approved_page_notice_recovery(uuid,uuid) to service_role;

create or replace function public.finish_approved_page_notice_recovery(p_log uuid,p_token uuid,p_status text,p_provider_id text)
returns boolean language plpgsql security definer set search_path='' as $$
declare l public.whatsapp_logs%rowtype;
begin
  if p_status not in ('sent','failed','unknown') or not exists(select 1 from page_delivery_private.notice_recovery_claims c where c.log_id=p_log and c.token=p_token and c.claimed_at is not null for update) then return false; end if;
  update public.whatsapp_logs set status=p_status,wapi_message_id=p_provider_id,error_message=case p_status when 'unknown' then 'Provider acceptance uncertain; no automatic retry.' when 'failed' then 'Provider denied notice.' else null end,updated_at=now()
  where id=p_log and status='pending' returning * into l;
  if l.id is null then return false; end if;
  if p_status='sent' and p_provider_id is not null then
    insert into public.whatsapp_messages(phone,chat_id,wapi_message_id,direction,from_me,body,message_type,status)
    values(l.phone,regexp_replace(l.phone,'[^0-9]','','g')||'@s.whatsapp.net',p_provider_id,'out',true,l.message_sent,'text','sent') on conflict do nothing;
  end if;
  return true;
end $$;
revoke all on function public.finish_approved_page_notice_recovery(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.finish_approved_page_notice_recovery(uuid,uuid,text,text) to service_role;
