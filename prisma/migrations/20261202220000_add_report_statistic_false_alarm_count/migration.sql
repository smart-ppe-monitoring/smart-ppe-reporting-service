-- RPT-P1-01: Add explicit false_alarm_count column to report_statistics for accurate camera false-alarm tracking
ALTER TABLE "report_statistics"
ADD COLUMN IF NOT EXISTS "false_alarm_count" INTEGER NOT NULL DEFAULT 0;
