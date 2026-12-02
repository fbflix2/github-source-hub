
DROP POLICY IF EXISTS "Admins read system health events" ON public.system_health_events;
CREATE POLICY "Admins read system health events" ON public.system_health_events
  FOR SELECT TO authenticated USING ((SELECT public.has_role((SELECT auth.uid()), 'admin')));
