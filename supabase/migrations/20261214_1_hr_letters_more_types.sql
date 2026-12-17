-- =============================================================
-- HR Letters: Verbal / Written Warning letters and the PIP Review Record
-- (14 Dec 2026, asked for by Raniwala). Builds on 20261207_1_hr_letters.
--
--   warning_first   Verbal Warning Letter (first warning, irregular attendance)
--   warning_final   Written Warning Letter (final warning; cites the date
--                   the verbal warning was given)
--   pip_review      PIP Review Record: the review table, final assessment
--                   and manager's remarks that used to sit at the foot of
--                   the PIP letter, now sent on its own to the employee's
--                   reporting manager as the PIP's second phase. Its row's
--                   profile_id is the MANAGER (who receives and reads it, so
--                   the employee never sees it); fields.about_profile_id is
--                   the employee; pip_id is the PIP it reviews.
--
-- 'attendance_warning' stays allowed: letters already issued as the single
-- warning letter keep showing and can be emailed again; the web no longer
-- issues new ones.
--
-- Only widens two CHECK constraints and rewords the hr_letters Services
-- row's description: no letter, employee, attendance or payroll row changes.
-- =============================================================

ALTER TABLE hr_letter_templates DROP CONSTRAINT IF EXISTS hr_letter_templates_letter_type_check;
ALTER TABLE hr_letter_templates ADD CONSTRAINT hr_letter_templates_letter_type_check
  CHECK (letter_type IN ('pip', 'pip_review', 'warning_first', 'warning_final', 'attendance_warning'));

ALTER TABLE hr_letters DROP CONSTRAINT IF EXISTS hr_letters_letter_type_check;
ALTER TABLE hr_letters ADD CONSTRAINT hr_letters_letter_type_check
  CHECK (letter_type IN ('pip', 'pip_review', 'warning_first', 'warning_final', 'attendance_warning'));

UPDATE features
   SET description = 'HR issues Verbal and Written Warning letters and Performance Improvement Plan letters from editable formats, and sends the PIP Review Record to the reporting manager: preview each letter, then send it to the CrewCore app and email.'
 WHERE key = 'hr_letters';

NOTIFY pgrst, 'reload schema';
