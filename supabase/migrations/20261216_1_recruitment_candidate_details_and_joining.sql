-- =============================================================
-- Recruitment flow, 16 Dec 2026 (Raniwala; HR and HR Support portals).
-- src/lib/recruitmentFlow.js and src/lib/ats/candidateDetails.js.
--
--   1. job_postings.posted_on — the outside platforms (Naukri, Indeed,
--      LinkedIn, WhatsApp …) a job is also posted on.
--   2. referrals.candidate_details — the essentials read from the resume and
--      checked by HR: first / middle / surname, father's name, DOB, gender,
--      address, education rows, current job, CTC, notice period.
--      referrals.hr_rank — HR's own order of a job's candidates, next to
--      the ATS score order.
--      referrals.joining_invite_id — the joiner link sent when HR approved.
--   3. joining_invites.referral_id — the candidate a joiner link was made
--      for; joining_invites.prefill — that candidate's details in the
--      joining form's own keys, so the joiner checks instead of retyping.
--      Only the joiner's own answers go in `details`, as before.
--   4. The link and the candidate stay in step from the database:
--      a link made for a candidate is saved on the candidate; a joiner
--      finalised as an employee moves the candidate to "Sent to Induction";
--      a cancelled link frees the candidate to be approved again.
--   5. joining_form_get also returns `prefill`.
--
-- Additive: new nullable/defaulted columns, two new triggers, one function
-- replaced (joining_form_get, same output plus one key). No payroll or
-- attendance data is touched; no existing row changes. Safe to re-run.
-- =============================================================

-- 1 ── Job postings: other platforms ──────────────────────────────────────────
ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS posted_on text[] NOT NULL DEFAULT '{}';
ALTER TABLE job_postings DROP CONSTRAINT IF EXISTS job_postings_posted_on_check;
ALTER TABLE job_postings ADD CONSTRAINT job_postings_posted_on_check CHECK (cardinality(posted_on) <= 20);

-- 2 ── Candidates ─────────────────────────────────────────────────────────────
ALTER TABLE referrals ADD COLUMN IF NOT EXISTS candidate_details jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE referrals DROP CONSTRAINT IF EXISTS referrals_candidate_details_check;
ALTER TABLE referrals ADD CONSTRAINT referrals_candidate_details_check
  CHECK (jsonb_typeof(candidate_details) = 'object' AND pg_column_size(candidate_details) <= 20000);

ALTER TABLE referrals ADD COLUMN IF NOT EXISTS hr_rank int;
ALTER TABLE referrals DROP CONSTRAINT IF EXISTS referrals_hr_rank_check;
ALTER TABLE referrals ADD CONSTRAINT referrals_hr_rank_check CHECK (hr_rank IS NULL OR hr_rank BETWEEN 1 AND 100000);

ALTER TABLE referrals ADD COLUMN IF NOT EXISTS joining_invite_id uuid REFERENCES joining_invites(id) ON DELETE SET NULL;

-- Only HR / managers rank candidates (an employee's referral, from the web
-- or the mobile app, starts unranked), and only the database links a
-- candidate to a joiner link (step 4).
CREATE OR REPLACE FUNCTION trg_referrals_hr_fields_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.joining_invite_id := NULL;
      IF coalesce((SELECT my_role()), '') NOT IN ('admin', 'manager', 'superadmin') THEN
        NEW.hr_rank := NULL;
      END IF;
    ELSIF NEW.joining_invite_id IS NOT NULL THEN
      -- may be cleared (link deleted with its company), never re-pointed
      NEW.joining_invite_id := OLD.joining_invite_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS referrals_hr_fields_guard ON referrals;
CREATE TRIGGER referrals_hr_fields_guard BEFORE INSERT OR UPDATE ON referrals
  FOR EACH ROW EXECUTE FUNCTION trg_referrals_hr_fields_guard();
REVOKE EXECUTE ON FUNCTION trg_referrals_hr_fields_guard() FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_referrals_job_hr_rank ON referrals(job_posting_id, hr_rank) WHERE hr_rank IS NOT NULL;

-- 3 ── Joiner links made for a candidate ─────────────────────────────────────
ALTER TABLE joining_invites ADD COLUMN IF NOT EXISTS referral_id uuid REFERENCES referrals(id) ON DELETE SET NULL;
ALTER TABLE joining_invites ADD COLUMN IF NOT EXISTS prefill jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE joining_invites DROP CONSTRAINT IF EXISTS joining_invites_prefill_check;
ALTER TABLE joining_invites ADD CONSTRAINT joining_invites_prefill_check CHECK (jsonb_typeof(prefill) = 'object');
-- One live link per candidate; a cancelled one doesn't count.
CREATE UNIQUE INDEX IF NOT EXISTS uq_joining_invites_referral
  ON joining_invites(referral_id) WHERE referral_id IS NOT NULL AND status <> 'Cancelled';

