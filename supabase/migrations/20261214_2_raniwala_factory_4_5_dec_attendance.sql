-- =============================================================
-- Raniwala Factory, 4 and 5 Dec 2026: attendance from HR's list
-- (14 Dec 2026, "4th & 5th December 2026.xlsx").
--
-- User: "for raniwala 4th dec and 5th dec according to the list i am sharing
-- for factory outlet only mark them absent and half day accordingly and rest
-- of them all factory outlet members will be present on 4th and 5th dec".
--
-- The device lost punches on these two days (4 Dec: morning in-punch only,
-- 5 Dec: evening punch only, many staff with no row), so most of the factory
-- showed Mispunch or nothing.
--
-- Every day is written through hr_edit_attendance_day as the Raniwala HR
-- account (e2a0476b, as 20261118_2): an HR hand edit with an audit row and a
-- notice to the employee, exactly what HR's Employee Calendar edit does.
--   * A  -> Absent (no punches).
--   * HF -> Half Day, in at the shift start, out at the time on the list.
--   * Everyone else at the Factory Staff outlet -> Present, in = the device
--     in-punch of the day if there is one before noon, else the shift start;
--     out = the device punch from 15:00 if there is one, else the shift end.
-- Left as they are:
--   * L on the list (502 on 4 Dec, 733 on 5 Dec): approved Earned Leave.
--   * Any day on an approved full-day leave (740 Comp Off 4 Dec, 87 Comp Off
--     5 Dec).
--   * Days already Present.
--   * Staff not on the list who have not come in on any December day other
--     than 4/5 Dec or not since 2 Dec (698, 793, 622, 671): not marked
--     Present on a day they are not on the list.
-- Pending leave requests are not touched (49 Unpaid Leave 1-5 Dec, 685
-- Earned Leave 4 Dec).
-- =============================================================

DO $$
DECLARE
  v_hr      constant uuid := 'e2a0476b-c353-485f-9964-6ceba8b726e7';
  v_tenant  uuid;
  v_factory uuid;
  r         RECORD;
  v_in      time;
  v_out     time;
  v_res     jsonb;
  v_abs     int := 0;
  v_half    int := 0;
  v_pres    int := 0;
  v_skip    text[] := '{}';
  v_bad     text;
