-- Raniwala half-day leave from 1 Nov 2026 (user, 4 Dec 2026): "half day
-- leave whoever taken in November show their half day leave, but if approved
-- then mark present if the employee is present another half, and if only
-- taken half day leave and not present another half means half day pay".
--
-- Replaces 20261128_1's rule for a day they did not come in on: it was a
-- 'Half Day' (the other half marked present, the day paid in full). Now:
--
--   * Approved half-day leave + worked the other half (punched, 4 h+): Present,
--     a full day's pay -- unchanged (20261031_1). An HR hand-set 'Half Day'
--     with no hours (HR says the other half was worked, e.g. Factory 11 Nov)
--     is Present too now; it was left as 'Half Day' (same pay either way).
--   * Approved half-day leave + not come in (no punch, Absent with no hours,
--     or 20261128_1's 'Half-day leave (auto)' row): a 'Leave' row, 0 h,
--     location 'Half-day leave (auto)' -- the web shows it as Half Day Leave
--     and lib/paidDays.js pays the leave half only: half a day's pay (none if
--     the half-day leave itself is unpaid).
--   * Both halves approved: a day of Leave, as before.
--
-- Raniwala only, from 1 Nov 2026 (October is paid), working days only (not
-- the employee's weekly off or an outlet holiday), one half approved, days
-- already over (IST). A punch arriving later re-scores the row from its
-- punches as before (trg_recompute_attendance_from_punches scores a half-day
-- leave date from its punches; this trigger then makes 4 h+ Present).
--
-- Backfill: every such November date is re-marked (13 dates on 4 Dec 2026,
-- all of them Earned Leave; 7 HR-set Half Days on 11 Nov become Present).

CREATE OR REPLACE FUNCTION public.trg_leave_overrides_attendance_status()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_halves int;
BEGIN
  IF EXISTS (
    SELECT 1 FROM leave_requests lr
    WHERE lr.profile_id = NEW.profile_id
      AND lr.status = 'Approved'
      AND NEW.date BETWEEN lr.start_date AND lr.end_date
      AND lr.half_day IS NULL
  ) AND NOT leave_day_worked(NEW.profile_id, NEW.date, NEW.id) THEN
    -- (20261024_6: unless they came in that day -- then it is scored from
    -- its punches like any working day, and HR decides on the leave.)
    NEW.status := 'Leave';
    NEW.total_hours := 0;
    RETURN NEW;
  END IF;

  -- Half-day leave (20261013_2): half leave, half work.
  SELECT count(DISTINCT lr.half_day) INTO v_halves
    FROM leave_requests lr
   WHERE lr.profile_id = NEW.profile_id AND lr.status = 'Approved'
     AND lr.half_day IS NOT NULL AND lr.start_date = NEW.date;
  IF v_halves = 0 THEN
    RETURN NEW;
  END IF;
  IF v_halves = 2 THEN
    NEW.status := 'Leave';
    NEW.total_hours := 0;
    RETURN NEW;
  END IF;

  -- 20261204_1 (Raniwala, from 1 Nov 2026): did not come in for the other
  -- half -- no hours and Absent, or the row raniwala_mark_half_leave_days
  -- writes (also its old 'Half Day' / 'Leave' rows): a day of Half Day Leave,
  -- stored as 'Leave' with 0 h. Paid half (lib/paidDays.js).
  IF NEW.date >= DATE '2026-11-01'
     AND COALESCE(NEW.total_hours, 0) = 0
     AND (NEW.status = 'Absent'
          OR (NEW.location = 'Half-day leave (auto)' AND NEW.status IN ('Half Day', 'Leave')))
     AND raniwala_is_tenant(NEW.tenant_id)
     AND employee_off_day_kind(NEW.profile_id, NEW.date) IS NULL THEN
    NEW.status := 'Leave';
    NEW.total_hours := 0;
    NEW.location := 'Half-day leave (auto)';
    NEW.early_late_flag := false;
    NEW.early_late_graced := false;
    NEW.monthly_allowance_used := false;
    RETURN NEW;
  END IF;

  -- record_leave_deduction upserts every date of an approved leave as
  -- 'Leave' with 0 hours. Not for a half day: no row until they punch (or
  -- raniwala_mark_half_leave_days marks the day), and a day already punched
  -- keeps what it had (its upsert goes on to the UPDATE branch below).
  IF NEW.status = 'Leave' AND TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM attendance a WHERE a.profile_id = NEW.profile_id AND a.date = NEW.date) THEN
      RETURN NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'Leave' AND OLD.status IS DISTINCT FROM 'Leave' THEN
    NEW.status := OLD.status;
    NEW.total_hours := OLD.total_hours;
  END IF;

  -- Came in for the leave half too (20261024_6): a full day's hours keep
  -- the day as punched, and HR decides on the half day of leave.
  IF NEW.status IN ('Present', 'Late')
     AND COALESCE(NEW.total_hours, 0) >= leave_full_day_hours(NEW.profile_id)
     AND leave_day_worked(NEW.profile_id, NEW.date, NEW.id) THEN
    RETURN NEW;
  END IF;

  -- Worked the other half (20261031_1): Present -- the leave covers the
  -- half they are off. Not Late, and no early-exit / late-arrival marks for
  -- the half they are on leave. (An HR-set Half Day with no hours, too.)
  IF NEW.status IN ('Present', 'Late', 'Half Day') THEN
    NEW.status := 'Present';
  END IF;
  NEW.early_late_flag := false;
  NEW.early_late_graced := false;
  NEW.monthly_allowance_used := false;
  RETURN NEW;
