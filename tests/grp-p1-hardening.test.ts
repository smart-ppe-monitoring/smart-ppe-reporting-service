import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import reportingApp from "../src/reporting.app";
import { authMiddleware } from "../src/middlewares/auth.middleware";
import { createRequireGatewayOrigin } from "../src/middlewares/request-id.middleware";
import { defaultJwksResolver } from "../src/common/helpers/jwks.helper";
import { isUuid } from "../src/common/helpers/uuid.helper";
import { envConfig, envSchema } from "../src/config/env.config";
import { jwtConfig } from "../src/config/jwt.config";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { JWT_PURPOSE } from "../src/common/constants/jwt.constant";
import { PERMISSIONS } from "../src/common/constants/permission.constant";
import { NOTIFICATION_CHANNEL } from "../src/common/constants/notification.constant";
import { DEFAULT_SAFETY_CONFIG } from "../src/common/constants/site.constant";

describe("GRP-P1-01..04: Reporting hardening regression suite", () => {
  it("GRP-P1-01: authMiddleware resolves JWKS kid, rejects missing purpose and mustChangePassword, and isUuid enforces RFC 9562 format", async () => {
    assert.equal(isUuid("01950000-0000-7000-8000-000000000501"), true);
    assert.equal(isUuid("user-123"), false);
    assert.equal(isUuid("not-a-uuid"), false);

    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const jwk = crypto.createPublicKey(publicKey).export({ format: "jwk" }) as any;
    jwk.kid = "reporting-rotated-kid-1";
    jwk.use = "sig";
    jwk.alg = "RS256";

    const origFetch = globalThis.fetch;
    const origPub = jwtConfig.publicKey;
    const origJwks = (jwtConfig as any).authJwksUrl;

    try {
      defaultJwksResolver.clearCache();
      (jwtConfig as any).publicKey = "";
      (jwtConfig as any).authJwksUrl = "http://identity.local/.well-known/jwks.json";
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ keys: [jwk] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as any;

      const userId = "01950000-0000-7000-8000-000000000501";
      const validToken = jwt.sign(
        {
          id: userId,
          email: "rep@example.com",
          role: "USER",
          purpose: JWT_PURPOSE.ACCESS,
          permissions: [],
        },
        privateKey,
        { algorithm: "RS256", keyid: "reporting-rotated-kid-1", expiresIn: "5m" },
      );
      const req: any = { headers: { authorization: `Bearer ${validToken}` }, cookies: {} };
      let err: any;
      await authMiddleware(req, {} as any, (e?: any) => {
        err = e;
      });
      assert.equal(err, undefined);
      assert.equal(req.user?.id, userId);

      const missingPurposeToken = jwt.sign(
        { id: userId, role: "USER" },
        privateKey,
        { algorithm: "RS256", keyid: "reporting-rotated-kid-1", expiresIn: "5m" },
      );
      const req2: any = {
        headers: { authorization: `Bearer ${missingPurposeToken}` },
        cookies: {},
      };
      let err2: any;
      await authMiddleware(req2, {} as any, (e?: any) => {
        err2 = e;
      });
      assert.ok(err2);
      assert.equal(err2.statusCode, 401);

      const pwdToken = jwt.sign(
        {
          id: userId,
          role: "USER",
          purpose: JWT_PURPOSE.ACCESS,
          mustChangePassword: true,
        },
        privateKey,
        { algorithm: "RS256", keyid: "reporting-rotated-kid-1", expiresIn: "5m" },
      );
      const req3: any = {
        headers: { authorization: `Bearer ${pwdToken}` },
        cookies: {},
      };
      let err3: any;
      await authMiddleware(req3, {} as any, (e?: any) => {
        err3 = e;
      });
      assert.ok(err3);
      assert.equal(err3.statusCode, 403);
      assert.equal(err3.code, ERROR_CODE.FORBIDDEN);
    } finally {
      globalThis.fetch = origFetch;
      (jwtConfig as any).publicKey = origPub;
      (jwtConfig as any).authJwksUrl = origJwks;
      defaultJwksResolver.clearCache();
    }
  });

  it("GRP-P1-02: real maintenanceGuard runs post-auth (401 unauth, 503 USER, bypasses ADMIN)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const origPub = jwtConfig.publicKey;
    const origSecret = envConfig.gateway.internalSecret;
    const origMaint = process.env.MAINTENANCE_MODE;
    const server = reportingApp.listen(0);
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      (jwtConfig as any).publicKey = publicKey;
      (envConfig.gateway as any).internalSecret = "";
      process.env.MAINTENANCE_MODE = "true";

      const unauth = await fetch(`${baseUrl}/api/v1/reports/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauth.status, 401);

      const userToken = jwt.sign(
        {
          id: "01950000-0000-7000-8000-000000000502",
          role: "USER",
          purpose: JWT_PURPOSE.ACCESS,
          permissions: [PERMISSIONS.PPE_REPORTING_EXPORT],
        },
        privateKey,
        { algorithm: "RS256", expiresIn: "5m" },
      );
      const userRes = await fetch(`${baseUrl}/api/v1/reports/generate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${userToken}`,
        },
        body: "{}",
      });
      assert.equal(userRes.status, 503);

      const adminToken = jwt.sign(
        {
          id: "01950000-0000-7000-8000-000000000503",
          role: "ADMIN",
          purpose: JWT_PURPOSE.ACCESS,
          permissions: [PERMISSIONS.PPE_REPORTING_EXPORT],
        },
        privateKey,
        { algorithm: "RS256", expiresIn: "5m" },
      );
      const adminRes = await fetch(`${baseUrl}/api/v1/reports/generate`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${adminToken}`,
        },
        body: "{}",
      });
      assert.ok([400, 422].includes(adminRes.status));
    } finally {
      process.env.MAINTENANCE_MODE = origMaint;
      (jwtConfig as any).publicKey = origPub;
      (envConfig.gateway as any).internalSecret = origSecret;
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    }
  });

  it("GRP-P1-03 & GRP-P1-04: fail-closed GATEWAY_INTERNAL_SECRET in prod and synced constants", () => {
    const missing = envSchema.safeParse({
      NODE_ENV: "production",
      REPORTING_DATABASE_URL: "postgresql://u:p@ppe-postgres:5432/ppe_reporting_db",
      CORS_ALLOWED_ORIGINS: "https://fe-ppe.vercel.app",
      AUTH_JWKS_URL: "http://identity-service:9999/.well-known/jwks.json",
    });
    assert.equal(missing.success, false);

    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      let err: any;
      createRequireGatewayOrigin("")(
        { path: "/api/v1/reports", headers: {} } as any,
        {} as any,
        (e?: any) => {
          err = e;
        },
      );
      assert.ok(err);
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, ERROR_CODE.GATEWAY_REQUIRED);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }

    assert.equal(NOTIFICATION_CHANNEL.ZALO_BOT, "ZALO_BOT");
    assert.equal(DEFAULT_SAFETY_CONFIG.CONFIRMATION_DURATION, 2);
    assert.equal(DEFAULT_SAFETY_CONFIG.VEST_CONFIRMATION_DURATION, 4);
  });
});