BEGIN
  SELECT id INTO STRICT v_tenant FROM tenants WHERE company_name ILIKE '%Raniwala%';
  SELECT id INTO STRICT v_factory FROM outlets WHERE tenant_id = v_tenant AND name = 'Factory Staff';

  CREATE TEMP TABLE hr_list(d date, code text, mark text, out_at time) ON COMMIT DROP;
  INSERT INTO hr_list VALUES
    ('2026-12-04','199','HF','13:54'), ('2026-12-04','671','A',NULL), ('2026-12-04','49','A',NULL),
    ('2026-12-04','502','L',NULL),     ('2026-12-04','794','A',NULL), ('2026-12-04','756','A',NULL),
    ('2026-12-04','770','A',NULL),     ('2026-12-04','777','A',NULL), ('2026-12-04','802','A',NULL),
    ('2026-12-04','622','A',NULL),     ('2026-12-04','684','HF','13:30'), ('2026-12-04','577','A',NULL),
    ('2026-12-04','768','A',NULL),     ('2026-12-04','538','HF','14:00'),
    ('2026-12-05','86','A',NULL),      ('2026-12-05','718','A',NULL), ('2026-12-05','716','HF','14:00'),
    ('2026-12-05','49','A',NULL),      ('2026-12-05','772','A',NULL), ('2026-12-05','778','A',NULL),
    ('2026-12-05','740','A',NULL),     ('2026-12-05','733','L',NULL), ('2026-12-05','794','A',NULL),
    ('2026-12-05','756','A',NULL),     ('2026-12-05','664','HF','14:00'), ('2026-12-05','802','A',NULL),
    ('2026-12-05','661','HF','14:00'), ('2026-12-05','685','A',NULL), ('2026-12-05','738','HF','14:00'),
    ('2026-12-05','577','A',NULL),     ('2026-12-05','768','A',NULL);

  -- Every code on the list is one active Factory Staff employee.
  SELECT string_agg(DISTINCT l.code, ', ') INTO v_bad FROM hr_list l
   WHERE (SELECT count(*) FROM profiles p
           WHERE p.tenant_id = v_tenant AND p.employee_id = l.code AND p.outlet_id = v_factory
             AND COALESCE(p.status, 'Active') <> 'Inactive') <> 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Not one active Factory Staff employee for code(s): % -- nothing changed', v_bad;
  END IF;

  -- Act as the Raniwala HR account for this transaction only.
  PERFORM set_config('request.jwt.claim.sub', v_hr::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_hr, 'role', 'authenticated')::text, true);

  FOR r IN
    SELECT p.id, p.employee_id, d.d,
           l.mark, l.out_at, a.id AS att_id, a.status AS att_status,
           COALESCE(s.start_time, '09:30')::time AS s_start,
           COALESCE(s.end_time, '18:00')::time AS s_end
      FROM profiles p
      CROSS JOIN (VALUES ('2026-12-04'::date), ('2026-12-05'::date)) d(d)
      LEFT JOIN hr_list l ON l.d = d.d AND l.code = p.employee_id
      LEFT JOIN attendance a ON a.profile_id = p.id AND a.date = d.d
      LEFT JOIN shifts s ON s.id = p.shift_id
     WHERE p.tenant_id = v_tenant AND p.outlet_id = v_factory
       AND COALESCE(p.status, 'Active') <> 'Inactive'
       AND (p.join_date IS NULL OR p.join_date <= d.d)
     ORDER BY d.d, p.employee_id
  LOOP
    CONTINUE WHEN r.mark = 'L';
    -- Approved full-day leave on the day stays.
    CONTINUE WHEN EXISTS (SELECT 1 FROM leave_requests lr
                           WHERE lr.profile_id = r.id AND lr.status = 'Approved' AND lr.half_day IS NULL
                             AND r.d BETWEEN lr.start_date AND lr.end_date);

    IF r.mark = 'A' THEN
      PERFORM hr_edit_attendance_day(r.id, r.d, 'Absent', NULL, NULL,
        format('Factory, %s: absent as per HR''s attendance list', to_char(r.d, 'DD Mon')), NULL, false);
      v_abs := v_abs + 1;

    ELSIF r.mark = 'HF' THEN
      PERFORM hr_edit_attendance_day(r.id, r.d, 'Half Day', to_char(r.s_start, 'HH24:MI'), to_char(r.out_at, 'HH24:MI'),
        format('Factory, %s: half day as per HR''s attendance list (left at %s)', to_char(r.d, 'DD Mon'),
               to_char(r.out_at, 'HH12:MI AM')), NULL, false);
      v_half := v_half + 1;

    ELSE
      CONTINUE WHEN r.att_status = 'Present';
      -- Not working at all lately: not marked Present on a day off the list.
      IF NOT EXISTS (SELECT 1 FROM attendance a2
                      WHERE a2.profile_id = r.id AND a2.date BETWEEN '2026-12-03' AND '2026-12-14'
                        AND a2.date NOT IN ('2026-12-04', '2026-12-05') AND a2.status <> 'Absent')
         AND NOT EXISTS (SELECT 1 FROM punches pu WHERE pu.attendance_id = r.att_id AND pu.approval_status = 'approved') THEN
        v_skip := v_skip || (r.employee_id || ' ' || to_char(r.d, 'DD Mon'));
        CONTINUE;
      END IF;

      SELECT min(pu.punch_time::time) FILTER (WHERE pu.punch_time::time < '12:00'),
             max(pu.punch_time::time) FILTER (WHERE pu.punch_time::time >= '15:00')
        INTO v_in, v_out
        FROM punches pu
       WHERE pu.attendance_id = r.att_id AND pu.approval_status = 'approved' AND NOT COALESCE(pu.next_day, false);

      PERFORM hr_edit_attendance_day(r.id, r.d, 'Present',
        to_char(COALESCE(v_in, r.s_start), 'HH24:MI'), to_char(COALESCE(v_out, r.s_end), 'HH24:MI'),
        format('Factory, %s: present as per HR''s attendance list (device missed punches)', to_char(r.d, 'DD Mon')),
        NULL, false);
      v_pres := v_pres + 1;
    END IF;
  END LOOP;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '', true);

  RAISE NOTICE 'Raniwala Factory 4-5 Dec: % Absent, % Half Day, % Present; not marked (no December work): %',
    v_abs, v_half, v_pres, COALESCE(array_to_string(v_skip, ', '), '-');
END $$;
