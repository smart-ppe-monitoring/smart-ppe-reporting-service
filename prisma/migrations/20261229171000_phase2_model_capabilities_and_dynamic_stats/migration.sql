-- Phase 2: ModelCapability manifest & dynamic ReportStatistic dimensions

ALTER TABLE "ai_model_versions"
  ADD COLUMN IF NOT EXISTS "capabilities" JSONB;

UPDATE "ai_model_versions"
SET "capabilities" = jsonb_build_object(
  'modelFamily', 'YOLO11',
  'task', 'OBJECT_DETECTION',
  'supportedClasses', jsonb_build_array('person', 'helmet', 'safety_vest'),
  'supportedRuleCodes', jsonb_build_array('NO_HELMET', 'NO_VEST', 'RESTRICTED_AREA')
)
WHERE "capabilities" IS NULL;

ALTER TABLE "report_statistics"
  ALTER COLUMN "violation_type" TYPE VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "zone_id" UUID,
  ADD COLUMN IF NOT EXISTS "model_version_id" UUID,
  ADD COLUMN IF NOT EXISTS "rule_category" VARCHAR(30);

CREATE INDEX IF NOT EXISTS "report_statistics_site_id_stat_date_rule_category_idx"
  ON "report_statistics"("site_id", "stat_date", "rule_category");

UPDATE "report_statistics"
SET "rule_category" = CASE
  WHEN "violation_type" = 'RESTRICTED_AREA' THEN 'ZONE'
  WHEN "violation_type" IN ('NO_HELMET', 'NO_VEST', 'NO_GLOVES', 'NO_GOGGLES', 'NO_BOOTS', 'NO_HARNESS', 'MULTI_VIOLATION') THEN 'PPE'
  ELSE 'PPE'
END
WHERE "rule_category" IS NULL;
