-- Keep scheduler authentication in Vault; never return the secret through RPC.
do $$
begin
 if not exists(select 1 from vault.secrets where name='migration_dispatch_cron_secret') then
   perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'migration_dispatch_cron_secret','Migration notification scheduler credential');
 end if;
end $$;
create function public.migration_dispatch_scheduler_check(p_secret text default null) returns boolean
language sql security definer set search_path='' as $$
 select exists(select 1 from vault.decrypted_secrets where name='migration_dispatch_cron_secret'
 and length(decrypted_secret)>=32 and (p_secret is null or (length(p_secret)>=32 and decrypted_secret=p_secret)));
$$;
revoke all on function public.migration_dispatch_scheduler_check(text) from public,anon,authenticated;
grant execute on function public.migration_dispatch_scheduler_check(text) to service_role;
create function public.migration_dispatch_start_verified() returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if not public.migration_dispatch_scheduler_check(null) then return false; end if;
 if not exists(select 1 from public.migration_dispatch_jobs j join public.migration_dispatch_candidates c on c.user_id=j.user_id and c.phone=j.phone where j.status='pending') then return false; end if;
 update public.migration_dispatch_control set enabled=true,updated_at=now() where singleton;
 return true;
end $$;
revoke all on function public.migration_dispatch_start_verified() from public,anon,authenticated;
grant execute on function public.migration_dispatch_start_verified() to service_role;