END;
$function$;

-- Half Day Leave rows for Raniwala's approved half-day leave dates in
-- p_from..p_to they did not come in on. Inserted as 'Absent' (an INSERT of
-- 'Leave' with no row is skipped by the trigger above), which the trigger
-- stores as 'Leave'. Returns how many rows it wrote or re-marked.
CREATE OR REPLACE FUNCTION public.raniwala_mark_half_leave_days(p_from date, p_to date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prev text := COALESCE(current_setting('app.regularize_apply', true), '');
  v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_n int := 0;
  v_m int := 0;
BEGIN
  PERFORM set_config('app.regularize_apply', 'on', true);

  WITH days AS (
    SELECT DISTINCT lr.tenant_id, lr.profile_id, lr.start_date AS date
      FROM leave_requests lr
      JOIN profiles p ON p.id = lr.profile_id
     WHERE lr.status = 'Approved' AND lr.half_day IS NOT NULL
       AND lr.start_date BETWEEN GREATEST(p_from, DATE '2026-11-01') AND LEAST(p_to, v_today - 1)
       AND raniwala_is_tenant(lr.tenant_id)
       AND (p.join_date IS NULL OR lr.start_date >= p.join_date)
       AND employee_off_day_kind(lr.profile_id, lr.start_date) IS NULL
       -- one half only, no full-day leave over the date
       AND (SELECT count(DISTINCT x.half_day) FROM leave_requests x
             WHERE x.profile_id = lr.profile_id AND x.status = 'Approved'
               AND x.half_day IS NOT NULL AND x.start_date = lr.start_date) = 1
       AND NOT EXISTS (SELECT 1 FROM leave_requests x
             WHERE x.profile_id = lr.profile_id AND x.status = 'Approved' AND x.half_day IS NULL
               AND lr.start_date BETWEEN x.start_date AND x.end_date)
  )
  INSERT INTO attendance (tenant_id, profile_id, date, status, total_hours, location, auto_marked)
  SELECT d.tenant_id, d.profile_id, d.date, 'Absent', 0, 'Half-day leave (auto)', true
    FROM days d
   WHERE NOT EXISTS (SELECT 1 FROM attendance a WHERE a.profile_id = d.profile_id AND a.date = d.date)
  ON CONFLICT (profile_id, date) DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- Absent with no hours, or an older auto row still 'Half Day': the trigger
  -- turns them into Half Day Leave ('Leave').
  UPDATE attendance a
     SET status = 'Absent'
    FROM leave_requests lr
   WHERE lr.profile_id = a.profile_id AND lr.start_date = a.date
     AND lr.status = 'Approved' AND lr.half_day IS NOT NULL
     AND COALESCE(a.total_hours, 0) = 0
     AND (a.status = 'Absent' OR (a.status = 'Half Day' AND a.location = 'Half-day leave (auto)'))
     AND a.date BETWEEN GREATEST(p_from, DATE '2026-11-01') AND LEAST(p_to, v_today - 1)
     AND raniwala_is_tenant(a.tenant_id)
     AND employee_off_day_kind(a.profile_id, a.date) IS NULL
     AND (SELECT count(DISTINCT x.half_day) FROM leave_requests x
           WHERE x.profile_id = a.profile_id AND x.status = 'Approved'
             AND x.half_day IS NOT NULL AND x.start_date = a.date) = 1;
  GET DIAGNOSTICS v_m = ROW_COUNT;

  PERFORM set_config('app.regularize_apply', v_prev, true);
  RETURN v_n + v_m;
END;
$function$;

REVOKE ALL ON FUNCTION public.raniwala_mark_half_leave_days(date, date) FROM PUBLIC, anon, authenticated;

-- Approval / HR edit / cancellation of a half-day leave: the old date's auto
-- row goes when no half-day leave holds it any more ('Leave' now, 'Half Day'
-- before this migration).
CREATE OR REPLACE FUNCTION public.trg_leave_half_day_attendance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prev text := COALESCE(current_setting('app.regularize_apply', true), '');
BEGIN
  IF NOT raniwala_is_tenant(NEW.tenant_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'Approved' AND OLD.half_day IS NOT NULL
     AND (NEW.status IS DISTINCT FROM 'Approved' OR NEW.half_day IS NULL
          OR NEW.start_date IS DISTINCT FROM OLD.start_date) THEN
    PERFORM set_config('app.regularize_apply', 'on', true);
    DELETE FROM attendance a
     WHERE a.profile_id = OLD.profile_id AND a.date = OLD.start_date
       AND a.status IN ('Half Day', 'Leave') AND a.auto_marked AND a.location = 'Half-day leave (auto)'
       AND COALESCE(a.total_hours, 0) = 0
       AND NOT EXISTS (SELECT 1 FROM punches pu WHERE pu.attendance_id = a.id)
       AND NOT EXISTS (SELECT 1 FROM leave_requests x
             WHERE x.id <> NEW.id AND x.profile_id = OLD.profile_id AND x.status = 'Approved'
               AND x.half_day IS NOT NULL AND x.start_date = OLD.start_date);
    PERFORM set_config('app.regularize_apply', v_prev, true);
  END IF;
  IF NEW.status = 'Approved' AND NEW.half_day IS NOT NULL THEN
    PERFORM raniwala_mark_half_leave_days(NEW.start_date, NEW.start_date);
  END IF;
  RETURN NULL;
END;
$function$;

-- Backfill: 1 Nov 2026 to yesterday.
SELECT raniwala_mark_half_leave_days(DATE '2026-11-01', (now() AT TIME ZONE 'Asia/Kolkata')::date - 1);

-- HR-set Half Days with no hours on a single half-day leave date (Factory,
-- 11 Nov): HR says the other half was worked, so Present (pay unchanged).
SELECT set_config('app.regularize_apply', 'on', true);
UPDATE attendance a
   SET status = 'Present'
 WHERE a.status = 'Half Day' AND COALESCE(a.total_hours, 0) = 0
   AND COALESCE(a.location, '') <> 'Half-day leave (auto)'
   AND a.date >= DATE '2026-11-01'
   AND raniwala_is_tenant(a.tenant_id)
   AND (SELECT count(DISTINCT lr.half_day) FROM leave_requests lr
         WHERE lr.profile_id = a.profile_id AND lr.status = 'Approved'
           AND lr.half_day IS NOT NULL AND lr.start_date = a.date) = 1
   AND NOT EXISTS (
     SELECT 1 FROM leave_requests lr
      WHERE lr.profile_id = a.profile_id AND lr.status = 'Approved'
        AND a.date BETWEEN lr.start_date AND lr.end_date AND lr.half_day IS NULL);
SELECT set_config('app.regularize_apply', '', true);
