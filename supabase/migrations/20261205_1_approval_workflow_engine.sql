-- =============================================================
-- Approval Workflow Engine -- Phase 2, pilot on Regularize (5 Dec 2026).
-- Design: docs/hierarchy-workflow-engine-analysis.md §8 (Phase 1 tables
-- reporting_relationships / approval_delegations / audit_logs are reused).
--
-- What it does, for a company that turns it on:
--   HR defines a route for Regularize requests: up to 10 steps, each with an
--   approver type (the employee's manager, the manager's manager, department
--   head, HR, or a named person) and optional conditions (e.g. only when the
--   day is more than 3 days back, only for one department / outlet).
--   Every save is a new version; publishing pins it, and each request keeps
--   the version (and the approvers) it was submitted under.
--   A new Pending regularize request gets a workflow instance: steps are
--   resolved to people at submit time (active delegations applied, the
--   requester never approves their own request, a step with nobody to act is
--   skipped and logged). Approvers act one step at a time with wf_act();
--   the last approval flips the request to Approved, which fires the existing
--   trg_apply_approved_regularize_request exactly as a manual approval does.
--   HR may decide at any step (override, logged) when the version allows it.
--   Every action is written to approval_actions (insert-only).
--
-- Off for everyone on apply. The engine only engages when BOTH
--   1. the 'approval_workflows' feature is switched on for the company (or
--      its outlet) in Toggle Services -- a missing toggle row means OFF, and
--   2. the company has a PUBLISHED Regularize workflow.
-- Otherwise every trigger below returns at once and regularize requests go
-- through the current self / manager / admin routing untouched. Requests
-- auto-approved by the self-approval quota (status Approved on insert) never
-- enter the engine; turn the quota off in Settings if every request must be
-- routed.
--
-- Safety:
--   * A request in a running workflow can't be approved/rejected by a direct
--     UPDATE from a signed-in user (web or mobile): the guard trigger refuses
--     it with a clear message. service_role / SQL editor updates still go
--     through and close the workflow as 'closed' (logged), so HR ops scripts
--     keep working.
--   * If starting a workflow fails for any reason, the request is saved
--     anyway under the old routing and the error goes to audit_logs.
--   * Re-runnable: IF NOT EXISTS / CREATE OR REPLACE / DROP ... IF EXISTS.
-- =============================================================

