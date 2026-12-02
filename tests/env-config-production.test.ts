import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { envConfig, envSchema } from "../src/config/env.config";

describe("GRP-P0-01: Reporting production env validation", () => {
  it("validates satellite production env without Identity/OAuth/Encryption secrets", () => {
    const parsed = envSchema.safeParse({
      NODE_ENV: "production",
      REPORTING_DATABASE_URL:
        "postgresql://ppe_reporting_user:pass@ppe-postgres:5432/ppe_reporting_db",
      CORS_ALLOWED_ORIGINS: "https://fe-ppe.vercel.app",
      AUTH_JWKS_URL: "http://identity-service:9999/.well-known/jwks.json",
      GATEWAY_INTERNAL_SECRET: "g".repeat(32),
    });

    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.REDIS_PORT, 6379);
    }
  });

  it("populates envConfig.database.url from REPORTING_DATABASE_URL", () => {
    assert.ok(
      typeof envConfig.database.url === "string" &&
        envConfig.database.url.length > 0,
    );
  });
});