-- The candidate must be this company's; the link's candidate never changes;
-- prefill keeps only the joining form's own keys (joining__clean_details).
-- SECURITY DEFINER because joining__clean_details is not callable by HR's role.
CREATE OR REPLACE FUNCTION trg_joining_invites_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- cleared when the candidate is deleted (with their job posting), never re-pointed
    IF NEW.referral_id IS NOT NULL THEN NEW.referral_id := OLD.referral_id; END IF;
    IF NEW.prefill IS DISTINCT FROM OLD.prefill THEN NEW.prefill := OLD.prefill; END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind = 'documents' THEN
    NEW.referral_id := NULL;
    NEW.prefill := '{}'::jsonb;
    RETURN NEW;
  END IF;
  IF NEW.referral_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM referrals r WHERE r.id = NEW.referral_id AND r.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'Candidate not found for this company.' USING ERRCODE = '42501';
  END IF;
  NEW.prefill := joining__clean_details(NEW.prefill);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS joining_invites_candidate ON joining_invites;
CREATE TRIGGER joining_invites_candidate BEFORE INSERT OR UPDATE ON joining_invites
  FOR EACH ROW EXECUTE FUNCTION trg_joining_invites_candidate();
REVOKE EXECUTE ON FUNCTION trg_joining_invites_candidate() FROM PUBLIC, anon, authenticated;

-- 4 ── Keep the candidate in step with the link ──────────────────────────────
CREATE OR REPLACE FUNCTION trg_joining_invites_candidate_sync()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.referral_id IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    UPDATE referrals SET joining_invite_id = NEW.id WHERE id = NEW.referral_id;
  ELSIF NEW.status = 'Joined' AND OLD.status <> 'Joined' THEN
    UPDATE referrals SET stage = 'Sent to Induction', status = 'Hired'
     WHERE id = NEW.referral_id AND stage NOT IN ('Rejected', 'Withdrawn', 'Sent to Induction');
  ELSIF NEW.status = 'Cancelled' AND OLD.status <> 'Cancelled' THEN
    UPDATE referrals SET joining_invite_id = NULL WHERE id = NEW.referral_id AND joining_invite_id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS joining_invites_candidate_sync ON joining_invites;
CREATE TRIGGER joining_invites_candidate_sync AFTER INSERT OR UPDATE OF status ON joining_invites
  FOR EACH ROW EXECUTE FUNCTION trg_joining_invites_candidate_sync();
REVOKE EXECUTE ON FUNCTION trg_joining_invites_candidate_sync() FROM PUBLIC, anon, authenticated;

-- 5 ── The joiner's page gets the prefill (20261115_4 + 'prefill') ───────────
CREATE OR REPLACE FUNCTION joining_form_get(p_token text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  i joining_invites;
  v_company text;
  v_state text;
  v_emp_code text;
BEGIN
  i := joining__invite(p_token);
  IF i.id IS NULL THEN RETURN jsonb_build_object('state', 'invalid'); END IF;
  SELECT company_name INTO v_company FROM tenants WHERE id = i.tenant_id;
  IF i.kind = 'documents' THEN
    SELECT employee_id INTO v_emp_code FROM profiles WHERE id = i.profile_id;
  END IF;

  v_state := CASE
    WHEN i.status = 'Cancelled' THEN 'closed'
    WHEN i.status = 'Joined' THEN 'joined'
    WHEN i.status = 'Submitted' THEN 'submitted'
    WHEN i.expires_at <= now() THEN 'expired'
    ELSE 'open' END;

  IF v_state IN ('closed', 'expired') THEN
    RETURN jsonb_build_object('state', v_state, 'kind', i.kind, 'company', v_company,
                              'temp_code', i.temp_code, 'employee_code', v_emp_code);
  END IF;

  IF i.opened_at IS NULL THEN
    UPDATE joining_invites SET opened_at = now() WHERE id = i.id;
  END IF;

  RETURN jsonb_build_object(
    'state', v_state,
    'kind', i.kind,
    'company', v_company,
    'temp_code', i.temp_code,
    'employee_code', v_emp_code,
    'full_name', i.full_name,
    'phone', i.phone,
    'email', i.email,
    'department', i.department,
    'designation', i.designation,
    'outlet', (SELECT name FROM outlets WHERE id = i.outlet_id),
    'expected_join_date', i.expected_join_date,
    'expires_at', i.expires_at,
    'status', i.status,
    'hr_note', CASE WHEN i.status = 'Changes Requested' THEN i.hr_note ELSE '' END,
    'details', CASE WHEN i.kind = 'documents' THEN '{}'::jsonb ELSE i.details END,
    'prefill', CASE WHEN i.kind = 'documents' THEN '{}'::jsonb ELSE i.prefill END,
    'required_docs', i.required_docs,
    'documents', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', d.id, 'doc_type_id', d.doc_type_id, 'file_name', d.file_name,
                                          'size_bytes', d.size_bytes, 'uploaded_at', d.uploaded_at)
                       ORDER BY d.uploaded_at)
        FROM joining_invite_documents d WHERE d.invite_id = i.id AND d.removed_at IS NULL), '[]'::jsonb)
  );
END $$;
REVOKE ALL ON FUNCTION joining_form_get(text) FROM public;
GRANT EXECUTE ON FUNCTION joining_form_get(text) TO anon, authenticated;
