-- Stock search is an administrative operation, never an anonymous/customer data source.
CREATE OR REPLACE FUNCTION public.search_stock_items_global(q text)
RETURNS TABLE(id uuid,name text,type text,identification text,status text,data jsonb,created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT s.id,s.name,s.type,s.identification,s.status,s.data,s.created_at
 FROM public.stock_items s
 WHERE auth.uid() IS NOT NULL AND public.is_staff(auth.uid()) AND signup_security.current_allowed()
   AND s.deleted_at IS NULL AND length(trim(q)) BETWEEN 1 AND 500
   AND (s.name ILIKE '%'||q||'%' OR s.identification ILIKE '%'||q||'%' OR s.identification_link ILIKE '%'||q||'%' OR s.data::text ILIKE '%'||q||'%')
 ORDER BY s.created_at DESC LIMIT 50
$$;
REVOKE ALL ON FUNCTION public.search_stock_items_global(text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.search_stock_items_global(text) TO authenticated;