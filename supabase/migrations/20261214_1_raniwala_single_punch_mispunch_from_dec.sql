-- =============================================================
-- Raniwala: a finished day with a single punch is ALWAYS Mispunch,
-- from 1 Dec 2026 onward (14 Dec 2026).
--
-- This replaces 20261122_1_raniwala_single_punch_always_mispunch, which was held
-- back during November payroll and never applied. User, 14 Dec 2026: turn it on
-- from December; leave what happened in past months as it is.
--
-- So every part below stops at 2026-12-01 (c_from). Days before that keep the
-- old behaviour, and nothing in November or earlier is re-scored.
--
-- Rule (tenants with mark_single_punch_mispunch, i.e. Raniwala):
--   1. A "punch" is one that is not rejected. A rejected app Clock In plus one
--      device scan is a single punch.
--   2. The nightly jobs (raniwala-mispunch-midnight / -ot) sweep the whole
--      current month up to yesterday instead of yesterday only. A day changed
--      later (HR edit, a punch rejected) goes back to Mispunch the next night.
--      Leave / comp off / Pending Approval / holiday statuses are untouched (only
--      Present, Late, Half Day, Absent).
--   3. The recompute trigger keeps a Mispunch on a day with at most one
--      non-rejected punch (it used to count rejected punches too).
--   4. hr_edit_attendance_day: a finished day with only a Clock In is refused;
--      HR gives the Clock Out too (or no times at all).
--   5. December so far is re-scored to Mispunch (with an audit row as HR, and no
--      notices). On 14 Dec that is one day: emp 310, 5 Dec (rejected app Clock In
--      plus a device Clock Out, now Absent).
-- =============================================================

-- 1 + 2. Sweeps --------------------------------------------------------------
CREATE OR REPLACE FUNCTION mark_mispunches(p_date date)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
BEGIN
  IF p_date < DATE '2026-12-01' THEN
    RETURN 0;  -- the rule starts on 1 Dec 2026
  END IF;
  PERFORM set_config('app.punch_review', 'off', true);
  UPDATE attendance a
  SET status = 'Mispunch'
  FROM tenants t
  WHERE t.id = a.tenant_id
    AND t.mark_single_punch_mispunch
    AND a.date = p_date
    AND a.status IN ('Present','Late','Half Day','Absent')
    AND (SELECT count(*) FROM punches pu
          WHERE pu.attendance_id = a.id AND pu.approval_status <> 'rejected') = 1;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION mark_mispunches(date) FROM PUBLIC, anon, authenticated;

-- p_date is the day that just ended (IST yesterday). Every finished day of its
-- month from 1 Dec 2026 is checked again. The OT class split only matters for
-- p_date itself: earlier days are over for everyone, and the two nightly jobs
-- between them cover both classes.
CREATE OR REPLACE FUNCTION mark_mispunches_for(p_date date, p_overtime boolean)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
BEGIN
  PERFORM set_config('app.punch_review', 'off', true);
  PERFORM set_config('app.early_late_quiet', 'on', true);
  UPDATE attendance a
  SET status = 'Mispunch'
  FROM tenants t, profiles p
  WHERE t.id = a.tenant_id
    AND p.id = a.profile_id
    AND t.mark_single_punch_mispunch
    AND COALESCE(p.overtime_applicable, false) = p_overtime
    AND a.date BETWEEN GREATEST(date_trunc('month', p_date)::date, DATE '2026-12-01') AND p_date
    AND a.date < (now() AT TIME ZONE 'Asia/Kolkata')::date
    AND a.status IN ('Present','Late','Half Day','Absent')
    AND (SELECT count(*) FROM punches pu
          WHERE pu.attendance_id = a.id AND pu.approval_status <> 'rejected') = 1;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('app.early_late_quiet', 'off', true);
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION mark_mispunches_for(date, boolean) FROM PUBLIC, anon, authenticated;

