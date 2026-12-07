-- Minimal stand-in for the live Supabase schema the workflow engine touches.
-- LOCAL ONLY (throwaway Postgres). Used by approval_workflow_engine_local_test.sql.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS pgcrypto;
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT current_setting('request.jwt.claims', true)::jsonb ->> 'role' $$;

CREATE TABLE tenants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_name text);
CREATE TABLE outlets (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES tenants(id));
CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid REFERENCES tenants(id),
  first_name text, last_name text, department text, role text, status text DEFAULT 'Active',
  outlet_id uuid, manager_id uuid, hod_id uuid);

CREATE OR REPLACE FUNCTION my_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM profiles WHERE id = auth.uid() $$;
CREATE OR REPLACE FUNCTION my_tenant_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT tenant_id FROM profiles WHERE id = auth.uid() $$;

CREATE TABLE features (key text PRIMARY KEY, name text, category text, description text, sort_order int,
                       created_at timestamptz DEFAULT now(), is_premium boolean DEFAULT false);
CREATE TABLE company_feature_toggles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid,
                                      outlet_id uuid, feature_key text REFERENCES features(key), enabled boolean);

CREATE TABLE reporting_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, profile_id uuid, related_profile_id uuid,
  relationship_type text, is_primary boolean DEFAULT true, valid_from date DEFAULT current_date, valid_to date);
CREATE TABLE approval_delegations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, delegator_id uuid, delegate_id uuid,
  starts_at timestamptz, ends_at timestamptz, scope text DEFAULT 'ALL');
ALTER TABLE approval_delegations ENABLE ROW LEVEL SECURITY;
GRANT INSERT, DELETE ON approval_delegations TO authenticated;
-- the Phase 1 (20260823_2) policies, as on live
CREATE POLICY "approval_delegations: involved parties or admin can select" ON approval_delegations FOR SELECT
  USING (tenant_id = my_tenant_id() AND (delegator_id = auth.uid() OR delegate_id = auth.uid() OR my_role() IN ('admin','manager','superadmin')));
CREATE POLICY "approval_delegations: self or admin/manager can insert" ON approval_delegations FOR INSERT
  WITH CHECK (tenant_id = my_tenant_id() AND (delegator_id = auth.uid() OR my_role() IN ('admin','manager','superadmin')));
CREATE POLICY "approval_delegations: self or admin/manager can delete" ON approval_delegations FOR DELETE
  USING (tenant_id = my_tenant_id() AND (delegator_id = auth.uid() OR my_role() IN ('admin','manager','superadmin')));
CREATE TABLE audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, actor_id uuid,
  action text, target_type text, target_id uuid, old_value jsonb, new_value jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE app_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, profile_id uuid,
  actor_id uuid, type text, title text, body text, link_key text, related_id uuid, is_read boolean DEFAULT false,
  created_at timestamptz DEFAULT now());

CREATE TABLE regularize_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, profile_id uuid NOT NULL,
  date date NOT NULL, clock_in_time time, clock_out_time time, reason text NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected')),
  reviewed_by uuid, created_at timestamptz DEFAULT now(), reviewed_at timestamptz,
  required_approver_role text NOT NULL DEFAULT 'admin', approval_level text, submitted_by uuid);
ALTER TABLE regularize_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_insert ON regularize_requests FOR INSERT WITH CHECK (profile_id = auth.uid());
CREATE POLICY own_select ON regularize_requests FOR SELECT USING (profile_id = auth.uid());
CREATE POLICY reviewer_select ON regularize_requests FOR SELECT USING (my_role() IN ('admin','manager','superadmin'));
CREATE POLICY reviewer_update ON regularize_requests FOR UPDATE USING (my_role() IN ('admin','manager','superadmin'));
CREATE POLICY own_delete ON regularize_requests FOR DELETE USING (profile_id = auth.uid() AND status = 'Pending');
GRANT SELECT, INSERT, UPDATE, DELETE ON regularize_requests TO authenticated;

-- Stand-in for trg_apply_approved_regularize_request: records that the day was applied.
CREATE TABLE applied_days (request_id uuid, applied_at timestamptz DEFAULT now());
CREATE OR REPLACE FUNCTION apply_approved_regularize_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF NEW.status = 'Approved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'Approved') THEN
    INSERT INTO applied_days (request_id) VALUES (NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_apply_approved_regularize_request AFTER INSERT OR UPDATE OF status ON regularize_requests
  FOR EACH ROW EXECUTE FUNCTION apply_approved_regularize_request();

GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO authenticated;
