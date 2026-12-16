import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import express from "express";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { EVENT_NAMES } from "../src/common/constants/event.constant";

describe("M10 Backbone Hardening - Reporting Service", () => {
  it("does not mark lifecycle eventId as duplicate when DB write throws before completion", async () => {
    let attempts = 0;
    const mockRepo: any = {
      upsertReportStatistic: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Transient DB error");
        }
        return {};
      },
    };
    const svc = new ReportingService(mockRepo);
    const evt = {
      eventType: EVENT_NAMES.PPE_INCIDENT_CREATED,
      payload: {
        eventId: "evt-m10-retry-1",
        siteId: "01950000-0000-7000-8000-000000000001",
        cameraId: "01950000-0000-7000-8000-000000000002",
        violationType: "NO_HELMET",
        severity: "HIGH",
        detectedAt: "2026-12-16T00:00:00.000Z",
      },
    };

    await assert.rejects(() => svc.handleIncidentLifecycleEvent(evt), /Transient DB error/);

    // Retry with same eventId must NOT be treated as DUPLICATE_EVENT
    const retryRes = await svc.handleIncidentLifecycleEvent(evt);
    assert.equal(retryRes.ingested, true);
    assert.equal(attempts, 2);

    // Next delivery after success MUST be deduplicated
    const dupRes = await svc.handleIncidentLifecycleEvent(evt);
    assert.equal(dupRes.ingested, false);
    assert.equal(dupRes.reason, "DUPLICATE_EVENT");
  });

  it("mounts internal M2M routers before requireGatewayOrigin and secures /internal routes", () => {
    const appSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/reporting.app.ts"),
      "utf8",
    );
    const routeSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/modules/reporting/reporting.route.ts"),
      "utf8",
    );
    const gatewayIdx = appSrc.indexOf("requireGatewayOrigin");
    const statInternalIdx = appSrc.indexOf("statisticInternalRouter");
    const aiInternalIdx = appSrc.indexOf("aiModelInternalRouter");
    assert.ok(gatewayIdx > 0 && statInternalIdx > 0 && statInternalIdx < gatewayIdx);
    assert.ok(aiInternalIdx > 0 && aiInternalIdx < gatewayIdx);
    assert.ok(appSrc.includes("internalRateLimitMiddleware"));
    assert.ok(routeSrc.includes("requireInternalServiceToken"));
  });

  it("uses 413 PAYLOAD_TOO_LARGE in error middleware and copies keys/assets in Dockerfile", () => {
    const errSrc = fs.readFileSync(
      path.resolve(__dirname, "../src/middlewares/error.middleware.ts"),
      "utf8",
    );
    const dockerSrc = fs.readFileSync(
      path.resolve(__dirname, "../Dockerfile"),
      "utf8",
    );
    assert.ok(errSrc.includes("res.headersSent"));
    assert.ok(errSrc.includes("413"));
    assert.ok(dockerSrc.includes("COPY --from=builder /app/keys ./keys"));
    assert.ok(dockerSrc.includes("COPY --from=builder /app/src/assets ./dist/assets"));
  });

  it("handles oversized JSON body cleanly via error middleware", async () => {
    const { errorMiddleware } = await import("../src/middlewares/error.middleware");
    const app = express();
    app.use(express.json({ limit: "1kb" }));
    app.post("/test", (_req, res) => res.json({ ok: true }));
    app.use(errorMiddleware);

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const addr = server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: "x".repeat(2048) }),
      });
      assert.equal(res.status, 413);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