-- 3. Recompute trigger: from 1 Dec its "keep Mispunch on a one-punch day" guard
-- counts non-rejected punches only. Earlier days keep counting every punch.
DO $$
DECLARE
  v_def text;
  v_old constant text := '(SELECT count(*) FROM punches WHERE attendance_id = NEW.id) <= 1';
  v_new constant text := '(SELECT count(*) FROM punches WHERE attendance_id = NEW.id
          AND (NEW.date < DATE ''2026-12-01'' OR approval_status <> ''rejected'')) <= 1';
BEGIN
  SELECT pg_get_functiondef('public.trg_recompute_attendance_from_punches()'::regprocedure) INTO v_def;
  IF position(v_new IN v_def) > 0 THEN
    RETURN;  -- already applied
  END IF;
  IF position(v_old IN v_def) = 0 THEN
    RAISE EXCEPTION 'trg_recompute_attendance_from_punches: Mispunch guard not found -- nothing changed';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $$;

-- 4. HR edit: from 1 Dec, no single-punch finished day for Mispunch tenants ----
DO $$
DECLARE
  v_def text;
  v_anchor constant text := '  IF v_grace THEN
    IF v_emp.mins IS NULL THEN';
  v_add constant text := '  -- 20261214_1: from 1 Dec 2026, a finished day with only a Clock In is a Mispunch.
  IF v_in IS NOT NULL AND v_out IS NULL AND p_date < v_today AND p_date >= DATE ''2026-12-01''
     AND (SELECT COALESCE(t.mark_single_punch_mispunch, false) FROM tenants t WHERE t.id = v_emp.tenant_id) THEN
    RAISE EXCEPTION ''A day with only a Clock In is a Mispunch. Give the Clock Out time too, or leave both times empty.'';
  END IF;

';
BEGIN
  SELECT pg_get_functiondef('public.hr_edit_attendance_day(uuid,date,text,text,text,text,text,boolean)'::regprocedure) INTO v_def;
  IF position('20261214_1' IN v_def) > 0 THEN
    RETURN;  -- already applied
  END IF;
  IF position(v_anchor IN v_def) = 0 THEN
    RAISE EXCEPTION 'hr_edit_attendance_day: anchor not found -- nothing changed';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_add || v_anchor);
END $$;

-- 5. December re-score -------------------------------------------------------
DO $$
DECLARE
  v_hr   constant uuid := 'e2a0476b-c353-485f-9964-6ceba8b726e7';  -- RANIWALA HR
  v_n    int;
BEGIN
  PERFORM set_config('app.punch_review', 'off', true);
  PERFORM set_config('app.early_late_quiet', 'on', true);

  WITH hit AS (
    SELECT a.id, a.tenant_id, a.profile_id, a.date, a.status, a.total_hours
      FROM attendance a
      JOIN tenants t ON t.id = a.tenant_id AND t.mark_single_punch_mispunch
     WHERE a.date >= DATE '2026-12-01'
       AND a.date < (now() AT TIME ZONE 'Asia/Kolkata')::date
       AND a.status IN ('Present','Late','Half Day','Absent')
       AND (SELECT count(*) FROM punches pu
             WHERE pu.attendance_id = a.id AND pu.approval_status <> 'rejected') = 1
  ), upd AS (
    UPDATE attendance a SET status = 'Mispunch', early_late_graced = false, early_late_flag = false
      FROM hit WHERE a.id = hit.id
    RETURNING a.id
  ), aud AS (
    INSERT INTO attendance_audit_log
      (tenant_id, attendance_id, profile_id, changed_by, date, action,
       old_status, new_status, old_hours, new_hours, reason)
    SELECT hit.tenant_id, hit.id, hit.profile_id, v_hr, hit.date, 'update',
           hit.status, 'Mispunch', hit.total_hours, hit.total_hours,
           'Single punch on the day: Mispunch (Raniwala rule, mandatory from 1 Dec 2026).'
      FROM hit JOIN upd ON upd.id = hit.id
    RETURNING 1
  )
  SELECT count(*) INTO v_n FROM aud;

  PERFORM set_config('app.early_late_quiet', 'off', true);
  RAISE NOTICE 'Raniwala December: % single-punch day(s) set to Mispunch', v_n;
END $$;
