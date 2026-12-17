-- =============================================================
-- Payroll checker checkpoints (12 Dec 2026).
--
-- User: every error, warning and checkpoint on the Salary Sheet review's
-- "For the payroll checker" panel gets a checkpoint. HR assigns an employee
-- to review it, and HR ticks it once it is checked — so it stays recorded
-- as done. (L1 is Raniwala's HR Support login, which has no payroll, so it
-- has no part here; L2 is HR — just the tick.)
--
-- One row per company, month and check (check_id = the card's id in
-- lib/checkerPack checkerHighlights: bank-file, errors, no-ifsc, …).
-- The trigger stamps the names and times, so no screen can fake them:
--   * the reviewer must be someone in the same company;
--   * a tick is always the person logged in (auth.uid()).
-- Rows are never deleted (the record of who checked what stays).
--
-- New table and one trigger function only: no existing table or row changes.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.payroll_checker_signoffs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  year           integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month          smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  check_id       text NOT NULL CHECK (length(check_id) BETWEEN 1 AND 60),
  -- The employee HR assigned to review this check
  assigned_to    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_name  text,
  assigned_by    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_at    timestamptz,
  -- HR's tick: checked
  checked_by     uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  checked_name   text,
  checked_at     timestamptz,
  checked_count  integer,  -- how many the check had when it was ticked
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, year, month, check_id)
);

CREATE OR REPLACE FUNCTION public.trg_payroll_checker_signoffs_rules()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  uid        uuid := auth.uid();
  o_assigned uuid;
  o_checked  uuid;
  who        text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.year <> OLD.year OR NEW.month <> OLD.month OR NEW.check_id <> OLD.check_id THEN
      RAISE EXCEPTION 'A checkpoint cannot be moved to another check or month';
    END IF;
    o_assigned := OLD.assigned_to; o_checked := OLD.checked_by;
  END IF;

  -- Reviewer assigned / changed / removed.
  IF NEW.assigned_to IS DISTINCT FROM o_assigned THEN
    IF NEW.assigned_to IS NOT NULL THEN
      SELECT COALESCE(NULLIF(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Unknown')
             || CASE WHEN NULLIF(trim(COALESCE(p.employee_id, '')), '') IS NULL THEN '' ELSE ' (' || trim(p.employee_id) || ')' END
        INTO who FROM profiles p WHERE p.id = NEW.assigned_to AND p.tenant_id = NEW.tenant_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'The reviewer must be an employee of this company'; END IF;
      NEW.assigned_name := who;
      NEW.assigned_by := uid; NEW.assigned_at := now();
    ELSE
      NEW.assigned_name := NULL; NEW.assigned_by := NULL; NEW.assigned_at := NULL;
    END IF;
  END IF;

  -- The tick. The SQL editor / service scripts (no logged-in user) are not checked.
  IF NEW.checked_by IS DISTINCT FROM o_checked THEN
    IF NEW.checked_by IS NOT NULL THEN
      IF uid IS NOT NULL AND NEW.checked_by <> uid THEN RAISE EXCEPTION 'You can only tick a checkpoint as yourself'; END IF;
      SELECT COALESCE(NULLIF(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Unknown')
        INTO who FROM profiles p WHERE p.id = NEW.checked_by;
      NEW.checked_name := COALESCE(who, 'Unknown'); NEW.checked_at := now();
    ELSE
      NEW.checked_name := NULL; NEW.checked_at := NULL; NEW.checked_count := NULL;
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payroll_checker_signoffs_rules ON public.payroll_checker_signoffs;
CREATE TRIGGER trg_payroll_checker_signoffs_rules
  BEFORE INSERT OR UPDATE ON public.payroll_checker_signoffs
  FOR EACH ROW EXECUTE FUNCTION public.trg_payroll_checker_signoffs_rules();

REVOKE ALL ON FUNCTION public.trg_payroll_checker_signoffs_rules() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.payroll_checker_signoffs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.payroll_checker_signoffs FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.payroll_checker_signoffs TO authenticated;

-- Full HR (admin), the super admin and management assign and tick; the
-- outlet manager reads. The HR Support login (no payroll) has no part here.
DROP POLICY IF EXISTS "payroll_checker_signoffs: signers read" ON public.payroll_checker_signoffs;
CREATE POLICY "payroll_checker_signoffs: signers read" ON public.payroll_checker_signoffs
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin', 'management', 'manager'));

DROP POLICY IF EXISTS "payroll_checker_signoffs: signers insert" ON public.payroll_checker_signoffs;
CREATE POLICY "payroll_checker_signoffs: signers insert" ON public.payroll_checker_signoffs
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin', 'management') AND NOT (SELECT my_is_hr_support()));

DROP POLICY IF EXISTS "payroll_checker_signoffs: signers update" ON public.payroll_checker_signoffs;
CREATE POLICY "payroll_checker_signoffs: signers update" ON public.payroll_checker_signoffs
  FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin', 'management') AND NOT (SELECT my_is_hr_support()))
  WITH CHECK (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin', 'management') AND NOT (SELECT my_is_hr_support()));

-- Live: everyone with the review open sees an assignment or a tick the moment it is saved.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'payroll_checker_signoffs'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.payroll_checker_signoffs;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
