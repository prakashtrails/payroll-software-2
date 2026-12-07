-- Scenario test for 20261205_1_approval_workflow_engine.sql.
--
-- LOCAL ONLY: it creates its own companies and people, so run it on a
-- throwaway Postgres that has the fixture schema (tables + auth.uid() /
-- my_role() stand-ins), never on the live project:
--
--   docker run -d --name crewcore-wf-test -e POSTGRES_PASSWORD=test postgres:17-alpine
--   docker exec -i crewcore-wf-test psql -U postgres < supabase/tests/approval_workflow_engine_local_fixture.sql
--   docker exec -i crewcore-wf-test psql -U postgres < supabase/migrations/20261205_1_approval_workflow_engine.sql
--   docker exec -i crewcore-wf-test psql -U postgres < supabase/tests/approval_workflow_engine_local_test.sql
--
-- Every check raises on failure; the last line prints ALL WORKFLOW CHECKS PASSED.
\set ON_ERROR_STOP on
SET client_min_messages = warning;

CREATE TABLE t_results (n serial, name text);
CREATE OR REPLACE FUNCTION t_ok(p_cond boolean, p_name text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF p_cond IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
  INSERT INTO t_results (name) VALUES (p_name);
END $$;
CREATE OR REPLACE FUNCTION t_expect_error(p_sql text, p_like text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM ILIKE '%' || p_like || '%' THEN RETURN; END IF;
    RAISE EXCEPTION 'expected error like "%", got "%"', p_like, SQLERRM;
  END;
  RAISE EXCEPTION 'expected error like "%", but it worked: %', p_like, p_sql;
END $$;
GRANT EXECUTE ON FUNCTION t_expect_error(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION t_ok(boolean, text) TO authenticated;
CREATE OR REPLACE FUNCTION t_as(p_user uuid) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, false) $$;
-- Shorthands for the people below.
CREATE OR REPLACE FUNCTION t_id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT (CASE p
    WHEN 'A' THEN 'aaaaaaaa-0000-0000-0000-000000000001' WHEN 'B' THEN 'aaaaaaaa-0000-0000-0000-000000000002'
    WHEN 'hr1' THEN '10000000-0000-0000-0000-000000000001' WHEN 'hr2' THEN '10000000-0000-0000-0000-000000000002'
    WHEN 'mgr' THEN '10000000-0000-0000-0000-000000000003' WHEN 'skip' THEN '10000000-0000-0000-0000-000000000004'
    WHEN 'hod' THEN '10000000-0000-0000-0000-000000000005' WHEN 'emp' THEN '10000000-0000-0000-0000-000000000006'
    WHEN 'emp2' THEN '10000000-0000-0000-0000-000000000007' WHEN 'deleg' THEN '10000000-0000-0000-0000-000000000008'
    WHEN 'emp3' THEN '10000000-0000-0000-0000-000000000009'
    WHEN 'bhr' THEN '20000000-0000-0000-0000-000000000001' WHEN 'bemp' THEN '20000000-0000-0000-0000-000000000002'
  END)::uuid $$;
GRANT EXECUTE ON FUNCTION t_id(text) TO authenticated;

INSERT INTO tenants (id, company_name) VALUES (t_id('A'), 'Engine Co'), (t_id('B'), 'Untouched Co');
INSERT INTO profiles (id, tenant_id, first_name, role, department, manager_id, hod_id) VALUES
  (t_id('hr1'),  t_id('A'), 'Hema HR',    'admin',    'HR',    NULL,         NULL),
  (t_id('hr2'),  t_id('A'), 'Harsh HR',   'admin',    'HR',    NULL,         NULL),
  (t_id('skip'), t_id('A'), 'Sana Skip',  'manager',  'Sales', NULL,         NULL),
  (t_id('mgr'),  t_id('A'), 'Manoj Mgr',  'manager',  'Sales', t_id('skip'), NULL),
  (t_id('hod'),  t_id('A'), 'Hari HOD',   'hod',      'Sales', NULL,         NULL),
  (t_id('emp'),  t_id('A'), 'Esha Emp',   'employee', 'Sales', t_id('mgr'),  t_id('hod')),
  (t_id('emp2'), t_id('A'), 'Eshan Emp',  'employee', 'Ops',   t_id('mgr'),  NULL),
  (t_id('deleg'),t_id('A'), 'Dev Deleg',  'manager',  'Sales', NULL,         NULL),
  (t_id('emp3'), t_id('A'), 'Ekta NoMgr', 'employee', 'Ops',   NULL,         NULL),
  (t_id('bhr'),  t_id('B'), 'Bina HR',    'admin',    'HR',    NULL,         NULL),
  (t_id('bemp'), t_id('B'), 'Bala Emp',   'employee', 'Ops',   t_id('bhr'),  NULL);

CREATE OR REPLACE FUNCTION t_req(p_who text, p_days_back int, p_status text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  INSERT INTO regularize_requests (tenant_id, profile_id, date, clock_in_time, clock_out_time, reason, status)
  SELECT tenant_id, id, current_date - p_days_back, '09:30', '18:30', 'forgot', COALESCE(p_status, 'Pending')
    FROM profiles WHERE id = t_id(p_who)
  RETURNING id INTO v;
  RETURN v;
END $$;
GRANT EXECUTE ON FUNCTION t_req(text, int, text) TO authenticated;
CREATE OR REPLACE FUNCTION t_inst(p_req uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM workflow_instances WHERE entity_type = 'regularize' AND entity_id = p_req $$;
CREATE TABLE t_ids (k text PRIMARY KEY, v uuid);
GRANT ALL ON t_ids TO authenticated;

-- 1. Off by default: no toggle row -> no workflow.
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r_off', t_req('emp', 1);
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'r_off')) IS NULL, 'feature off: request keeps the old routing');
SELECT t_ok((SELECT is_premium FROM features WHERE key = 'approval_workflows'), 'feature registered as default-off');

-- 2. Toggle on but nothing published -> still no workflow.
INSERT INTO company_feature_toggles (tenant_id, feature_key, enabled) VALUES (t_id('A'), 'approval_workflows', true);
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r_nopub', t_req('emp', 1);
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'r_nopub')) IS NULL, 'no published workflow: old routing');

