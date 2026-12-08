-- Only administrators may create reseller records via the authenticated API.
DROP POLICY IF EXISTS "Reseller can create own record" ON public.resellers;
