-- =============================================================
-- Resume Screening: optional AI reading of resumes and job descriptions
-- (edge function ats-ai-read). Off for every company until a superadmin
-- switches "AI Resume Reading" on in Toggle Services — is_premium = true
-- makes ai_feature_enabled() and the web app's FeatureContext default it
-- to off.
--
-- Apply this BEFORE deploying ats-ai-read: without the features row,
-- ai_feature_enabled() treats an unknown key as an ordinary (on) feature.
--
-- Nothing else changes: the AI's reading is saved inside the existing
-- ats_screenings.parsed jsonb (parsed.ai), and the rule-based screening
-- keeps working with the feature off.
-- =============================================================

-- Usage + daily cap bucket for the new function.
ALTER TABLE ai_usage_daily DROP CONSTRAINT IF EXISTS ai_usage_daily_feature_check;
ALTER TABLE ai_usage_daily ADD CONSTRAINT ai_usage_daily_feature_check
  CHECK (feature IN ('assistant','meetings','ats'));

INSERT INTO features (key, name, category, description, sort_order, is_premium) VALUES
  ('ats_ai', 'AI Resume Reading', 'Premium',
   'Resume Screening reads each resume (and a pasted job description) with AI as well as its own rules: experience written as prose, unusual degree names and skills in other words are picked up. The resume text is sent to the AI provider; each resume is one AI request. Needs Resume Screening on.',
   740, true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category,
  description = EXCLUDED.description, sort_order = EXCLUDED.sort_order, is_premium = EXCLUDED.is_premium;
