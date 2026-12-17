-- Raniwala HR team KRAs and KPIs, from "HR Team Checklist.xlsx" (14 Dec 2026).
-- Each person's checklist tasks are grouped into KRAs (weights add up to 100%).
-- Each task is a KPI, and its frequency (Daily / Weekly / Monthly) is the target.
-- They show on the web under Performance → KRA & KPI, and in the app under Performance → KRAs.
--
--   Himanshi          (emp 365)  11 tasks → 3 KRAs
--   Rishab Chaudhary  (emp 453)  18 tasks → 5 KRAs
--   Vanshika Gaur     (emp 450)   8 tasks → 3 KRAs
--
-- Writes only kras / kra_kpis. Touches no payroll or attendance data.
-- Safe to re-run: a KRA that the person already has (same title) is skipped, along with its KPIs.
-- To undo: DELETE FROM kras WHERE tenant_id = '123c949a-329f-4a48-bb25-eed41a390cf4'
--          AND profile_id IN (<the three ids below>) AND description LIKE '%(HR Team Checklist)%';

BEGIN;

CREATE TEMP TABLE _hr_kra (
  profile_id uuid, kra_no int, kra_title text, kra_desc text, weight numeric,
  kpi_no int, kpi_title text, target text
) ON COMMIT DROP;

INSERT INTO _hr_kra VALUES
-- ── Himanshi (365), Talent Acquisition and Operation Executive ──────────────────
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 1, 'Recruitment & Requisitions',
   'Keep open positions moving: MRFs checked, candidates recorded against requisitions, follow-ups done. (HR Team Checklist)', 35,
   1, 'Check MRF against open positions', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 1, 'Recruitment & Requisitions', '', 35,
   2, 'Update candidate details against open requisition forms', 'Daily'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 1, 'Recruitment & Requisitions', '', 35,
   3, 'Follow up with selected / in-process candidates', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 2, 'Onboarding & Joining',
   'Every new joiner is pre-joined, onboarded, oriented and set up with assets on time. (HR Team Checklist)', 40,
   1, 'Pre-joining formalities', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 2, 'Onboarding & Joining', '', 40,
   2, 'Onboarding of new joiners', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 2, 'Onboarding & Joining', '', 40,
   3, 'Orientation of new joiners', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 2, 'Onboarding & Joining', '', 40,
   4, 'Communication with IT & Admin for asset requirements', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 2, 'Onboarding & Joining', '', 40,
   5, 'Welcome message in group', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 3, 'Employee Records & Registers',
   'Employee files, the RAG sheet, master data and the office gate pass register kept complete and current. (HR Team Checklist)', 25,
   1, 'Employee files completion', 'Weekly'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 3, 'Employee Records & Registers', '', 25,
   2, 'RAG sheet updation & master data updation', 'Daily'),
('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', 3, 'Employee Records & Registers', '', 25,
   3, 'Gate pass register - office', 'Daily'),

-- ── Rishab Chaudhary (453), Executive - HR Operations ──────────────────────────
('99896215-7daa-4881-8ce9-55c031969736', 1, 'Daily Attendance',
   'Attendance pulled, checked and shared every working day. (HR Team Checklist)', 30,
   1, 'ESSL portal - attendance', 'Daily'),
('99896215-7daa-4881-8ce9-55c031969736', 1, 'Daily Attendance', '', 30,
   2, 'Attendance dashboard - update', 'Daily'),
('99896215-7daa-4881-8ce9-55c031969736', 1, 'Daily Attendance', '', 30,
   3, 'Attendance sheet shared with HOD & Mukesh Sir', 'Daily by 12:00 pm'),
('99896215-7daa-4881-8ce9-55c031969736', 1, 'Daily Attendance', '', 30,
   4, 'Missed punch report', 'Daily'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs',
   'Attendance, late, leave and OT figures ready for salary preparation, and salary slips sent. (HR Team Checklist)', 30,
   1, 'Attendance taken for salary preparation', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs', '', 30,
   2, 'Monthly attendance list', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs', '', 30,
   3, 'Monthly OT list', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs', '', 30,
   4, 'Late count - monthly', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs', '', 30,
   5, 'Update late & leave status', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 2, 'Monthly Payroll Inputs', '', 30,
   6, 'Salary slip email to employees', 'Monthly'),