-- 3. Only HR can save; a draft does not route.
SELECT t_as(t_id('mgr')); SET ROLE authenticated;
SELECT t_expect_error($q$SELECT wf_save(t_id('A'), 'regularize', 'x', '[{"approver_type":"HR"}]'::jsonb)$q$, 'Only HR');
RESET ROLE;
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT t_expect_error($q$SELECT wf_save(t_id('A'), 'regularize', 'x', '[{"approver_type":"BOSS"}]'::jsonb)$q$, 'pick who approves');
SELECT t_expect_error($q$SELECT wf_save(t_id('A'), 'regularize', 'x', '[{"approver_type":"SPECIFIC_PERSON"}]'::jsonb)$q$, 'pick the person');
SELECT t_expect_error($q$SELECT wf_save(t_id('B'), 'regularize', 'x', '[{"approver_type":"HR"}]'::jsonb)$q$, 'Only HR');
SELECT wf_save(t_id('A'), 'regularize', 'Regularize route', '[{"name":"Manager","approver_type":"MANAGER"}]'::jsonb, true, false);
RESET ROLE;
SELECT t_ok(true, 'draft saved by HR; manager and other company refused; bad steps refused');

SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r_draft', t_req('emp', 1);
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'r_draft')) IS NULL, 'draft only: old routing');

-- 4. Publish (the unused draft's number 1 is reused): Manager -> Dept head (only when > 3 days back) -> HR.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT wf_save(t_id('A'), 'regularize', 'Regularize route', $j$[
  {"name":"Manager","approver_type":"MANAGER"},
  {"name":"Department head","approver_type":"DEPARTMENT_HEAD","conditions":[{"field":"days_back","op":"gt","value":3}]},
  {"name":"HR","approver_type":"HR"}]$j$::jsonb, true, true);
RESET ROLE;
SELECT t_ok((SELECT count(*) FROM workflow_versions WHERE status = 'published') = 1
        AND (SELECT count(*) FROM workflow_versions WHERE status = 'draft') = 0, 'publish replaces the draft; one live version');
SELECT t_ok((SELECT count(*) FROM audit_logs WHERE action = 'workflow_published') = 1, 'publish is audited');

