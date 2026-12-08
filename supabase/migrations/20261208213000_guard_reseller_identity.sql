ALTER TABLE public.resellers ADD COLUMN IF NOT EXISTS created_by_admin uuid;
CREATE OR REPLACE FUNCTION public.guard_reseller_identity_and_audit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF TG_OP = 'INSERT' THEN
   IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) AND coalesce(auth.role(),'') <> 'service_role' THEN
     RAISE EXCEPTION 'Criação de revendedor exige administrador' USING ERRCODE='42501';
   END IF;
   NEW.created_by_admin := auth.uid();
 ELSE
   IF NEW.user_id IS DISTINCT FROM OLD.user_id AND auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) AND coalesce(auth.role(),'') <> 'service_role' THEN
     RAISE EXCEPTION 'Alteração de titular exige administrador' USING ERRCODE='42501';
   END IF;
   NEW.created_by_admin := OLD.created_by_admin;
 END IF;
 IF NEW.status IN ('active','warning') AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=NEW.user_id) THEN
   RAISE EXCEPTION 'Revendedor ativo exige conta válida' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.guard_reseller_identity_and_audit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_guard_reseller_identity ON public.resellers;
CREATE TRIGGER trg_guard_reseller_identity BEFORE INSERT OR UPDATE ON public.resellers FOR EACH ROW EXECUTE FUNCTION public.guard_reseller_identity_and_audit();
CREATE OR REPLACE FUNCTION public.suspend_reseller_on_user_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 UPDATE public.resellers SET status='suspended' WHERE user_id=OLD.id AND status IN ('active','warning');
 RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION public.suspend_reseller_on_user_delete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_suspend_reseller_on_user_delete ON auth.users;
CREATE TRIGGER trg_suspend_reseller_on_user_delete BEFORE DELETE ON auth.users FOR EACH ROW EXECUTE FUNCTION public.suspend_reseller_on_user_delete();
DROP POLICY IF EXISTS "Reseller can create own record" ON public.resellers;
DROP POLICY IF EXISTS "Reseller can update own branding" ON public.resellers;
CREATE POLICY "Reseller can update own branding" ON public.resellers FOR UPDATE TO authenticated USING (user_id=auth.uid() AND status IN ('active','warning')) WITH CHECK (user_id=auth.uid() AND status IN ('active','warning'));
