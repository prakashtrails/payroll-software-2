-- =============================================================
-- HR Letters: Attendance Warning Letter and Performance Improvement
-- Plan (PIP) letters (7 Dec 2026, asked for by Raniwala).
--
-- HR edits a letter template (Raniwala's PIP format is the default),
-- picks employees, checks a preview of every employee's own letter and
-- then issues them. Each issued letter is one hr_letters row holding the
-- final text, so what the employee reads in the CrewCore app / web and
-- what was emailed never changes afterwards, even if the template does.
--
--   hr_letter_templates  one editable template per company per letter type
--   hr_letters           every issued letter (employee reads own, HR all)
--   hr_letter_mark()     the employee opens / acknowledges their letter
--
-- Delivery: the web app writes an app_notifications row per letter (its
-- trigger sends the app push) and calls the edge function hr-letter-email,
-- which emails the letter and writes email_status back here.
--
-- New tables and one function only: no existing table or row changes.
-- =============================================================

CREATE TABLE IF NOT EXISTS hr_letter_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  letter_type text NOT NULL CHECK (letter_type IN ('pip', 'attendance_warning')),
  subject     text NOT NULL DEFAULT '',
  body_html   text NOT NULL,
  updated_by  uuid REFERENCES profiles(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, letter_type)
);

CREATE TABLE IF NOT EXISTS hr_letters (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  profile_id      uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  letter_type     text NOT NULL CHECK (letter_type IN ('pip', 'attendance_warning')),
  subject         text NOT NULL,
  body_html       text NOT NULL,
  -- Which letterhead the letter is printed on ('raniwala', or NULL = plain).
  letterhead      text,
  -- The figures/dates the letter was filled with (dates, counts, concerns).
  fields          jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- A PIP letter also starts a PIP on the Performance > PIP page.
  pip_id          uuid REFERENCES pips(id) ON DELETE SET NULL,
  issued_by       uuid REFERENCES profiles(id) ON DELETE SET NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  email_to        text,
  email_status    text NOT NULL DEFAULT 'pending'
                    CHECK (email_status IN ('pending', 'sent', 'failed', 'skipped')),
  email_error     text,
  emailed_at      timestamptz,
  viewed_at       timestamptz,
  acknowledged_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_hr_letters_tenant_issued ON hr_letters(tenant_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_hr_letters_profile ON hr_letters(profile_id, issued_at DESC);

ALTER TABLE hr_letter_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_letters ENABLE ROW LEVEL SECURITY;

-- Templates: HR (admin) of the company only.
DROP POLICY IF EXISTS "hr_letter_templates: hr all" ON hr_letter_templates;
CREATE POLICY "hr_letter_templates: hr all"
  ON hr_letter_templates FOR ALL
  USING (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin'))
  WITH CHECK (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin'));

-- Letters: the employee reads their own; HR reads, issues and corrects.
DROP POLICY IF EXISTS "hr_letters: own or hr select" ON hr_letters;
CREATE POLICY "hr_letters: own or hr select"
  ON hr_letters FOR SELECT
  USING (tenant_id = (SELECT my_tenant_id())
         AND (profile_id = (SELECT auth.uid()) OR (SELECT my_role()) IN ('admin', 'superadmin')));

DROP POLICY IF EXISTS "hr_letters: hr insert" ON hr_letters;
CREATE POLICY "hr_letters: hr insert"
  ON hr_letters FOR INSERT
  WITH CHECK (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin')
              AND issued_by = (SELECT auth.uid()));

DROP POLICY IF EXISTS "hr_letters: hr update" ON hr_letters;
CREATE POLICY "hr_letters: hr update"
  ON hr_letters FOR UPDATE
  USING (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin'))
  WITH CHECK (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin'));

DROP POLICY IF EXISTS "hr_letters: hr delete" ON hr_letters;
CREATE POLICY "hr_letters: hr delete"
  ON hr_letters FOR DELETE
  USING (tenant_id = (SELECT my_tenant_id()) AND (SELECT my_role()) IN ('admin', 'superadmin'));

-- The employee marks their own letter opened, and optionally acknowledged.
-- Only those two timestamps; first time wins, so re-opening keeps the date.
CREATE OR REPLACE FUNCTION hr_letter_mark(p_letter_id uuid, p_acknowledge boolean DEFAULT false)
RETURNS hr_letters
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row hr_letters;
BEGIN
  UPDATE hr_letters
     SET viewed_at = COALESCE(viewed_at, now()),
         acknowledged_at = CASE WHEN p_acknowledge THEN COALESCE(acknowledged_at, now()) ELSE acknowledged_at END
   WHERE id = p_letter_id
     AND profile_id = auth.uid()
  RETURNING * INTO v_row;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Letter not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION hr_letter_mark(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION hr_letter_mark(uuid, boolean) TO authenticated;

-- Toggle Services row (the web registry would also upsert it on first open).
INSERT INTO features (key, name, category, description, sort_order) VALUES
  ('hr_letters', 'Warning Letters & PIP', 'Performance',
   'HR issues Attendance Warning Letters and Performance Improvement Plan letters from an editable template: preview each employee''s letter, then send it to their CrewCore app and email.',
   435)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category,
  description = EXCLUDED.description, sort_order = EXCLUDED.sort_order;

NOTIFY pgrst, 'reload schema';