-- 5. A recent day: Manager then HR (dept head left out by its condition).
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r1', t_req('emp', 1);
RESET ROLE;
SELECT t_ok((SELECT array_agg(name || ':' || status ORDER BY step_order) FROM workflow_instance_steps
              WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r1')))
            = ARRAY['Manager:pending', 'HR:waiting'], 'route resolved: Manager pending, HR waiting, dept head skipped by condition');
SELECT t_ok(EXISTS (SELECT 1 FROM app_notifications WHERE profile_id = t_id('mgr') AND type = 'workflow_step_pending'
                      AND related_id = (SELECT v FROM t_ids WHERE k = 'r1') AND link_key = 'regularize_attendance'),
            'manager notified with the regularize link');

-- 6. Nobody can jump the queue; the old direct approve is refused.
SELECT t_as(t_id('mgr')); SET ROLE authenticated;
SELECT t_expect_error($q$UPDATE regularize_requests SET status = 'Approved' WHERE id = (SELECT v FROM t_ids WHERE k = 'r1')$q$, 'approval workflow');
RESET ROLE;
SELECT t_as(t_id('hod')); SET ROLE authenticated;
SELECT t_expect_error($q$SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r1')), 'approve')$q$, 'waiting for someone else');
RESET ROLE;
SELECT t_as(t_id('emp')); SET ROLE authenticated;
SELECT t_expect_error($q$SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r1')), 'approve')$q$, 'your own request');
RESET ROLE;
SELECT t_ok(true, 'direct approve, wrong approver and self-approval all refused');

-- 7. Manager approves -> HR; HR approves -> request Approved and applied.
SELECT t_as(t_id('mgr')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r1')), 'approve', 'ok') ->> 'status') = 'pending', 'manager step approved, still pending');
RESET ROLE;
SELECT t_ok((SELECT count(*) FROM app_notifications WHERE type = 'workflow_step_pending'
              AND profile_id IN (t_id('hr1'), t_id('hr2')) AND related_id = (SELECT v FROM t_ids WHERE k = 'r1')) = 2,
            'both HR people notified for the HR step');
SELECT t_ok((SELECT status FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'r1')) = 'Pending', 'request still Pending mid-route');
SELECT t_as(t_id('hr2')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r1')), 'approve') ->> 'status') = 'approved', 'HR approves: done');
RESET ROLE;
SELECT t_ok((SELECT status = 'Approved' AND reviewed_by = t_id('hr2') FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'r1'))
        AND EXISTS (SELECT 1 FROM applied_days WHERE request_id = (SELECT v FROM t_ids WHERE k = 'r1')),
            'request Approved by the last approver and the day applied (existing apply trigger fired)');
SELECT t_ok((SELECT array_agg(action ORDER BY created_at) FROM approval_actions WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r1')))
            = ARRAY['submitted', 'approved', 'approved'], 'trail: submitted, approved, approved');

-- 8. An older day takes the dept head step; a reject there ends it.
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r2', t_req('emp', 5);
RESET ROLE;
SELECT t_as(t_id('mgr')); SET ROLE authenticated; SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r2')), 'approve'); RESET ROLE;
SELECT t_as(t_id('hod')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r2')), 'reject', 'too late') ->> 'status') = 'rejected', 'dept head rejects');
RESET ROLE;
SELECT t_ok((SELECT array_agg(name || ':' || status ORDER BY step_order) FROM workflow_instance_steps
              WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r2')))
            = ARRAY['Manager:approved', 'Department head:rejected', 'HR:cancelled'], 'reject cancels the rest');
SELECT t_ok((SELECT status FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'r2')) = 'Rejected'
        AND NOT EXISTS (SELECT 1 FROM applied_days WHERE request_id = (SELECT v FROM t_ids WHERE k = 'r2')), 'request Rejected, nothing applied');
SELECT t_ok(EXISTS (SELECT 1 FROM app_notifications WHERE profile_id = t_id('emp') AND type = 'workflow_rejected'
                      AND body LIKE '%too late%'), 'employee told why');

-- 9. HR override at step 1 decides the whole request.
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r3', t_req('emp', 1);
RESET ROLE;
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT t_ok((SELECT act_as FROM jsonb_to_recordset(wf_list('regularize', ARRAY[(SELECT v FROM t_ids WHERE k = 'r3')])) AS x(act_as text)) = 'override',
            'HR sees it can override');
SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r3')), 'approve', 'urgent');
RESET ROLE;
SELECT t_ok((SELECT status FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'r3')) = 'Approved'
        AND EXISTS (SELECT 1 FROM approval_actions WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r3')) AND action = 'override_approved')
        AND (SELECT status FROM workflow_instance_steps WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r3')) AND name = 'HR') = 'skipped',
            'override approves the request and is logged as an override');

-- 10. Delegation: at submit (approver swapped) and after submit (delegate may act).
INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at, scope)
VALUES (t_id('A'), t_id('mgr'), t_id('deleg'), now() - interval '1 hour', now() + interval '1 day', 'regularize');
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r4', t_req('emp', 1);
RESET ROLE;
SELECT t_ok((SELECT approver_ids FROM workflow_instance_steps WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r4')) AND name = 'Manager')
            = ARRAY[t_id('deleg')], 'delegate takes the manager step');
DELETE FROM approval_delegations;
SELECT t_as(t_id('emp2')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r5', t_req('emp2', 1);
RESET ROLE;
INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at, scope)
VALUES (t_id('A'), t_id('mgr'), t_id('deleg'), now() - interval '1 hour', now() + interval '1 day', 'ALL');
SELECT t_as(t_id('deleg')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r5')), 'approve') ->> 'status') = 'pending', 'delegate set up after submit can act');
RESET ROLE;
DELETE FROM approval_delegations;

-- 11. Same approver on consecutive steps approves once.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT wf_save(t_id('A'), 'regularize', 'Regularize route', format($j$[
  {"name":"Manager","approver_type":"MANAGER"},
  {"name":"Sales sign-off","approver_type":"SPECIFIC_PERSON","approver_profile_id":"%s"}]$j$, t_id('mgr'))::jsonb, true, true);
RESET ROLE;
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r6', t_req('emp', 1);
RESET ROLE;
SELECT t_ok((SELECT version_no FROM workflow_versions v JOIN workflow_instances i ON i.version_id = v.id
              WHERE i.entity_id = (SELECT v FROM t_ids WHERE k = 'r6')) = 2, 'new request pinned to the new version');
SELECT t_ok((SELECT version_no FROM workflow_versions v JOIN workflow_instances i ON i.version_id = v.id
              WHERE i.entity_id = (SELECT v FROM t_ids WHERE k = 'r4')) = 1, 'running request keeps its old version');
SELECT t_as(t_id('mgr')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r6')), 'approve') ->> 'status') = 'approved', 'same person on both steps: one approval finishes it');
RESET ROLE;

-- 12. No manager -> the step is skipped and HR steps in.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT wf_save(t_id('A'), 'regularize', 'Regularize route', '[{"name":"Manager","approver_type":"MANAGER"}]'::jsonb, true, true);
RESET ROLE;
SELECT t_as(t_id('emp3')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r7', t_req('emp3', 1);
RESET ROLE;
SELECT t_ok((SELECT array_agg(name || ':' || status ORDER BY step_order) FROM workflow_instance_steps
              WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r7')))
            = ARRAY['Manager:skipped', 'HR (no one else to approve):pending'], 'no manager: skipped, HR fallback');

-- 13. HR's own request: the other HR approves, never themselves.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT wf_save(t_id('A'), 'regularize', 'Regularize route', '[{"name":"HR","approver_type":"HR"}]'::jsonb, true, true);
INSERT INTO t_ids SELECT 'r8', t_req('hr1', 1);
RESET ROLE;
SELECT t_ok((SELECT approver_ids FROM workflow_instance_steps WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r8'))) = ARRAY[t_id('hr2')],
            'requester is never their own approver');

-- 14. Ops (service role) can still decide; the workflow closes and says so.
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false);
UPDATE regularize_requests SET status = 'Approved' WHERE id = (SELECT v FROM t_ids WHERE k = 'r8');
SELECT t_ok((SELECT status FROM workflow_instances WHERE entity_id = (SELECT v FROM t_ids WHERE k = 'r8')) = 'closed'
        AND EXISTS (SELECT 1 FROM approval_actions WHERE instance_id = t_inst((SELECT v FROM t_ids WHERE k = 'r8')) AND action = 'closed_outside'),
            'service-role decision closes the workflow, logged');

-- 15. Deleting a pending request cancels its workflow.
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r9', t_req('emp', 1);
DELETE FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'r9');
RESET ROLE;
SELECT t_ok((SELECT status FROM workflow_instances WHERE entity_id = (SELECT v FROM t_ids WHERE k = 'r9')) = 'cancelled', 'deleted request: workflow cancelled');

-- 16. Self-approved (quota) requests never enter the engine.
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r10', t_req('emp', 1, 'Approved');
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'r10')) IS NULL, 'auto-approved request: no workflow');

-- 17. Visibility: own instance yes, a colleague's no; trail is append-only.
SELECT t_as(t_id('emp2')); SET ROLE authenticated;
SELECT t_ok((SELECT count(*) FROM workflow_instances WHERE requester_id = t_id('emp')) = 0
        AND jsonb_array_length(wf_list('regularize', NULL)) = (SELECT count(*) FROM workflow_instances WHERE requester_id = t_id('emp2')),
            'employee sees only their own workflows');
SELECT t_expect_error($q$INSERT INTO approval_actions (tenant_id, instance_id, action) SELECT tenant_id, id, 'approved' FROM workflow_instances LIMIT 1$q$, 'permission denied');
RESET ROLE;
SELECT t_expect_error($q$UPDATE approval_actions SET comment = 'edited'$q$, 'append-only');
SELECT t_ok(true, 'clients cannot write the trail; nobody can edit it');

-- 18. Test route (preview) for a draft.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT t_ok((SELECT jsonb_agg(e -> 'approver_names') FROM jsonb_array_elements(
               wf_preview(t_id('A'), 'regularize', t_id('emp'), $j$[
                 {"name":"Manager","approver_type":"MANAGER"},
                 {"name":"Skip","approver_type":"SKIP_MANAGER"},
                 {"name":"Old days","approver_type":"DEPARTMENT_HEAD","conditions":[{"field":"days_back","op":"gte","value":7}]}]$j$::jsonb, 2)) e)
            = '[["Manoj Mgr"], ["Sana Skip"], []]'::jsonb, 'preview resolves manager, skip-level, and leaves out the conditional step');
RESET ROLE;

-- 19. Turning it off: new requests use the old routing; running ones still finish.
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
SELECT wf_unpublish(t_id('A'), 'regularize');
RESET ROLE;
SELECT t_as(t_id('emp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'r11', t_req('emp', 1);
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'r11')) IS NULL, 'unpublished: new requests use the old routing');
SELECT t_as(t_id('deleg')); SET ROLE authenticated;
SELECT t_ok((SELECT wf_act(t_inst((SELECT v FROM t_ids WHERE k = 'r4')), 'approve') ->> 'status') = 'pending', 'a running request still moves on after unpublish');
RESET ROLE;

-- 20. A company without the feature behaves exactly as before.
SELECT t_as(t_id('bemp')); SET ROLE authenticated;
INSERT INTO t_ids SELECT 'rb', t_req('bemp', 1);
RESET ROLE;
SELECT t_as(t_id('bhr')); SET ROLE authenticated;
UPDATE regularize_requests SET status = 'Approved', reviewed_by = t_id('bhr') WHERE id = (SELECT v FROM t_ids WHERE k = 'rb');
RESET ROLE;
SELECT t_ok(t_inst((SELECT v FROM t_ids WHERE k = 'rb')) IS NULL
        AND (SELECT status FROM regularize_requests WHERE id = (SELECT v FROM t_ids WHERE k = 'rb')) = 'Approved'
        AND EXISTS (SELECT 1 FROM applied_days WHERE request_id = (SELECT v FROM t_ids WHERE k = 'rb')),
            'other company: direct approve works and applies the day, as today');

-- 21. Who may set up a delegation (it now carries approval power).
SELECT t_as(t_id('mgr')); SET ROLE authenticated;
SELECT t_expect_error(format($q$INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at)
  VALUES (%L, %L, %L, now(), now() + interval '1 day')$q$, t_id('A'), t_id('hr1'), t_id('mgr')), 'row-level security');
INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at)
  VALUES (t_id('A'), t_id('mgr'), t_id('deleg'), now(), now() + interval '1 day');  -- their own: fine
RESET ROLE;
SELECT t_as(t_id('hr1')); SET ROLE authenticated;
INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at)
  VALUES (t_id('A'), t_id('hod'), t_id('deleg'), now(), now() + interval '1 day');  -- HR for someone: fine
SELECT t_expect_error(format($q$INSERT INTO approval_delegations (tenant_id, delegator_id, delegate_id, starts_at, ends_at)
  VALUES (%L, %L, %L, now(), now() + interval '1 day')$q$, t_id('A'), t_id('hr2'), t_id('bhr')), 'row-level security');
RESET ROLE;
SELECT t_ok((SELECT count(*) FROM approval_delegations) = 2,
            'a manager cannot take over HR''s approvals; own and HR-made delegations work; no cross-company delegate');
DELETE FROM approval_delegations;

SELECT 'ALL WORKFLOW CHECKS PASSED: ' || count(*) || ' checks' FROM t_results;
