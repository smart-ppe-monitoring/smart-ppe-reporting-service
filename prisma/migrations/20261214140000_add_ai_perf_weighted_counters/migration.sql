-- AlterTable
ALTER TABLE "ai_performance_statistics"
ADD COLUMN "p95_sample_frames" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN "e2e_alert_count" INTEGER NOT NULL DEFAULT 0;

-- Backfill weighted counters for existing rows that already carry p95/e2e metrics
UPDATE "ai_performance_statistics"
SET
  "p95_sample_frames" = CASE
    WHEN "p95_latency_ms" IS NOT NULL THEN GREATEST("total_frames", 1)
    ELSE 0
  END,
  "e2e_alert_count" = CASE
    WHEN "e2e_alert_latency_ms" IS NOT NULL THEN 1
    ELSE 0
  END
WHERE "p95_latency_ms" IS NOT NULL OR "e2e_alert_latency_ms" IS NOT NULL;

-- AlterTable
ALTER TABLE "ai_model_versions"
ALTER COLUMN "status" SET DEFAULT 'DEVELOPMENT';
