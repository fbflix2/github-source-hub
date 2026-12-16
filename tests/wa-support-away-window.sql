-- Run after the migration in a test database; does not send or write records.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (VALUES
      ('2026-12-16 12:00-03'::timestamptz, '2026-12-16 12:00'::timestamp, 'lunch'::text),
      ('2026-12-16 12:59-03'::timestamptz, '2026-12-16 12:00'::timestamp, 'lunch'),
      ('2026-12-16 13:00-03'::timestamptz, NULL::timestamp, 'closed'),
      ('2026-12-16 17:59-03'::timestamptz, NULL::timestamp, 'closed'),
      ('2026-12-16 18:00-03'::timestamptz, '2026-12-16 18:00'::timestamp, 'closed'),
      ('2026-12-19 08:59-03'::timestamptz, '2026-12-18 18:00'::timestamp, 'closed'),
      ('2026-12-19 09:00-03'::timestamptz, NULL::timestamp, 'closed'),
      ('2026-12-19 12:00-03'::timestamptz, '2026-12-19 12:00'::timestamp, 'closed'),
      ('2026-12-20 12:05-03'::timestamptz, '2026-12-19 12:00'::timestamp, 'closed'),
      ('2026-12-21 08:59-03'::timestamptz, '2026-12-19 12:00'::timestamp, 'closed'),
      ('2026-12-21 09:00-03'::timestamptz, NULL::timestamp, 'closed')
    ) t(at,expected,expected_kind)
    CROSS JOIN LATERAL public.wa_support_away_window(t.at) actual
    WHERE actual.window_start IS DISTINCT FROM t.expected OR actual.kind IS DISTINCT FROM t.expected_kind
  ) THEN RAISE EXCEPTION 'unexpected support schedule'; END IF;
END $$;
