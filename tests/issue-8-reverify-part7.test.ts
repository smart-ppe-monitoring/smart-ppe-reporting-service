import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import reportingApp from "../src/reporting.app";
import { reportingPrisma } from "../src/database/reporting.client";
import { envConfig } from "../src/config/env.config";
import { GATEWAY_HEADERS } from "../src/common/constants/gateway.constant";
import { EVENT_NAMES } from "../src/common/constants/event.constant";
import { ROLES } from "../src/common/constants/role.constant";
import { VIOLATION_TYPE } from "../src/common/constants/incident.constant";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { ReportingController } from "../src/modules/reporting/reporting.controller";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";

describe("Issue #8: Re-verify Part 7 (Lifecycle Event Accuracy, Report Tenancy Fail-Closed, KPI Camera M2M & Safe Download Headers)", () => {
  const siteA = "01950000-0000-7000-8000-000000000501";
  const siteB = "01950000-0000-7000-8000-000000000502";
  const camA = "01950000-0000-7000-8000-000000000601";
  const authorId = "01950000-0000-7000-8000-000000000701";

  after(async () => {
    await reportingPrisma.$disconnect().catch(() => {});
  });

  describe("Item 1: handleIncidentLifecycleEvent prevents resolvedCount double-count & missing dimension fabrication", () => {
    it("increments resolvedCount once for CONFIRMED->RESOLVED, ignores RESOLVED->CLOSED and DISMISSED->CLOSED, and counts direct CONFIRMED->CLOSED", async () => {
      const upsertCalls: any[] = [];
      const mockRepo: any = {
        upsertReportStatistic: async (data: any) => {
          upsertCalls.push(data);
          return data;
        },
      };
      const service = new ReportingService(mockRepo);

      const basePayload = {
        siteId: siteA,
        cameraId: camA,
        violationType: VIOLATION_TYPE.NO_HELMET,
        severity: "HIGH",
        detectedAt: "2026-12-01T08:00:00.000Z",
      };

      // 1. CONFIRMED -> RESOLVED (+1 resolved, -1 confirmed)
      const r1: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
      });
      assert.equal(r1?.ingested, true);
      assert.equal(upsertCalls.length, 1);
      assert.equal(upsertCalls[0].resolvedCount, 1);
      assert.equal(upsertCalls[0].confirmedCount, -1);
      assert.equal(upsertCalls[0].falseAlarmCount, 0);

      // 2. RESOLVED -> CLOSED (must NOT double-count resolvedCount)
      const r2: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          oldStatus: "RESOLVED",
          newStatus: "CLOSED",
        },
      });
      assert.equal(r2?.ingested, false);
      assert.equal(upsertCalls.length, 1);

      // 3. PENDING_REVIEW -> DISMISSED (+1 falseAlarmCount), then DISMISSED -> CLOSED (0 resolvedCount)
      const r3: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          oldStatus: "PENDING_REVIEW",
          newStatus: "DISMISSED",
        },
      });
      assert.equal(r3?.ingested, true);
      assert.equal(upsertCalls.length, 2);
      assert.equal(upsertCalls[1].falseAlarmCount, 1);
      assert.equal(upsertCalls[1].resolvedCount, 0);

      const r4: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          previousStatus: "DISMISSED",
          newStatus: "CLOSED",
        },
      });
      assert.equal(r4?.ingested, false);
      assert.equal(upsertCalls.length, 2);

      // 4. Direct CONFIRMED -> CLOSED (+1 resolvedCount)
      const r5: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          previousStatus: "CONFIRMED",
          newStatus: "CLOSED",
        },
      });
      assert.equal(r5?.ingested, true);
      assert.equal(upsertCalls.length, 3);
      assert.equal(upsertCalls[2].resolvedCount, 1);

      // 5. CLOSED without previousStatus/oldStatus must NOT blind-increment
      const r6: any = await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.status_changed",
        payload: {
          ...basePayload,
          newStatus: "CLOSED",
        },
      });
      assert.equal(r6?.ingested, false);
      assert.equal(upsertCalls.length, 3);
    });

    it("rejects events missing dimensions (violationType, severity, cameraId, detectedAt/statDate) without fabricating defaults, and preserves detectedAt Vietnam date over resolvedAt", async () => {
      const upsertCalls: any[] = [];
      const mockRepo: any = {
        upsertReportStatistic: async (data: any) => {
          upsertCalls.push(data);
          return data;
        },
      };
      const service = new ReportingService(mockRepo);

      const incompletePayloads = [
        // Missing violationType
        {
          siteId: siteA,
          cameraId: camA,
          severity: "HIGH",
          detectedAt: "2026-12-01T08:00:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
        // Missing severity
        {
          siteId: siteA,
          cameraId: camA,
          violationType: VIOLATION_TYPE.NO_VEST,
          detectedAt: "2026-12-01T08:00:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
        // Missing cameraId (undefined)
        {
          siteId: siteA,
          violationType: VIOLATION_TYPE.NO_VEST,
          severity: "HIGH",
          detectedAt: "2026-12-01T08:00:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
        // Missing detectedAt/statDate even though resolvedAt is present
        {
          siteId: siteA,
          cameraId: camA,
          violationType: VIOLATION_TYPE.NO_VEST,
          severity: "HIGH",
          resolvedAt: "2026-12-03T10:00:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
      ];

      for (const payload of incompletePayloads) {
        const res: any = await service.handleIncidentLifecycleEvent({
          eventType: EVENT_NAMES.PPE_INCIDENT_RESOLVED,
          payload,
        });
        assert.equal(res?.ingested, false);
        assert.equal(res?.reason, "MISSING_DIMENSIONS");
      }
      assert.equal(upsertCalls.length, 0);

      // Explicit cameraId: null (site-level) WITH valid dimensions & detectedAt != resolvedAt -> uses detectedAt
      const validNullCameraRes: any = await service.handleIncidentLifecycleEvent({
        eventType: EVENT_NAMES.PPE_INCIDENT_RESOLVED,
        payload: {
          siteId: siteA,
          cameraId: null,
          violationType: VIOLATION_TYPE.NO_VEST,
          severity: "HIGH",
          detectedAt: "2026-12-01T08:00:00.000Z",
          resolvedAt: "2026-12-03T10:00:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
      });
      assert.equal(validNullCameraRes?.ingested, true);
      assert.equal(upsertCalls.length, 1);
      assert.equal(upsertCalls[0].cameraId, null);
      assert.equal(
        upsertCalls[0].statDate.toISOString().slice(0, 10),
        "2026-12-01",
      );
    });

    it("POST /api/v1/statistics/internal/ingest-event returns 202 with data.ingested=false when dimensions are missing", async () => {
      const origInternalToken = envConfig.internalService.token;
      const origGatewaySecret = envConfig.gateway.internalSecret;
      const server = reportingApp.listen(0);
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

      try {
        (envConfig.internalService as any).token = "reporting_m2m_test_token_32chars!";
        (envConfig.gateway as any).internalSecret = "";

        const res = await fetch(
          `${baseUrl}/api/v1/statistics/internal/ingest-event`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]:
                "reporting_m2m_test_token_32chars!",
            },
            body: JSON.stringify({
              eventType: "ppe.incident.status_changed",
              payload: {
                siteId: siteA,
                oldStatus: "RESOLVED",
                newStatus: "CLOSED",
              },
            }),
          },
        );
        assert.equal(res.status, 202);
        const body = (await res.json()) as any;
        assert.equal(body.success, true);
        assert.equal(body.data?.ingested, false);
      } finally {
        (envConfig.internalService as any).token = origInternalToken;
        (envConfig.gateway as any).internalSecret = origGatewaySecret;
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("Item 2: assertCanAccessReportGeneration fail-closed when non-ADMIN siteIds are empty/revoked", () => {
    const sampleReport = {
      id: "01950000-0000-7000-8000-000000000801",
      templateId: "01950000-0000-7000-8000-000000000802",
      siteId: siteA,
      reportType: "DAILY",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-01",
      generatedBy: authorId,
      status: "COMPLETED",
      fileName: "daily.csv",
      generatedAt: "2026-12-01T10:00:00.000Z",
      createdAt: "2026-12-01T10:00:00.000Z",
      template: { code: "DAILY", name: "Daily", fileType: "CSV" },
    };

    const mockRepo: any = {
      findReportGenerationById: async (id: string) =>
        id === sampleReport.id ? sampleReport : null,
      getAggregatedReportData: async () => ({
        reportId: sampleReport.id,
        reportType: "DAILY",
        siteId: siteA,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-01",
        generatedBy: authorId,
        generatedAt: sampleReport.generatedAt,
        summary: {
          totalIncidents: 0,
          openIncidents: 0,
          resolvedIncidents: 0,
          trueViolations: 0,
          falseAlarms: 0,
          falseAlarmRate: 0,
          complianceRate: 100,
          meanTimeToResolveHours: 0,
          severityBreakdown: {
            CRITICAL: { count: 0, resolved: 0, targetSlaMinutes: 15, actualMttrMinutes: 0 },
            HIGH: { count: 0, resolved: 0, targetSlaMinutes: 30, actualMttrMinutes: 0 },
            MEDIUM: { count: 0, resolved: 0, targetSlaMinutes: 60, actualMttrMinutes: 0 },
            LOW: { count: 0, resolved: 0, targetSlaMinutes: 120, actualMttrMinutes: 0 },
          },
        },
        violationsBreakdown: [],
        cameraRankings: [],
        trends: [],
      }),
    };

    it("rejects non-ADMIN with empty/undefined siteIds with 403 FORBIDDEN on both download and content even if generatedBy === userId", async () => {
      const service = new ReportingService(mockRepo);

      for (const role of [ROLES.SAFETY_MANAGER, ROLES.SAFETY_OFFICER, ROLES.USER]) {
        for (const siteScope of [[] as string[], undefined]) {
          await assert.rejects(
            () =>
              service.getReportGenerationDownload(
                sampleReport.id,
                authorId,
                role,
                siteScope,
              ),
            (err: any) =>
              err instanceof AppError &&
              err.statusCode === 403 &&
              err.code === ERROR_CODE.FORBIDDEN,
          );

          await assert.rejects(
            () =>
              service.getReportGenerationContent(
                sampleReport.id,
                authorId,
                role,
                undefined,
                siteScope,
              ),
            (err: any) =>
              err instanceof AppError &&
              err.statusCode === 403 &&
              err.code === ERROR_CODE.FORBIDDEN,
          );
        }
      }

      // ADMIN with empty siteIds remains allowed
      const adminDownload = await service.getReportGenerationDownload(
        sampleReport.id,
        "other-admin",
        ROLES.ADMIN,
        [],
      );
      assert.equal(adminDownload.report.id, sampleReport.id);

      // Non-ADMIN assigned to [siteA] remains allowed
      const assignedContent = await service.getReportGenerationContent(
        sampleReport.id,
        "other-viewer",
        ROLES.SAFETY_OFFICER,
        undefined,
        [siteA],
      );
      assert.equal(assignedContent.contentType, "text/csv");
    });
  });

  describe("Item 3: getDashboardKpi calls M2M /internal/status-counts once across sites & preserves total", () => {
    it("batches multi-site status-counts via GET /api/v1/cameras/internal/status-counts without user Authorization and preserves non-online/offline total", async () => {
      const origCameraUrl = envConfig.camera.serviceUrl;
      const origInternalToken = envConfig.internalService.token;
      const origGatewaySecret = envConfig.gateway.internalSecret;

      const recordedRequests: Array<{
        url: string;
        internalToken?: string;
        authorization?: string;
      }> = [];

      const mockCameraServer = http.createServer((req, res) => {
        recordedRequests.push({
          url: req.url || "",
          internalToken: req.headers[GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN] as
            | string
            | undefined,
          authorization: req.headers.authorization,
        });
        const parsed = new URL(req.url || "/", "http://127.0.0.1");
        if (parsed.pathname === "/api/v1/cameras/internal/status-counts") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              data: { total: 10, online: 6, offline: 2 },
            }),
          );
          return;
        }
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: false }));
      });

      await new Promise<void>((resolve) =>
        mockCameraServer.listen(0, "127.0.0.1", () => resolve()),
      );
      const port = (mockCameraServer.address() as AddressInfo).port;

      const mockRepo: any = {
        getIncidentSummary: async () => ({
          totalIncidents: 3,
          openIncidents: 1,
          resolvedIncidents: 2,
          trueViolations: 1,
          falseAlarms: 0,
          falseAlarmRate: 0,
          complianceRate: 66.67,
          meanTimeToResolveHours: 1,
        }),
        findActiveModelDetails: async () => ({
          name: "YOLO11m-PPE",
          version: "1.0.0",
          latencyMs: 18,
          fps: 28,
        }),
      };

      try {
        (envConfig.camera as any).serviceUrl = `http://127.0.0.1:${port}`;
        (envConfig.internalService as any).token = "m2m-kpi-secret-32-characters-long!";
        (envConfig.gateway as any).internalSecret = "";

        const service = new ReportingService(mockRepo);
        const kpi = await service.getDashboardKpi(
          {},
          { role: ROLES.SAFETY_MANAGER, siteIds: [siteA, siteB] },
          { authHeader: "Bearer user-without-camera-read" },
        );

        assert.equal(recordedRequests.length, 1);
        const capturedUrl = new URL(recordedRequests[0].url, "http://127.0.0.1");
        assert.equal(
          capturedUrl.pathname,
          "/api/v1/cameras/internal/status-counts",
        );
        assert.equal(
          capturedUrl.searchParams.get("siteIds"),
          `${siteA},${siteB}`,
        );
        assert.equal(
          recordedRequests[0].internalToken,
          "m2m-kpi-secret-32-characters-long!",
        );
        assert.equal(recordedRequests[0].authorization, undefined);
        assert.deepEqual(kpi.cameraStatus, {
          total: 10,
          online: 6,
          offline: 2,
        });
      } finally {
        (envConfig.camera as any).serviceUrl = origCameraUrl;
        (envConfig.internalService as any).token = origInternalToken;
        (envConfig.gateway as any).internalSecret = origGatewaySecret;
        await new Promise<void>((resolve) =>
          mockCameraServer.close(() => resolve()),
        );
      }
    });

    it("falls back to public /api/v1/cameras/status-counts on 404 and sums acc.total += cur.total", async () => {
      const origCameraUrl = envConfig.camera.serviceUrl;
      const origInternalToken = envConfig.internalService.token;
      const origGatewaySecret = envConfig.gateway.internalSecret;

      const mockCameraServer = http.createServer((req, res) => {
        const parsed = new URL(req.url || "/", "http://127.0.0.1");
        if (parsed.pathname === "/api/v1/cameras/internal/status-counts") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ success: false }));
          return;
        }
        if (parsed.pathname === "/api/v1/cameras/status-counts") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              data: { total: 5, online: 3, offline: 1 },
            }),
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve) =>
        mockCameraServer.listen(0, "127.0.0.1", () => resolve()),
      );
      const port = (mockCameraServer.address() as AddressInfo).port;

      const mockRepo: any = {
        getIncidentSummary: async () => ({
          totalIncidents: 0,
          openIncidents: 0,
          resolvedIncidents: 0,
          trueViolations: 0,
          falseAlarms: 0,
          falseAlarmRate: 0,
          complianceRate: 100,
          meanTimeToResolveHours: 0,
        }),
        findActiveModelDetails: async () => ({
          name: "YOLO11m-PPE",
          version: "1.0.0",
          latencyMs: 18,
          fps: 28,
        }),
      };

      try {
        (envConfig.camera as any).serviceUrl = `http://127.0.0.1:${port}`;
        (envConfig.internalService as any).token = "m2m-kpi-secret-32-characters-long!";
        (envConfig.gateway as any).internalSecret = "";

        const service = new ReportingService(mockRepo);
        const kpi = await service.getDashboardKpi(
          {},
          { role: ROLES.SAFETY_MANAGER, siteIds: [siteA, siteB] },
          { authHeader: "Bearer user-with-camera-read" },
        );

        assert.deepEqual(kpi.cameraStatus, {
          total: 10,
          online: 6,
          offline: 2,
        });
      } finally {
        (envConfig.camera as any).serviceUrl = origCameraUrl;
        (envConfig.internalService as any).token = origInternalToken;
        (envConfig.gateway as any).internalSecret = origGatewaySecret;
        await new Promise<void>((resolve) =>
          mockCameraServer.close(() => resolve()),
        );
      }
    });
  });

  describe("Item 4: Sanitize Content-Disposition filename and set X-Content-Type-Options: nosniff", () => {
    it("strips quotes, CR/LF, and path separators from Content-Disposition and adds X-Content-Type-Options: nosniff", async () => {
      const fakeService = {
        getReportGenerationContent: async () => ({
          content: Buffer.from("a,b\n1,2"),
          contentType: "text/csv",
          fileName: 'bad"\r\nX-Injected: 1/..\\report.csv',
        }),
      } as unknown as ReportingService;

      const controller = new ReportingController(fakeService);
      const headers: Record<string, string> = {};
      const req: any = {
        params: { id: "01950000-0000-7000-8000-000000000901" },
        headers: {},
        cookies: {},
        query: {},
        user: { id: authorId, role: ROLES.ADMIN },
      };
      const res: any = {
        setHeader(key: string, val: string) {
          headers[key] = val;
        },
        status() {
          return {
            send: () => {},
          };
        },
      };

      await controller.getReportGenerationContent(req, res, (err) => {
        if (err) throw err;
      });

      assert.equal(headers["X-Content-Type-Options"], "nosniff");
      assert.equal(
        headers["Content-Disposition"],
        'attachment; filename="bad_X-Injected: 1_.._report.csv"',
      );
    });
  });
});