-- ── 1. Tables ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS workflow_definitions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workflow_type text NOT NULL CHECK (workflow_type IN ('regularize')),
  name          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workflow_type)
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  definition_id        uuid NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
  version_no           int  NOT NULL,
  status               text NOT NULL CHECK (status IN ('draft','published','archived')),
  allow_admin_override boolean NOT NULL DEFAULT true,
  created_by           uuid REFERENCES profiles(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  published_at         timestamptz,
  UNIQUE (definition_id, version_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wf_versions_one_published
  ON workflow_versions (definition_id) WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS idx_wf_versions_one_draft
  ON workflow_versions (definition_id) WHERE status = 'draft';

CREATE TABLE IF NOT EXISTS workflow_steps (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id          uuid NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
  step_order          int  NOT NULL CHECK (step_order BETWEEN 1 AND 10),
  name                text NOT NULL,
  approver_type       text NOT NULL
    CHECK (approver_type IN ('MANAGER','SKIP_MANAGER','DEPARTMENT_HEAD','HR','SPECIFIC_PERSON')),
  approver_profile_id uuid REFERENCES profiles(id) ON DELETE SET NULL,
  conditions          jsonb NOT NULL DEFAULT '[]'::jsonb,
  UNIQUE (version_id, step_order)
);

CREATE TABLE IF NOT EXISTS workflow_instances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version_id         uuid NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
  entity_type        text NOT NULL,
  entity_id          uuid NOT NULL,
  requester_id       uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status             text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled','closed')),
  current_step_order int,
  created_at         timestamptz NOT NULL DEFAULT now(),
  completed_at       timestamptz,
  UNIQUE (entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_wf_instances_tenant ON workflow_instances (tenant_id, entity_type, status);

CREATE TABLE IF NOT EXISTS workflow_instance_steps (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  instance_id   uuid NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
  step_order    int  NOT NULL,
  name          text NOT NULL,
  approver_type text NOT NULL,
  approver_ids  uuid[] NOT NULL DEFAULT '{}',
  status        text NOT NULL CHECK (status IN ('waiting','pending','approved','rejected','skipped','cancelled')),
  acted_by      uuid REFERENCES profiles(id) ON DELETE SET NULL,
  acted_at      timestamptz,
  comment       text,
  UNIQUE (instance_id, step_order)
);
CREATE INDEX IF NOT EXISTS idx_wf_instance_steps_approvers ON workflow_instance_steps USING gin (approver_ids);

-- Insert-only trail of everything that happened to an instance.
CREATE TABLE IF NOT EXISTS approval_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  instance_id uuid NOT NULL REFERENCES workflow_instances(id) ON DELETE CASCADE,
  step_order  int,
  actor_id    uuid REFERENCES profiles(id) ON DELETE SET NULL,
  action      text NOT NULL CHECK (action IN ('submitted','approved','rejected','skipped',
                                              'override_approved','override_rejected',
                                              'cancelled','closed_outside')),
  comment     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_approval_actions_instance ON approval_actions (instance_id, created_at);

-- approval_actions rows are never edited (deletes only via cascade).
CREATE OR REPLACE FUNCTION wf_approval_actions_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'approval_actions is append-only';
END $$;
DROP TRIGGER IF EXISTS trg_approval_actions_immutable ON approval_actions;
CREATE TRIGGER trg_approval_actions_immutable BEFORE UPDATE ON approval_actions
  FOR EACH ROW EXECUTE FUNCTION wf_approval_actions_immutable();

-- ── 2. RLS: read-only for clients; every write goes through the RPCs below ──

ALTER TABLE workflow_definitions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_versions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_steps          ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_instances      ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_instance_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_actions        ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "workflow_definitions: tenant read" ON workflow_definitions;
CREATE POLICY "workflow_definitions: tenant read" ON workflow_definitions FOR SELECT
  USING (tenant_id = (SELECT my_tenant_id()) OR (SELECT my_role()) = 'superadmin');

DROP POLICY IF EXISTS "workflow_versions: tenant read" ON workflow_versions;
CREATE POLICY "workflow_versions: tenant read" ON workflow_versions FOR SELECT
  USING (tenant_id = (SELECT my_tenant_id()) OR (SELECT my_role()) = 'superadmin');

DROP POLICY IF EXISTS "workflow_steps: tenant read" ON workflow_steps;
CREATE POLICY "workflow_steps: tenant read" ON workflow_steps FOR SELECT
  USING (tenant_id = (SELECT my_tenant_id()) OR (SELECT my_role()) = 'superadmin');

-- Is the signed-in user the requester of, or named on a step of, this
-- instance? SECURITY DEFINER so the three policies below don't query each
-- other's tables under RLS (that would be infinite policy recursion).
CREATE OR REPLACE FUNCTION wf_involved(p_instance uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM workflow_instances i
                  WHERE i.id = p_instance AND i.requester_id = auth.uid())
      OR EXISTS (SELECT 1 FROM workflow_instance_steps s
                  WHERE s.instance_id = p_instance AND auth.uid() = ANY (s.approver_ids));
$$;
REVOKE ALL ON FUNCTION wf_involved(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION wf_involved(uuid) TO authenticated;

-- Instances, their steps and their trail: the requester, anyone named on a
-- step, and the tenant's reviewer roles (who already see the requests).
DROP POLICY IF EXISTS "workflow_instances: involved or reviewer read" ON workflow_instances;
CREATE POLICY "workflow_instances: involved or reviewer read" ON workflow_instances FOR SELECT
  USING (
    (SELECT my_role()) = 'superadmin'
    OR (tenant_id = (SELECT my_tenant_id()) AND (
          (SELECT my_role()) IN ('admin','manager','hod','management')
       OR requester_id = (SELECT auth.uid())
       OR wf_involved(id)))
  );

DROP POLICY IF EXISTS "workflow_instance_steps: via instance" ON workflow_instance_steps;
CREATE POLICY "workflow_instance_steps: via instance" ON workflow_instance_steps FOR SELECT
  USING (
    (SELECT my_role()) = 'superadmin'
    OR (tenant_id = (SELECT my_tenant_id()) AND (
          (SELECT my_role()) IN ('admin','manager','hod','management')
       OR wf_involved(instance_id)))
  );

DROP POLICY IF EXISTS "approval_actions: via instance" ON approval_actions;
CREATE POLICY "approval_actions: via instance" ON approval_actions FOR SELECT
  USING (
    (SELECT my_role()) = 'superadmin'
    OR (tenant_id = (SELECT my_tenant_id()) AND (
          (SELECT my_role()) IN ('admin','manager','hod','management')
       OR wf_involved(instance_id)))
  );

-- ── 2b. Delegations now carry real approval power: tighten who sets them ────
-- Phase 1 let any manager create a delegation for anyone in the company,
-- e.g. hand HR's approvals to themselves. Now: the person themselves, or HR;
-- and both people must be in the company. (No delegation rows exist on
-- 5 Dec 2026, so nothing is lost.)
CREATE OR REPLACE FUNCTION wf_in_my_tenant(p_profile uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM profiles WHERE id = p_profile AND tenant_id = my_tenant_id());
$$;
REVOKE ALL ON FUNCTION wf_in_my_tenant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION wf_in_my_tenant(uuid) TO authenticated;

DROP POLICY IF EXISTS "approval_delegations: self or admin/manager can insert" ON approval_delegations;
DROP POLICY IF EXISTS "approval_delegations: self or HR can insert" ON approval_delegations;
CREATE POLICY "approval_delegations: self or HR can insert" ON approval_delegations FOR INSERT
  WITH CHECK (
    tenant_id = (SELECT my_tenant_id())
    AND (delegator_id = (SELECT auth.uid()) OR (SELECT my_role()) IN ('admin','superadmin'))
    AND wf_in_my_tenant(delegator_id) AND wf_in_my_tenant(delegate_id)
  );

DROP POLICY IF EXISTS "approval_delegations: self or admin/manager can delete" ON approval_delegations;
DROP POLICY IF EXISTS "approval_delegations: self or HR can delete" ON approval_delegations;
CREATE POLICY "approval_delegations: self or HR can delete" ON approval_delegations FOR DELETE
  USING (
    tenant_id = (SELECT my_tenant_id())
    AND (delegator_id = (SELECT auth.uid()) OR (SELECT my_role()) IN ('admin','superadmin'))
  );

-- ── 3. Feature toggle (OFF unless a toggle row says on) ─────────────────────

INSERT INTO features (key, name, category, description, sort_order, is_premium)
VALUES ('approval_workflows', 'Approval Workflows', 'System',
        'Multi-level approval routes (manager, department head, HR, a named person) with conditions, delegation and a full approval trail. Pilot: Regularize requests.',
        605, true)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION wf_feature_on(p_tenant uuid, p_outlet uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT enabled FROM company_feature_toggles
      WHERE tenant_id = p_tenant AND feature_key = 'approval_workflows'
        AND p_outlet IS NOT NULL AND outlet_id = p_outlet LIMIT 1),
    (SELECT enabled FROM company_feature_toggles
      WHERE tenant_id = p_tenant AND feature_key = 'approval_workflows'
        AND outlet_id IS NULL LIMIT 1),
    false);
$$;

-- ── 4. People ───────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION wf_name(p_profile uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NULLIF(btrim(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), '')
    FROM profiles WHERE id = p_profile;
$$;

-- Direct manager: the active primary DIRECT_MANAGER edge, else profiles.manager_id.
CREATE OR REPLACE FUNCTION wf_direct_manager(p_profile uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NULLIF(COALESCE(
    (SELECT rr.related_profile_id FROM reporting_relationships rr
      WHERE rr.profile_id = p_profile AND rr.relationship_type = 'DIRECT_MANAGER'
        AND rr.is_primary AND rr.valid_to IS NULL AND rr.valid_from <= current_date
      LIMIT 1),
    (SELECT manager_id FROM profiles WHERE id = p_profile)), p_profile);
$$;

-- Department head: the active DEPARTMENT_HEAD edge, else profiles.hod_id.
CREATE OR REPLACE FUNCTION wf_department_head(p_profile uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT NULLIF(COALESCE(
    (SELECT rr.related_profile_id FROM reporting_relationships rr
      WHERE rr.profile_id = p_profile AND rr.relationship_type = 'DEPARTMENT_HEAD'
        AND rr.valid_to IS NULL AND rr.valid_from <= current_date
      ORDER BY rr.is_primary DESC LIMIT 1),
    (SELECT hod_id FROM profiles WHERE id = p_profile)), p_profile);
$$;

-- Whoever acts for p_profile right now (an active delegation for 'ALL' or
-- this workflow type), else p_profile. One hop only, so it always ends.
CREATE OR REPLACE FUNCTION wf_delegate(p_profile uuid, p_workflow_type text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT d.delegate_id FROM approval_delegations d
      WHERE d.delegator_id = p_profile
        AND d.scope IN ('ALL', p_workflow_type)
        AND now() BETWEEN d.starts_at AND d.ends_at
      ORDER BY d.starts_at DESC LIMIT 1),
    p_profile);
$$;

-- The people who can act on one step: active, same company, delegations
-- applied, never the requester.
CREATE OR REPLACE FUNCTION wf_resolve_approvers(p_tenant uuid, p_workflow_type text, p_requester uuid,
                                                p_approver_type text, p_approver_profile uuid)
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH raw AS (
    SELECT unnest(CASE p_approver_type
      WHEN 'MANAGER'         THEN ARRAY[wf_direct_manager(p_requester)]
      WHEN 'SKIP_MANAGER'    THEN ARRAY[wf_direct_manager(wf_direct_manager(p_requester))]
      WHEN 'DEPARTMENT_HEAD' THEN ARRAY[wf_department_head(p_requester)]
      WHEN 'SPECIFIC_PERSON' THEN ARRAY[p_approver_profile]
      WHEN 'HR' THEN (SELECT array_agg(h.id) FROM profiles h
                       WHERE h.tenant_id = p_tenant AND h.role = 'admin'
                         AND COALESCE(h.status, 'Active') = 'Active')
      ELSE '{}'::uuid[] END) AS id
  ), active AS (
    SELECT r.id FROM raw r JOIN profiles p ON p.id = r.id
     WHERE p.tenant_id = p_tenant AND COALESCE(p.status, 'Active') = 'Active'
  ), acting AS (
    SELECT wf_delegate(a.id, p_workflow_type) AS id FROM active a
  )
  SELECT COALESCE(array_agg(DISTINCT x.id), '{}'::uuid[])
    FROM acting x JOIN profiles p ON p.id = x.id
   WHERE x.id IS DISTINCT FROM p_requester
     AND p.tenant_id = p_tenant AND COALESCE(p.status, 'Active') = 'Active';
$$;

-- ── 5. Conditions ───────────────────────────────────────────────────────────
-- p_conditions: [{"field":"days_back","op":"gt","value":3}, ...]; all must
-- hold. ops: eq, neq, gt, gte, lt, lte, in (value is an array). Text
-- comparisons ignore case. A field the request doesn't have fails the step's
-- conditions (the step is left out of the route).

CREATE OR REPLACE FUNCTION wf_conditions_match(p_conditions jsonb, p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  c      jsonb;
  v_have text;
  v_want text;
  v_op   text;
  v_ok   boolean;
BEGIN
  IF p_conditions IS NULL OR jsonb_typeof(p_conditions) <> 'array' THEN
    RETURN true;
  END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_conditions) LOOP
    v_have := p_payload ->> (c ->> 'field');
    v_op   := c ->> 'op';
    v_want := c -> 'value' #>> '{}';
    IF v_have IS NULL THEN
      RETURN false;
    END IF;
    IF v_op = 'in' THEN
      v_ok := jsonb_typeof(c -> 'value') = 'array'
              AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(c -> 'value') w
                           WHERE lower(w) = lower(v_have));
    ELSIF v_op IN ('gt', 'gte', 'lt', 'lte') THEN
      BEGIN
        v_ok := CASE v_op
                  WHEN 'gt'  THEN v_have::numeric >  v_want::numeric
                  WHEN 'gte' THEN v_have::numeric >= v_want::numeric
                  WHEN 'lt'  THEN v_have::numeric <  v_want::numeric
                  ELSE            v_have::numeric <= v_want::numeric
                END;
      EXCEPTION WHEN invalid_text_representation THEN
        v_ok := false;
      END;
    ELSIF v_op = 'eq' THEN
      v_ok := lower(v_have) = lower(v_want);
    ELSIF v_op = 'neq' THEN
      v_ok := lower(v_have) <> lower(v_want);
    ELSE
      v_ok := false;
    END IF;
    IF NOT COALESCE(v_ok, false) THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- The facts a step's conditions can test, per request type.
CREATE OR REPLACE FUNCTION wf_payload(p_entity_type text, p_entity_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE p_entity_type
    WHEN 'regularize' THEN (
      SELECT jsonb_build_object(
               'days_back',      (now() AT TIME ZONE 'Asia/Kolkata')::date - r.date,
               'department',     p.department,
               'outlet_id',      p.outlet_id,
               'requester_role', p.role,
               'has_clock_in',   r.clock_in_time IS NOT NULL,
               'has_clock_out',  r.clock_out_time IS NOT NULL)
        FROM regularize_requests r JOIN profiles p ON p.id = r.profile_id
       WHERE r.id = p_entity_id)
  END;
$$;

-- ── 6. Planning: steps -> the route one request would take ──────────────────
-- p_steps: [{step_order, name, approver_type, approver_profile_id, conditions}].
-- Returns one entry per step: included (conditions met), approver_ids, and
-- skip_reason ('condition' | 'no_approver'). When no step has anyone to act,
-- HR is added as a fallback step; if there is no HR either, every entry has
-- no approver and wf_start leaves the request to the old routing.

CREATE OR REPLACE FUNCTION wf_version_steps(p_version uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'step_order', s.step_order, 'name', s.name, 'approver_type', s.approver_type,
           'approver_profile_id', s.approver_profile_id, 'conditions', s.conditions)
           ORDER BY s.step_order), '[]'::jsonb)
    FROM workflow_steps s WHERE s.version_id = p_version;
$$;

CREATE OR REPLACE FUNCTION wf_plan(p_tenant uuid, p_workflow_type text, p_requester uuid,
                                   p_steps jsonb, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s          jsonb;
  v_out      jsonb := '[]'::jsonb;
  v_ids      uuid[];
  v_included boolean;
  v_any      boolean := false;
  v_last     int := 0;
BEGIN
  FOR s IN SELECT value FROM jsonb_array_elements(COALESCE(p_steps, '[]'::jsonb))
           ORDER BY (value ->> 'step_order')::int LOOP
    v_included := wf_conditions_match(COALESCE(s -> 'conditions', '[]'::jsonb), p_payload);
    v_ids := CASE WHEN v_included
                  THEN wf_resolve_approvers(p_tenant, p_workflow_type, p_requester,
                                            s ->> 'approver_type',
                                            NULLIF(s ->> 'approver_profile_id', '')::uuid)
                  ELSE '{}'::uuid[] END;
    IF v_included AND cardinality(v_ids) > 0 THEN
      v_any := true;
    END IF;
    v_last := GREATEST(v_last, (s ->> 'step_order')::int);
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'step_order',    (s ->> 'step_order')::int,
      'name',          s ->> 'name',
      'approver_type', s ->> 'approver_type',
      'included',      v_included,
      'approver_ids',  to_jsonb(v_ids),
      'skip_reason',   CASE WHEN NOT v_included THEN 'condition'
                            WHEN cardinality(v_ids) = 0 THEN 'no_approver' END,
      'fallback',      false));
  END LOOP;

  IF NOT v_any THEN
    v_ids := wf_resolve_approvers(p_tenant, p_workflow_type, p_requester, 'HR', NULL);
    IF cardinality(v_ids) > 0 THEN
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'step_order', v_last + 1, 'name', 'HR (no one else to approve)', 'approver_type', 'HR',
        'included', true, 'approver_ids', to_jsonb(v_ids), 'skip_reason', NULL, 'fallback', true));
    END IF;
  END IF;
  RETURN v_out;
