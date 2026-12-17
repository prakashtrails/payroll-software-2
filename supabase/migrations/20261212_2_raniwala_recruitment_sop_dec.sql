-- Raniwala Recruitment SOP, Dec 2026 revision (src/lib/recruitmentSop.js).
--  1. Interview step 4 "Policies Communicated" becomes a candidate stage
--     (between Final Interview and Document Collection).
--  2. MRF step 3 "Position request received": headcount_requests gets
--     position_received_at, set by the assigned recruiter (or an admin)
--     through acknowledge_headcount_request(). Only admins may UPDATE
--     headcount_requests directly, so the recruiter goes through this RPC,
--     which touches that one column only.
--  3. Raniwala's joining checklist library follows the SOP's steps 10-17:
--     adds the KRA, pre-joining, orientation and extra joining-day items, and
--     re-orders/re-categorises the 21 items seeded by 20260820_9.
-- Touches no payroll or attendance data. Safe to re-run.

-- 1 ── Candidate stage ────────────────────────────────────────────────────────
ALTER TABLE referrals DROP CONSTRAINT IF EXISTS referrals_stage_check;
ALTER TABLE referrals ADD CONSTRAINT referrals_stage_check CHECK (stage IN (
  'Applied', 'Shortlisted', 'PI Round', 'Technical Interview', 'Final Interview',
  'Policies Communicated', 'Document Collection', 'Background Verification',
  'LOI & Police Verification', 'Offer Sent', 'Offer Accepted', 'Sent to Induction',
  'Rejected', 'Withdrawn'
));

-- 2 ── MRF step 3 ─────────────────────────────────────────────────────────────
ALTER TABLE headcount_requests ADD COLUMN IF NOT EXISTS position_received_at timestamptz;

CREATE OR REPLACE FUNCTION acknowledge_headcount_request(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE headcount_requests
     SET position_received_at = COALESCE(position_received_at, now())
   WHERE id = p_id
     AND tenant_id = my_tenant_id()
     AND (assigned_recruiter_id = auth.uid() OR my_role() IN ('admin', 'superadmin'));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only the assigned recruiter or HR can acknowledge this requisition';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION acknowledge_headcount_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION acknowledge_headcount_request(uuid) TO authenticated;

-- 3 ── Raniwala joining checklist (steps 10-17) ───────────────────────────────
-- Keep in step with RECRUITMENT_CHECKLIST_DEFAULTS in src/lib/recruitmentSop.js.
INSERT INTO onboarding_checklist_items (tenant_id, title, description, category, sort_order)
SELECT '123c949a-329f-4a48-bb25-eed41a390cf4'::uuid, v.title, v.description, v.category, v.sort_order
FROM (VALUES
  ('Laptop/Desktop assigned',                          'IT allocates the joiner''s laptop or desktop.',                                                     'IT Setup',      110),
  ('Company email created',                            'Official email ID created for the new joiner.',                                                     'IT Setup',      120),
  ('Phone/extension provisioned',                      'Mobile phone allocated, if applicable.',                                                            'IT Setup',      130),
  ('Required software installed',                      'Required software installed and system access granted.',                                           'IT Setup',      140),
  ('Desk/workstation assigned',                        'Workstation/seating arrangement confirmed.',                                                        'Admin Setup',   210),
  ('Stationery kit issued',                            'Stationery requirements fulfilled.',                                                                'Admin Setup',   220),
  ('Access card/biometric enrolled',                   'Department-specific requirements set up, if any.',                                                  'Admin Setup',   230),
  ('KRAs requested from Hiring Manager/HOD',           'Recruiter asks the Hiring Manager/HOD for the KRAs and role expectations, and follows up.',         'KRA',           310),
  ('KRAs received before joining',                     'HR Manager makes sure the KRAs arrive before the DOJ; chases the department if late.',             'KRA',           320),
  ('Joining confirmation obtained',                    'Joining confirmed with the candidate.',                                                             'Pre-Joining',   410),
  ('Documents collected and verified',                 'All required documents collected and verified, as per the Pre-Joining Checklist.',                 'Pre-Joining',   420),
  ('Joining details shared with candidate',            'Reporting time, reporting manager and office location shared.',                                     'Pre-Joining',   430),
  ('HR Manager updated on joining status',             'Joining status and onboarding readiness reported to the HR Manager.',                               'Pre-Joining',   440),
  ('Joining Form signed',                              'Joining Form signed and filed.',                                                                    'Documents',     510),
  ('Offer Letter signed',                              'Offer Letter signed and filed.',                                                                    'Documents',     520),
  ('Appointment Letter signed',                        'Appointment Letter signed and filed.',                                                              'Documents',     530),
  ('NDA signed',                                       'Non-Disclosure Agreement signed and filed.',                                                        'Documents',     540),
  ('PF Form submitted',                                'PF Form completed, if applicable.',                                                                 'Documents',     550),
  ('ESIC Form submitted',                              'ESIC Form completed, if applicable.',                                                               'Documents',     560),
  ('Other declarations signed',                        'Any other company-required declarations/forms signed.',                                             'Documents',     570),
  ('Joining file verified',                            'All signatures checked and the joining file complete before it goes to HR records.',               'Documents',     580),
  ('Induction PPT delivered',                          'Company induction presentation walked through.',                                                   'Induction',     610),
  ('Company policies shared',                          'Policies, code of conduct, org structure and culture covered.',                                     'Induction',     620),
  ('Employee handbook shared',                         'Employee Handbook and Policy Manual shared.',                                                       'Induction',     630),
  ('KRA handed over',                                  'Approved KRAs from the Hiring Manager/HOD handed over to the new joiner.',                           'Induction',     640),
  ('Employee queries addressed',                       'Questions answered and guidance given.',                                                            'Induction',     650),
  ('Office orientation done',                          'Office orientation session conducted.',                                                             'Orientation',   710),
  ('Introduced to departments and key team members',   'New joiner introduced across departments.',                                                         'Orientation',   720),
  ('Reporting structure explained',                    'Basic operating procedures and reporting structure explained.',                                     'Orientation',   730),
  ('Buddy introduced',                                 'Buddy assigned to support the joiner for the first 15 days.',                                       'Buddy',         810),
  ('First-week check-in completed',                    'Buddy check-in during the first week of joining.',                                                  'Buddy',         820),
  ('Factory visit scheduled',                          'Factory HR schedules a factory walkthrough for applicable joiners.',                               'Factory Visit', 910),
  ('Production orientation completed',                 'Manufacturing and production process, product journey and craftsmanship covered.',                 'Factory Visit', 920),
  ('Safety and quality briefing completed',            'Safety guidelines, compliance, quality standards and factory operations covered.',                 'Factory Visit', 930)
) AS v(title, description, category, sort_order)
WHERE EXISTS (SELECT 1 FROM tenants WHERE id = '123c949a-329f-4a48-bb25-eed41a390cf4')
ON CONFLICT (tenant_id, title) DO UPDATE
  SET description = EXCLUDED.description,
      category    = EXCLUDED.category,
      sort_order  = EXCLUDED.sort_order;
