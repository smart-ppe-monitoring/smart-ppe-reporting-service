-- Mục 5: Immutable report snapshots, nullable site_id for Admin all-sites reports, query indexes, and ReportStatistic NULLS NOT DISTINCT uniqueness

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE OR REPLACE FUNCTION uuid_generate_v7()
RETURNS uuid
AS $$
DECLARE
  unix_ts_ms bytea;
  uuid_bytes bytea;
BEGIN
  unix_ts_ms = substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3);
  uuid_bytes = unix_ts_ms ||
               substring(gen_random_bytes(10) FROM 1 FOR 2) ||
               gen_random_bytes(8);
  uuid_bytes = set_byte(uuid_bytes, 6, (b'0111' || get_byte(uuid_bytes, 6)::bit(4))::bit(8)::int);
  uuid_bytes = set_byte(uuid_bytes, 8, (b'10' || get_byte(uuid_bytes, 8)::bit(6))::bit(8)::int);
  RETURN encode(uuid_bytes, 'hex')::uuid;
END
$$
LANGUAGE plpgsql
VOLATILE;

ALTER TABLE "report_generations" ALTER COLUMN "site_id" DROP NOT NULL;
ALTER TABLE "report_generations" ADD COLUMN IF NOT EXISTS "snapshot_data" JSONB;

CREATE INDEX IF NOT EXISTS "report_generations_report_type_generated_at_idx" ON "report_generations"("report_type", "generated_at");
CREATE INDEX IF NOT EXISTS "report_generations_status_generated_at_idx" ON "report_generations"("status", "generated_at");
CREATE INDEX IF NOT EXISTS "report_generations_template_id_idx" ON "report_generations"("template_id");

CREATE UNIQUE INDEX IF NOT EXISTS "report_statistics_unique_dims_idx"
  ON "report_statistics"("site_id", "camera_id", "violation_type", "severity", "stat_date") NULLS NOT DISTINCT;