('99896215-7daa-4881-8ce9-55c031969736', 3, 'Leave, Late & OT Tracking',
   'Weekly tracking of late, leave and OT, reported to HR and the MDO department. (HR Team Checklist)', 20,
   1, 'Late count - weekly', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 3, 'Leave, Late & OT Tracking', '', 20,
   2, 'Leave tracker & OT preparation', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 3, 'Leave, Late & OT Tracking', '', 20,
   3, 'Weekly leave update to the MDO department', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 3, 'Leave, Late & OT Tracking', '', 20,
   4, 'HR report - attendance related', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 4, 'Employee Data & HR Systems',
   'Employee master data and the Saral & Matrix systems kept up to date. (HR Team Checklist)', 10,
   1, 'Employee master data update', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 4, 'Employee Data & HR Systems', '', 10,
   2, 'Saral & Matrix - update', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 5, 'Factory Labour Relations & Registers',
   'Labour grievances recorded and followed up, and the factory gate pass register maintained. (HR Team Checklist)', 10,
   1, 'Labour grievances - maintain file', 'Weekly'),
('99896215-7daa-4881-8ce9-55c031969736', 5, 'Factory Labour Relations & Registers', '', 10,
   2, 'Gate pass register - factory', 'Weekly'),

-- ── Vanshika Gaur (450), HR Executive ──────────────────────────────────────────
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 1, 'Recruitment & Requisitions',
   'Keep open positions moving: MRFs checked, candidates recorded against requisitions, follow-ups done. (HR Team Checklist)', 40,
   1, 'Check MRF against open positions', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 1, 'Recruitment & Requisitions', '', 40,
   2, 'Update candidate details against open requisition forms', 'Daily'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 1, 'Recruitment & Requisitions', '', 40,
   3, 'Follow up with selected / in-process candidates', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 2, 'Onboarding & Joining',
   'Every new joiner is pre-joined, onboarded and set up with assets on time. (HR Team Checklist)', 35,
   1, 'Pre-joining formalities', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 2, 'Onboarding & Joining', '', 35,
   2, 'Onboarding of new joiners', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 2, 'Onboarding & Joining', '', 35,
   3, 'Communication with IT & Admin for asset requirements', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 3, 'Employee Records',
   'Employee files, the RAG sheet and master data kept complete and current. (HR Team Checklist)', 25,
   1, 'Employee files completion', 'Weekly'),
('6b74c217-86d7-4f1b-892e-5ae22a7258b3', 3, 'Employee Records', '', 25,
   2, 'RAG sheet updation & master data updation', 'Daily');

-- KRAs: one row per (person, KRA). created_at is staggered so they list in the order above.
WITH k AS (
  SELECT DISTINCT ON (profile_id, kra_no) profile_id, kra_no, kra_title, weight,
         max(kra_desc) OVER (PARTITION BY profile_id, kra_no) AS kra_desc
  FROM _hr_kra
  ORDER BY profile_id, kra_no
)
INSERT INTO kras (tenant_id, profile_id, title, description, scope, weight, status, created_at)
SELECT '123c949a-329f-4a48-bb25-eed41a390cf4'::uuid, k.profile_id, k.kra_title, k.kra_desc, 'individual', k.weight, 'Active',
       now() + make_interval(secs => k.kra_no)
FROM k
JOIN profiles p ON p.id = k.profile_id AND p.tenant_id = '123c949a-329f-4a48-bb25-eed41a390cf4'
WHERE NOT EXISTS (SELECT 1 FROM kras x WHERE x.profile_id = k.profile_id AND x.title = k.kra_title);

-- KPIs, only under the KRAs this run just added (now() is the same all through the transaction).
INSERT INTO kra_kpis (kra_id, title, target, created_at)
SELECT kr.id, d.kpi_title, d.target, now() + make_interval(secs => d.kpi_no)
FROM _hr_kra d
JOIN kras kr ON kr.profile_id = d.profile_id AND kr.title = d.kra_title
WHERE kr.created_at = now() + make_interval(secs => d.kra_no);

-- Check: each person's KRAs, weight total and KPI count.
SELECT p.first_name, p.last_name, count(*) AS kras, sum(k.weight) AS weight_total,
       sum((SELECT count(*) FROM kra_kpis kp WHERE kp.kra_id = k.id)) AS kpis
FROM kras k
JOIN profiles p ON p.id = k.profile_id
WHERE k.profile_id IN ('f1494808-8b26-4fb2-bfab-d90fe3bedbcd', '99896215-7daa-4881-8ce9-55c031969736', '6b74c217-86d7-4f1b-892e-5ae22a7258b3')
  AND k.status <> 'Archived'
GROUP BY p.first_name, p.last_name;

COMMIT;
