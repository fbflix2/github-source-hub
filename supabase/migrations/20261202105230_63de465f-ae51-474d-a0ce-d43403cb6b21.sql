
CREATE INDEX IF NOT EXISTS idx_notifications_global_read_created ON public.notifications (global, read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_items_order_item_id ON public.stock_items (order_item_id) WHERE order_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_stock_items_parent_id ON public.stock_items (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_items_created_at ON public.order_items (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders (created_at DESC);

CREATE TABLE IF NOT EXISTS public.system_health_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  level text NOT NULL DEFAULT 'ok',
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  triggered_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.system_health_events TO authenticated;
GRANT ALL ON public.system_health_events TO service_role;
ALTER TABLE public.system_health_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read system health events" ON public.system_health_events
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
CREATE INDEX IF NOT EXISTS idx_system_health_events_created ON public.system_health_events (created_at DESC);

CREATE OR REPLACE FUNCTION public._system_health_snapshot()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_cron bigint := 0; v_net bigint := 0; v_db bigint := 0; v_logs_mb numeric; v_level text;
BEGIN
  BEGIN v_cron := pg_total_relation_size('cron.job_run_details'); EXCEPTION WHEN others THEN v_cron := 0; END;
  BEGIN v_net := pg_total_relation_size('net._http_response'); EXCEPTION WHEN others THEN v_net := 0; END;
  v_db := pg_database_size(current_database());
  v_logs_mb := round((v_cron + v_net) / 1048576.0, 1);
  v_level := CASE WHEN v_logs_mb >= 150 THEN 'critical' WHEN v_logs_mb >= 60 THEN 'warning' ELSE 'ok' END;
  RETURN jsonb_build_object(
    'level', v_level, 'logs_mb', v_logs_mb,
    'cron_logs_mb', round(v_cron / 1048576.0, 1),
    'http_logs_mb', round(v_net / 1048576.0, 1),
    'database_mb', round(v_db / 1048576.0, 1),
    'checked_at', now());
END; $$;
REVOKE ALL ON FUNCTION public._system_health_snapshot() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._system_cleanup_logs()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  BEGIN
    TRUNCATE cron.job_run_details;
  EXCEPTION WHEN others THEN
    BEGIN DELETE FROM cron.job_run_details WHERE start_time < now() - interval '1 day'; EXCEPTION WHEN others THEN NULL; END;
  END;
  BEGIN
    TRUNCATE net._http_response;
  EXCEPTION WHEN others THEN
    BEGIN DELETE FROM net._http_response WHERE created < now() - interval '1 hour'; EXCEPTION WHEN others THEN NULL; END;
  END;
  DELETE FROM public.system_health_events WHERE created_at < now() - interval '90 days';
END; $$;
REVOKE ALL ON FUNCTION public._system_cleanup_logs() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_system_health()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN public._system_health_snapshot() || jsonb_build_object(
    'last_cleanup_at', (SELECT max(created_at) FROM public.system_health_events WHERE kind = 'cleanup'),
    'last_alert_at', (SELECT max(created_at) FROM public.system_health_events WHERE kind = 'alert'));
END; $$;
REVOKE ALL ON FUNCTION public.admin_get_system_health() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_system_health() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_run_system_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_before jsonb; v_after jsonb;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  v_before := public._system_health_snapshot();
  PERFORM public._system_cleanup_logs();
  v_after := public._system_health_snapshot();
  INSERT INTO public.system_health_events (kind, level, details, triggered_by)
  VALUES ('cleanup', v_after->>'level', jsonb_build_object('before', v_before, 'after', v_after, 'source', 'manual'), auth.uid());
  RETURN jsonb_build_object('before', v_before, 'after', v_after);
END; $$;
REVOKE ALL ON FUNCTION public.admin_run_system_cleanup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_run_system_cleanup() TO authenticated;

CREATE OR REPLACE FUNCTION public.system_auto_maintenance()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_before jsonb; v_after jsonb;
BEGIN
  v_before := public._system_health_snapshot();
  IF v_before->>'level' IN ('warning','critical') THEN
    INSERT INTO public.system_health_events (kind, level, details) VALUES ('alert', v_before->>'level', v_before);
    PERFORM public.notify_admins_push(
      '⚠️ Sistema ficando pesado',
      'Registros internos em ' || (v_before->>'logs_mb') || ' MB. Limpeza automática executada — confira em Configurações.',
      '/admin/configuracoes', 'fbflix-system-health');
  END IF;
  PERFORM public._system_cleanup_logs();
  v_after := public._system_health_snapshot();
  INSERT INTO public.system_health_events (kind, level, details)
  VALUES ('cleanup', v_after->>'level', jsonb_build_object('before', v_before, 'after', v_after, 'source', 'auto'));
END; $$;
REVOKE ALL ON FUNCTION public.system_auto_maintenance() FROM PUBLIC, anon, authenticated;

SELECT public._system_cleanup_logs();
INSERT INTO public.system_health_events (kind, level, details)
VALUES ('cleanup', 'ok', jsonb_build_object('source', 'initial'));

ANALYZE public.notifications;
ANALYZE public.stock_items;
ANALYZE public.order_items;
ANALYZE public.orders;