END $$;

-- ── 7. Notifications + entity hooks ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION wf_link_key(p_entity_type text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_entity_type WHEN 'regularize' THEN 'regularize_attendance' END;
$$;

CREATE OR REPLACE FUNCTION wf_entity_label(p_entity_type text, p_entity_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE p_entity_type
    WHEN 'regularize' THEN (SELECT 'regularize request for ' || to_char(r.date, 'DD Mon YYYY')
                              FROM regularize_requests r WHERE r.id = p_entity_id)
  END;
$$;

CREATE OR REPLACE FUNCTION wf_notify(p_tenant uuid, p_to uuid[], p_actor uuid, p_type text,
                                     p_title text, p_body text, p_entity_type text, p_entity_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO app_notifications (tenant_id, profile_id, actor_id, type, title, body, link_key, related_id)
  SELECT p_tenant, t, p_actor, p_type, p_title, p_body, wf_link_key(p_entity_type), p_entity_id
    FROM unnest(p_to) t
   WHERE t IS NOT NULL AND t IS DISTINCT FROM p_actor;
$$;

-- Tell the current step's approvers it is their turn.
CREATE OR REPLACE FUNCTION wf_notify_current_step(p_instance uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  i       record;
  s       record;
  v_total int;
BEGIN
  SELECT * INTO i FROM workflow_instances WHERE id = p_instance;
  SELECT * INTO s FROM workflow_instance_steps
   WHERE instance_id = p_instance AND step_order = i.current_step_order;
  SELECT count(*) INTO v_total FROM workflow_instance_steps
   WHERE instance_id = p_instance AND status <> 'skipped';
  PERFORM wf_notify(i.tenant_id, s.approver_ids, p_actor, 'workflow_step_pending',
    'Approval needed: ' || COALESCE(wf_name(i.requester_id), 'an employee'),
    COALESCE(wf_name(i.requester_id), 'An employee') || '''s ' || COALESCE(wf_entity_label(i.entity_type, i.entity_id), 'request')
      || ' is waiting for you (' || s.name || ', step '
      || (SELECT count(*) FROM workflow_instance_steps x
           WHERE x.instance_id = p_instance AND x.status <> 'skipped' AND x.step_order <= s.step_order)
      || ' of ' || v_total || ').',
    i.entity_type, i.entity_id);
END $$;

-- Close the request itself. The flag lets the guard trigger through.
CREATE OR REPLACE FUNCTION wf_finalize_entity(p_entity_type text, p_entity_id uuid, p_status text, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM set_config('app.workflow_engine', 'on', true);
  IF p_entity_type = 'regularize' THEN
    UPDATE regularize_requests
       SET status = p_status, reviewed_by = p_actor, reviewed_at = now()
     WHERE id = p_entity_id AND status = 'Pending';
    IF NOT FOUND THEN
      PERFORM set_config('app.workflow_engine', 'off', true);
      RAISE EXCEPTION 'This request is no longer pending.';
    END IF;
  END IF;
  PERFORM set_config('app.workflow_engine', 'off', true);
END $$;

-- ── 8. Start ────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION wf_start(p_entity_type text, p_entity_id uuid, p_tenant uuid, p_requester uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_outlet  uuid;
  v_version uuid;
  v_plan    jsonb;
  v_step    jsonb;
  v_first   int;
  v_inst    uuid;
  v_n       int;
BEGIN
  SELECT outlet_id INTO v_outlet FROM profiles WHERE id = p_requester;
  IF NOT wf_feature_on(p_tenant, v_outlet) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM workflow_instances WHERE entity_type = p_entity_type AND entity_id = p_entity_id) THEN
    RETURN NULL;
  END IF;

  SELECT v.id INTO v_version
    FROM workflow_versions v JOIN workflow_definitions d ON d.id = v.definition_id
   WHERE d.tenant_id = p_tenant AND d.workflow_type = p_entity_type AND v.status = 'published';
  IF v_version IS NULL THEN
    RETURN NULL;
  END IF;

  v_plan := wf_plan(p_tenant, p_entity_type, p_requester, wf_version_steps(v_version),
                    wf_payload(p_entity_type, p_entity_id));
  SELECT min((e ->> 'step_order')::int) INTO v_first
    FROM jsonb_array_elements(v_plan) e
   WHERE (e ->> 'included')::boolean AND jsonb_array_length(e -> 'approver_ids') > 0;
  IF v_first IS NULL THEN
    RETURN NULL;  -- nobody at all to route to: the old routing handles it
  END IF;

  INSERT INTO workflow_instances (tenant_id, version_id, entity_type, entity_id, requester_id, current_step_order)
  VALUES (p_tenant, v_version, p_entity_type, p_entity_id, p_requester, v_first)
  RETURNING id INTO v_inst;
  INSERT INTO approval_actions (tenant_id, instance_id, step_order, actor_id, action)
  VALUES (p_tenant, v_inst, NULL, p_requester, 'submitted');

  FOR v_step IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
    CONTINUE WHEN NOT (v_step ->> 'included')::boolean;  -- conditions not met: not on this route
    v_n := jsonb_array_length(v_step -> 'approver_ids');
    INSERT INTO workflow_instance_steps (tenant_id, instance_id, step_order, name, approver_type,
                                         approver_ids, status, comment)
    VALUES (p_tenant, v_inst, (v_step ->> 'step_order')::int, v_step ->> 'name', v_step ->> 'approver_type',
            ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(v_step -> 'approver_ids') x),
            CASE WHEN v_n = 0 THEN 'skipped'
                 WHEN (v_step ->> 'step_order')::int = v_first THEN 'pending'
                 ELSE 'waiting' END,
            CASE WHEN v_n = 0 THEN 'No one to approve this step' END);
    IF v_n = 0 THEN
      INSERT INTO approval_actions (tenant_id, instance_id, step_order, actor_id, action, comment)
      VALUES (p_tenant, v_inst, (v_step ->> 'step_order')::int, NULL, 'skipped', 'No one to approve this step');
    END IF;
  END LOOP;

  PERFORM wf_notify_current_step(v_inst, p_requester);
  RETURN v_inst;
END $$;

-- ── 9. Who may act ──────────────────────────────────────────────────────────
-- 'approver' (named on the current step, or acting for someone who is),
-- 'override' (HR/superadmin and the version allows it), or NULL.

CREATE OR REPLACE FUNCTION wf_can_act(p_instance uuid, p_caller uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  i      record;
  v_ids  uuid[];
  v_me   record;
  v_over boolean;
BEGIN
  SELECT * INTO i FROM workflow_instances WHERE id = p_instance;
  IF NOT FOUND OR i.status <> 'pending' OR p_caller IS NULL OR p_caller = i.requester_id THEN
    RETURN NULL;
  END IF;
  SELECT role, tenant_id, status INTO v_me FROM profiles WHERE id = p_caller;
  IF NOT FOUND OR COALESCE(v_me.status, 'Active') <> 'Active' THEN
    RETURN NULL;
  END IF;

  SELECT approver_ids INTO v_ids FROM workflow_instance_steps
   WHERE instance_id = p_instance AND step_order = i.current_step_order AND status = 'pending';
  IF v_me.tenant_id = i.tenant_id
     AND (p_caller = ANY (v_ids)
          OR EXISTS (SELECT 1 FROM unnest(v_ids) a WHERE wf_delegate(a, i.entity_type) = p_caller)) THEN
    RETURN 'approver';
  END IF;

  SELECT allow_admin_override INTO v_over FROM workflow_versions WHERE id = i.version_id;
  IF v_over AND (v_me.role = 'superadmin' OR (v_me.role = 'admin' AND v_me.tenant_id = i.tenant_id)) THEN
    RETURN 'override';
  END IF;
  RETURN NULL;
END $$;

-- ── 10. Act ─────────────────────────────────────────────────────────────────
-- p_action: 'approve' | 'reject'. Returns {"status": 'pending'|'approved'|'rejected', "step_order": n}.
-- An approver moves the request one step on; when the next step's only
-- approver is the same person, that step is approved with it. An HR override
-- decides the whole request.

CREATE OR REPLACE FUNCTION wf_act(p_instance uuid, p_action text, p_comment text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_caller  uuid := auth.uid();
  i         record;
  v_as      text;
  v_cur     record;
  v_next    record;
  v_comment text := NULLIF(btrim(COALESCE(p_comment, '')), '');
  v_label   text;
BEGIN
  IF p_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Unknown action %', p_action;
  END IF;

  SELECT * INTO i FROM workflow_instances WHERE id = p_instance FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approval not found.';
  END IF;
  IF i.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been decided.';
  END IF;
  IF v_caller = i.requester_id THEN
    RAISE EXCEPTION 'You cannot approve or reject your own request.';
  END IF;

  v_as := wf_can_act(p_instance, v_caller);
  IF v_as IS NULL THEN
    RAISE EXCEPTION 'This step is waiting for someone else.';
  END IF;

  SELECT * INTO v_cur FROM workflow_instance_steps
   WHERE instance_id = p_instance AND step_order = i.current_step_order;
  v_label := COALESCE(wf_entity_label(i.entity_type, i.entity_id), 'request');

  UPDATE workflow_instance_steps
     SET status = CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
         acted_by = v_caller, acted_at = now(),
         comment = CASE WHEN v_as = 'override'
                        THEN 'HR decided' || COALESCE(': ' || v_comment, '')
                        ELSE v_comment END
   WHERE id = v_cur.id;
  INSERT INTO approval_actions (tenant_id, instance_id, step_order, actor_id, action, comment)
  VALUES (i.tenant_id, p_instance, v_cur.step_order, v_caller,
          CASE WHEN v_as = 'override' THEN 'override_' ELSE '' END
            || CASE p_action WHEN 'approve' THEN 'approved' ELSE 'rejected' END,
          v_comment);

  -- Reject, at any step, ends it.
  IF p_action = 'reject' THEN
    UPDATE workflow_instance_steps SET status = 'cancelled'
     WHERE instance_id = p_instance AND status = 'waiting';
    UPDATE workflow_instances SET status = 'rejected', completed_at = now() WHERE id = p_instance;
    PERFORM wf_finalize_entity(i.entity_type, i.entity_id, 'Rejected', v_caller);
    PERFORM wf_notify(i.tenant_id, ARRAY[i.requester_id], v_caller, 'workflow_rejected',
      'Request rejected', 'Your ' || v_label || ' was rejected at "' || v_cur.name || '" by '
        || COALESCE(wf_name(v_caller), 'an approver') || COALESCE(' -- ' || v_comment, '') || '.',
      i.entity_type, i.entity_id);
    RETURN jsonb_build_object('status', 'rejected', 'step_order', v_cur.step_order);
  END IF;

  IF v_as = 'override' THEN
    UPDATE workflow_instance_steps SET status = 'skipped', comment = 'Decided by HR override'
     WHERE instance_id = p_instance AND status = 'waiting';
  ELSE
    LOOP
      SELECT * INTO v_next FROM workflow_instance_steps
       WHERE instance_id = p_instance AND status = 'waiting'
       ORDER BY step_order LIMIT 1;
      EXIT WHEN NOT FOUND;
      IF v_next.approver_ids = ARRAY[v_caller] THEN
        UPDATE workflow_instance_steps
           SET status = 'approved', acted_by = v_caller, acted_at = now(),
               comment = 'Same approver as an earlier step'
         WHERE id = v_next.id;
        INSERT INTO approval_actions (tenant_id, instance_id, step_order, actor_id, action, comment)
        VALUES (i.tenant_id, p_instance, v_next.step_order, v_caller, 'approved', 'Same approver as an earlier step');
        CONTINUE;
      END IF;
      UPDATE workflow_instance_steps SET status = 'pending' WHERE id = v_next.id;
      UPDATE workflow_instances SET current_step_order = v_next.step_order WHERE id = p_instance;
      PERFORM wf_notify_current_step(p_instance, v_caller);
      PERFORM wf_notify(i.tenant_id, ARRAY[i.requester_id], v_caller, 'workflow_step_approved',
        'Request moved on', 'Your ' || v_label || ' was approved at "' || v_cur.name || '" by '
          || COALESCE(wf_name(v_caller), 'an approver') || ' and is now with "' || v_next.name || '".',
        i.entity_type, i.entity_id);
      RETURN jsonb_build_object('status', 'pending', 'step_order', v_next.step_order);
    END LOOP;
  END IF;

  -- Nothing left: approved.
  UPDATE workflow_instances SET status = 'approved', completed_at = now() WHERE id = p_instance;
  PERFORM wf_finalize_entity(i.entity_type, i.entity_id, 'Approved', v_caller);
  PERFORM wf_notify(i.tenant_id, ARRAY[i.requester_id], v_caller, 'workflow_approved',
    'Request approved', 'Your ' || v_label || ' was approved by ' || COALESCE(wf_name(v_caller), 'an approver') || '.',
    i.entity_type, i.entity_id);
  RETURN jsonb_build_object('status', 'approved', 'step_order', v_cur.step_order);
END $$;

-- ── 11. Read: instances with their steps, for the request pages ─────────────

CREATE OR REPLACE FUNCTION wf_list(p_entity_type text, p_entity_ids uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', i.id, 'entity_id', i.entity_id, 'status', i.status,
           'current_step_order', i.current_step_order, 'version_no', v.version_no,
           'created_at', i.created_at, 'completed_at', i.completed_at,
           'act_as', wf_can_act(i.id, auth.uid()),
           'steps', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'step_order', s.step_order, 'name', s.name, 'approver_type', s.approver_type,
                        'status', s.status, 'comment', s.comment, 'acted_at', s.acted_at,
                        'acted_by_name', wf_name(s.acted_by),
                        'approvers', (SELECT COALESCE(jsonb_agg(wf_name(a)), '[]'::jsonb) FROM unnest(s.approver_ids) a))
                        ORDER BY s.step_order), '[]'::jsonb)
                       FROM workflow_instance_steps s WHERE s.instance_id = i.id)
         ) ORDER BY i.created_at DESC), '[]'::jsonb)
    FROM workflow_instances i
    JOIN workflow_versions v ON v.id = i.version_id
   WHERE i.entity_type = p_entity_type
     AND (p_entity_ids IS NULL OR i.entity_id = ANY (p_entity_ids))
     AND (my_role() = 'superadmin'
          OR (i.tenant_id = my_tenant_id() AND (
                i.requester_id = auth.uid()
             OR my_role() IN ('admin','manager','hod','management')
             OR EXISTS (SELECT 1 FROM workflow_instance_steps s
                         WHERE s.instance_id = i.id AND auth.uid() = ANY (s.approver_ids)))));
$$;

-- ── 12. Admin: read, save, publish, turn off, test ──────────────────────────

CREATE OR REPLACE FUNCTION wf_require_admin(p_tenant uuid)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (my_role() = 'superadmin' OR (my_role() = 'admin' AND my_tenant_id() = p_tenant)) THEN
    RAISE EXCEPTION 'Only HR can change approval workflows.';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION wf_get(p_tenant uuid, p_workflow_type text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  d record;
  v_steps_of jsonb;
BEGIN
  PERFORM wf_require_admin(p_tenant);
  SELECT * INTO d FROM workflow_definitions WHERE tenant_id = p_tenant AND workflow_type = p_workflow_type;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('definition', NULL, 'versions', '[]'::jsonb,
                              'feature_on', wf_feature_on(p_tenant, NULL));
  END IF;
  RETURN jsonb_build_object(
    'definition', jsonb_build_object('id', d.id, 'name', d.name, 'updated_at', d.updated_at),
    'feature_on', wf_feature_on(p_tenant, NULL),
    'versions', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', v.id, 'version_no', v.version_no, 'status', v.status,
        'allow_admin_override', v.allow_admin_override,
        'created_at', v.created_at, 'published_at', v.published_at,
        'created_by_name', wf_name(v.created_by),
        'instances', (SELECT count(*) FROM workflow_instances i WHERE i.version_id = v.id),
        'steps', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
            'step_order', s.step_order, 'name', s.name, 'approver_type', s.approver_type,
            'approver_profile_id', s.approver_profile_id,
            'approver_profile_name', wf_name(s.approver_profile_id),
            'conditions', s.conditions) ORDER BY s.step_order), '[]'::jsonb)
          FROM workflow_steps s WHERE s.version_id = v.id))
        ORDER BY v.version_no DESC), '[]'::jsonb)
      FROM workflow_versions v WHERE v.definition_id = d.id));
END $$;

-- Validates and normalises the steps a client sends. Raises on bad input.
CREATE OR REPLACE FUNCTION wf_validate_steps(p_tenant uuid, p_steps jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s     jsonb;
  c     jsonb;
  v_n   int := 0;
  v_out jsonb := '[]'::jsonb;
  v_pid uuid;
BEGIN
  IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' OR jsonb_array_length(p_steps) = 0 THEN
    RAISE EXCEPTION 'Add at least one step.';
  END IF;
  IF jsonb_array_length(p_steps) > 10 THEN
    RAISE EXCEPTION 'A workflow can have at most 10 steps.';
  END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(p_steps) LOOP
    v_n := v_n + 1;
    IF COALESCE(s ->> 'approver_type', '') NOT IN ('MANAGER','SKIP_MANAGER','DEPARTMENT_HEAD','HR','SPECIFIC_PERSON') THEN
      RAISE EXCEPTION 'Step %: pick who approves.', v_n;
    END IF;
    v_pid := NULLIF(s ->> 'approver_profile_id', '')::uuid;
    IF s ->> 'approver_type' = 'SPECIFIC_PERSON' THEN
      IF v_pid IS NULL OR NOT EXISTS (SELECT 1 FROM profiles WHERE id = v_pid AND tenant_id = p_tenant) THEN
        RAISE EXCEPTION 'Step %: pick the person who approves.', v_n;
      END IF;
    ELSE
      v_pid := NULL;
    END IF;
    IF s ? 'conditions' AND jsonb_typeof(s -> 'conditions') NOT IN ('array', 'null') THEN
      RAISE EXCEPTION 'Step %: conditions must be a list.', v_n;
    END IF;
    FOR c IN SELECT value FROM jsonb_array_elements(COALESCE(NULLIF(s -> 'conditions', 'null'::jsonb), '[]'::jsonb)) LOOP
      IF COALESCE(c ->> 'field', '') NOT IN ('days_back','department','outlet_id','requester_role','has_clock_in','has_clock_out')
         OR COALESCE(c ->> 'op', '') NOT IN ('eq','neq','gt','gte','lt','lte','in')
         OR NOT (c ? 'value') THEN
        RAISE EXCEPTION 'Step %: a condition is incomplete.', v_n;
      END IF;
    END LOOP;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'step_order', v_n,
      'name', COALESCE(NULLIF(btrim(s ->> 'name'), ''), 'Step ' || v_n),
      'approver_type', s ->> 'approver_type',
      'approver_profile_id', v_pid,
      'conditions', COALESCE(NULLIF(s -> 'conditions', 'null'::jsonb), '[]'::jsonb)));
  END LOOP;
  RETURN v_out;
END $$;

-- Save the route as a new version. p_publish = true makes it live (the old
-- live version is archived; requests already running keep theirs);
-- false keeps it as the one draft.
CREATE OR REPLACE FUNCTION wf_save(p_tenant uuid, p_workflow_type text, p_name text, p_steps jsonb,
                                   p_allow_admin_override boolean DEFAULT true, p_publish boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_steps   jsonb;
  v_def     uuid;
  v_version uuid;
  v_no      int;
  s         jsonb;
BEGIN
  PERFORM wf_require_admin(p_tenant);
  IF p_workflow_type NOT IN ('regularize') THEN
    RAISE EXCEPTION 'Unknown workflow type %', p_workflow_type;
  END IF;
  v_steps := wf_validate_steps(p_tenant, p_steps);

  INSERT INTO workflow_definitions (tenant_id, workflow_type, name)
  VALUES (p_tenant, p_workflow_type, COALESCE(NULLIF(btrim(p_name), ''), 'Regularize approval'))
  ON CONFLICT (tenant_id, workflow_type)
    DO UPDATE SET name = EXCLUDED.name, updated_at = now()
  RETURNING id INTO v_def;

  DELETE FROM workflow_versions WHERE definition_id = v_def AND status = 'draft';
  IF p_publish THEN
    UPDATE workflow_versions SET status = 'archived' WHERE definition_id = v_def AND status = 'published';
  END IF;

  SELECT COALESCE(max(version_no), 0) + 1 INTO v_no FROM workflow_versions WHERE definition_id = v_def;
  INSERT INTO workflow_versions (tenant_id, definition_id, version_no, status, allow_admin_override,
                                 created_by, published_at)
  VALUES (p_tenant, v_def, v_no, CASE WHEN p_publish THEN 'published' ELSE 'draft' END,
          COALESCE(p_allow_admin_override, true), auth.uid(), CASE WHEN p_publish THEN now() END)
  RETURNING id INTO v_version;

  FOR s IN SELECT value FROM jsonb_array_elements(v_steps) LOOP
    INSERT INTO workflow_steps (tenant_id, version_id, step_order, name, approver_type, approver_profile_id, conditions)
    VALUES (p_tenant, v_version, (s ->> 'step_order')::int, s ->> 'name', s ->> 'approver_type',
            NULLIF(s ->> 'approver_profile_id', '')::uuid, s -> 'conditions');
  END LOOP;

  INSERT INTO audit_logs (tenant_id, actor_id, action, target_type, target_id, new_value)
  VALUES (p_tenant, auth.uid(), CASE WHEN p_publish THEN 'workflow_published' ELSE 'workflow_draft_saved' END,
          'workflow_version', v_version,
          jsonb_build_object('workflow_type', p_workflow_type, 'version_no', v_no,
                             'allow_admin_override', COALESCE(p_allow_admin_override, true), 'steps', v_steps));
  RETURN v_version;
END $$;

-- Stop routing new requests (running ones finish on their own version).
CREATE OR REPLACE FUNCTION wf_unpublish(p_tenant uuid, p_workflow_type text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM wf_require_admin(p_tenant);
  UPDATE workflow_versions v SET status = 'archived'
    FROM workflow_definitions d
   WHERE d.id = v.definition_id AND d.tenant_id = p_tenant AND d.workflow_type = p_workflow_type
     AND v.status = 'published'
  RETURNING v.id INTO v_id;
  IF v_id IS NOT NULL THEN
    INSERT INTO audit_logs (tenant_id, actor_id, action, target_type, target_id)
    VALUES (p_tenant, auth.uid(), 'workflow_unpublished', 'workflow_version', v_id);
  END IF;
END $$;

-- "Test route": who would approve a request from p_profile, for the given
-- (draft) steps or, when p_steps is NULL, the live version. p_days_back
-- stands in for how old the regularized day is.
CREATE OR REPLACE FUNCTION wf_preview(p_tenant uuid, p_workflow_type text, p_profile uuid,
                                      p_steps jsonb DEFAULT NULL, p_days_back int DEFAULT 1)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_steps   jsonb;
  v_payload jsonb;
  v_plan    jsonb;
BEGIN
  PERFORM wf_require_admin(p_tenant);
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_profile AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Pick an employee of this company.';
  END IF;
  IF p_steps IS NULL THEN
    SELECT wf_version_steps(v.id) INTO v_steps
      FROM workflow_versions v JOIN workflow_definitions d ON d.id = v.definition_id
     WHERE d.tenant_id = p_tenant AND d.workflow_type = p_workflow_type AND v.status = 'published';
    IF v_steps IS NULL THEN
      RAISE EXCEPTION 'There is no live workflow to test. Publish one, or test the steps you are editing.';
    END IF;
  ELSE
    v_steps := wf_validate_steps(p_tenant, p_steps);
  END IF;

  SELECT jsonb_build_object('days_back', COALESCE(p_days_back, 1), 'department', p.department,
                            'outlet_id', p.outlet_id, 'requester_role', p.role,
                            'has_clock_in', true, 'has_clock_out', true)
    INTO v_payload FROM profiles p WHERE p.id = p_profile;
  v_plan := wf_plan(p_tenant, p_workflow_type, p_profile, v_steps, v_payload);

  RETURN (SELECT COALESCE(jsonb_agg(e || jsonb_build_object(
            'approver_names', (SELECT COALESCE(jsonb_agg(wf_name(x::uuid)), '[]'::jsonb)
                                 FROM jsonb_array_elements_text(e -> 'approver_ids') x))
            ORDER BY (e ->> 'step_order')::int), '[]'::jsonb)
            FROM jsonb_array_elements(v_plan) e);
END $$;

-- ── 13. Regularize hooks ────────────────────────────────────────────────────

-- AFTER INSERT: start a workflow for a Pending request. Never blocks the
-- request: a failure is logged and the request keeps the old routing.
CREATE OR REPLACE FUNCTION trg_wf_start_regularize()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status = 'Pending' THEN
    BEGIN
      PERFORM wf_start('regularize', NEW.id, NEW.tenant_id, NEW.profile_id);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO audit_logs (tenant_id, actor_id, action, target_type, target_id, new_value)
      VALUES (NEW.tenant_id, NEW.profile_id, 'workflow_start_failed', 'regularize_request', NEW.id,
              jsonb_build_object('error', SQLERRM));
    END;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS zz_wf_start_regularize ON regularize_requests;
CREATE TRIGGER zz_wf_start_regularize AFTER INSERT ON regularize_requests
  FOR EACH ROW EXECUTE FUNCTION trg_wf_start_regularize();

-- BEFORE UPDATE OF status: a request inside a running workflow is decided
-- only through wf_act(). service_role / SQL editor (no signed-in user) may
-- still change it; the AFTER trigger then closes the workflow.
CREATE OR REPLACE FUNCTION trg_wf_guard_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND COALESCE(current_setting('app.workflow_engine', true), '') <> 'on'
     AND auth.uid() IS NOT NULL
     AND COALESCE(auth.role(), '') <> 'service_role'
     AND EXISTS (SELECT 1 FROM workflow_instances
                  WHERE entity_type = TG_ARGV[0] AND entity_id = NEW.id AND status = 'pending') THEN
    RAISE EXCEPTION 'This request is going through an approval workflow. Approve or reject it from the Regularize page, one step at a time.'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_wf_guard_regularize_status ON regularize_requests;
CREATE TRIGGER trg_wf_guard_regularize_status BEFORE UPDATE OF status ON regularize_requests
  FOR EACH ROW EXECUTE FUNCTION trg_wf_guard_status('regularize');

-- AFTER UPDATE (decided outside the engine) / AFTER DELETE: close the workflow.
CREATE OR REPLACE FUNCTION trg_wf_close_outside()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_inst record;
  v_row  record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := OLD;
  ELSE
    v_row := NEW;
    IF NEW.status IS NOT DISTINCT FROM OLD.status
       OR COALESCE(current_setting('app.workflow_engine', true), '') = 'on' THEN
      RETURN NULL;
    END IF;
  END IF;

  SELECT * INTO v_inst FROM workflow_instances
   WHERE entity_type = TG_ARGV[0] AND entity_id = v_row.id AND status = 'pending'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE workflow_instance_steps SET status = 'cancelled'
   WHERE instance_id = v_inst.id AND status IN ('pending', 'waiting');
  UPDATE workflow_instances
     SET status = CASE WHEN TG_OP = 'DELETE' THEN 'cancelled' ELSE 'closed' END, completed_at = now()
   WHERE id = v_inst.id;
  INSERT INTO approval_actions (tenant_id, instance_id, step_order, actor_id, action, comment)
  VALUES (v_inst.tenant_id, v_inst.id, v_inst.current_step_order, auth.uid(),
          CASE WHEN TG_OP = 'DELETE' THEN 'cancelled' ELSE 'closed_outside' END,
          CASE WHEN TG_OP = 'DELETE' THEN 'Request deleted'
               ELSE 'Request set to ' || NEW.status || ' outside the workflow' END);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS zz_wf_close_regularize_update ON regularize_requests;
CREATE TRIGGER zz_wf_close_regularize_update AFTER UPDATE OF status ON regularize_requests
  FOR EACH ROW EXECUTE FUNCTION trg_wf_close_outside('regularize');
DROP TRIGGER IF EXISTS zz_wf_close_regularize_delete ON regularize_requests;
CREATE TRIGGER zz_wf_close_regularize_delete AFTER DELETE ON regularize_requests
  FOR EACH ROW EXECUTE FUNCTION trg_wf_close_outside('regularize');

-- ── 14. Grants ──────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION wf_feature_on(uuid, uuid)                                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_name(uuid)                                            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_direct_manager(uuid)                                  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_department_head(uuid)                                 FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_delegate(uuid, text)                                  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_resolve_approvers(uuid, text, uuid, text, uuid)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_payload(text, uuid)                                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_version_steps(uuid)                                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_plan(uuid, text, uuid, jsonb, jsonb)                  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_entity_label(text, uuid)                              FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_notify(uuid, uuid[], uuid, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_notify_current_step(uuid, uuid)                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_finalize_entity(text, uuid, text, uuid)               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_start(text, uuid, uuid, uuid)                         FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_can_act(uuid, uuid)                                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_require_admin(uuid)                                   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION wf_validate_steps(uuid, jsonb)                           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION trg_wf_start_regularize()                                FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION trg_wf_guard_status()                                    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION trg_wf_close_outside()                                   FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION wf_act(uuid, text, text)                       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wf_list(text, uuid[])                          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wf_get(uuid, text)                             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wf_save(uuid, text, text, jsonb, boolean, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wf_unpublish(uuid, text)                       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wf_preview(uuid, text, uuid, jsonb, int)       FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION wf_act(uuid, text, text)                       TO authenticated;
GRANT EXECUTE ON FUNCTION wf_list(text, uuid[])                          TO authenticated;
GRANT EXECUTE ON FUNCTION wf_get(uuid, text)                             TO authenticated;
GRANT EXECUTE ON FUNCTION wf_save(uuid, text, text, jsonb, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION wf_unpublish(uuid, text)                       TO authenticated;
GRANT EXECUTE ON FUNCTION wf_preview(uuid, text, uuid, jsonb, int)       TO authenticated;
