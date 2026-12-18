-- FBFLIX Support closures approved for Christmas 2026 and New Year's Day 2027.
-- Continue the previous evening's window until Saturday's normal 09:00 reopening
-- so a contact is not sent the same notice again at midnight.
CREATE OR REPLACE FUNCTION public.wa_support_away_window(p_at timestamp with time zone)
 RETURNS TABLE(window_start timestamp without time zone, kind text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH local_clock AS (SELECT p_at AT TIME ZONE 'America/Sao_Paulo' AS t),
  p AS (SELECT t::date AS d,t::time AS h,extract(isodow FROM t)::int AS w FROM local_clock),
  holiday_window AS (
    SELECT p.*, CASE
      WHEN d IN (date '2026-12-25', date '2027-01-01') THEN (d-1)+time '18:00'
      WHEN d IN (date '2026-12-26', date '2027-01-02') AND h < time '09:00' THEN (d-2)+time '18:00'
    END AS holiday_start
    FROM p
  )
  SELECT CASE
    WHEN holiday_start IS NOT NULL THEN holiday_start
    WHEN w <= 5 AND h >= time '12:00' AND h < time '13:00' THEN d+time '12:00'
    WHEN w <= 5 AND h >= time '18:00' THEN d+time '18:00'
    WHEN w = 6 AND h >= time '12:00' THEN d+time '12:00'
    WHEN w = 7 THEN (d-1)+time '12:00'
    WHEN w = 1 AND h < time '09:00' THEN (d-2)+time '12:00'
    WHEN h < time '09:00' THEN (d-1)+time '18:00'
  END,
  CASE WHEN holiday_start IS NULL AND w <= 5 AND h >= time '12:00' AND h < time '13:00' THEN 'lunch' ELSE 'closed' END
  FROM holiday_window;
$function$;

DO $check$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (VALUES
(timestamp '2026-12-24 12:30','lunch',timestamp '2026-12-24 12:00'),
(timestamp '2026-12-24 18:00','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-25 00:00','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-25 09:00','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-25 12:30','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-25 23:59','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-26 08:59','closed',timestamp '2026-12-24 18:00'),
(timestamp '2026-12-26 09:00','closed',NULL::timestamp),
(timestamp '2026-12-26 12:00','closed',timestamp '2026-12-26 12:00'),
(timestamp '2026-12-27 12:30','closed',timestamp '2026-12-26 12:00'),
(timestamp '2027-01-01 00:00','closed',timestamp '2026-12-31 18:00'),
(timestamp '2027-01-01 12:30','closed',timestamp '2026-12-31 18:00'),
(timestamp '2027-01-02 08:59','closed',timestamp '2026-12-31 18:00'),
(timestamp '2027-01-02 09:00','closed',NULL::timestamp),
(timestamp '2027-01-08 12:30','lunch',timestamp '2027-01-08 12:00'),
(timestamp '2027-12-25 09:00','closed',NULL::timestamp)
    ) v(test_at, expected_kind, expected_window)
    CROSS JOIN LATERAL public.wa_support_away_window(v.test_at AT TIME ZONE 'America/Sao_Paulo') w
    WHERE w.kind IS DISTINCT FROM v.expected_kind
       OR w.window_start IS DISTINCT FROM v.expected_window
  ) THEN
    RAISE EXCEPTION 'FBFLIX support away holiday regression';
  END IF;
END;
$check$;
