import { describe, it } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";
import { ExcelReportEngine } from "../src/modules/reporting/engines/excel.engine";
import { PdfReportEngine } from "../src/modules/reporting/engines/pdf.engine";
import { reportRouter } from "../src/modules/reporting/reporting.route";
import {
  generateReportSchema,
  hourlyRiskFilterSchema,
  updateReportTemplateSchema,
} from "../src/modules/reporting/reporting.validation";
import { authMiddleware } from "../src/middlewares/auth.middleware";
import { jwtConfig } from "../src/config/jwt.config";
import { defaultJwksResolver } from "../src/common/helpers/jwks.helper";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { ROLES } from "../src/common/constants/role.constant";
import { PERMISSIONS } from "../src/common/constants/permission.constant";
import {
  REPORT_TEMPLATE_CODE,
  REPORT_TEMPLATE_STATUS,
  REPORT_TYPE,
} from "../src/common/constants/reporting.constant";

describe("Mục 5 Remediation: Reporting RBAC, Snapshots, Formula Injection, Fail-Closed Rollup & Aggregations", () => {
  const siteA = "01950000-0000-7000-8000-000000000101";
  const camA1 = "01950000-0000-7000-8000-000000000201";
  const tmplId = "01950000-0000-7000-8000-000000000301";
  const reportId = "01950000-0000-7000-8000-000000000401";

  it("enforces ADMIN role on POST/PATCH/DELETE /reports/templates while allowing MANAGER on GET", () => {
    const runStack = (method: "post" | "patch" | "delete", path: string, req: any) => {
      const layer = (reportRouter.stack || []).find(
        (l: any) => l.route?.path === path && l.route?.methods?.[method],
      );
      assert.ok(layer, `${method.toUpperCase()} ${path} must exist`);
      const handles = layer.route.stack.map((s: any) => s.handle);
      let errOut: any = null;
      for (const h of handles.slice(0, 2)) {
        h(req, {} as any, (err?: any) => {
          if (err && !errOut) errOut = err;
        });
        if (errOut) break;
      }
      return errOut;
    };

    const managerReq = {
      user: {
        id: "01950000-0000-7000-8000-000000000010",
        role: ROLES.SAFETY_MANAGER,
        permissions: [PERMISSIONS.PPE_REPORTING_READ, PERMISSIONS.PPE_REPORTING_EXPORT],
        siteIds: [siteA],
      },
    };
    const adminReq = {
      user: {
        id: "01950000-0000-7000-8000-000000000011",
        role: ROLES.ADMIN,
        permissions: Object.values(PERMISSIONS),
      },
    };

    for (const [m, p] of [
      ["post", "/templates"],
      ["patch", "/templates/:id"],
      ["delete", "/templates/:id"],
    ] as const) {
      const mErr = runStack(m, p, managerReq);
      assert.ok(mErr instanceof AppError && mErr.statusCode === 403, `MANAGER blocked on ${m} ${p}`);
      const aErr = runStack(m, p, adminReq);
      assert.equal(aErr, null, `ADMIN allowed on ${m} ${p}`);
    }
  });

  it("blocks deleting default system report templates and supports PATCH updateReportTemplate", async () => {
    let updatedPayload: any = null;
    const mockRepo: any = {
      findReportTemplateById: async (id: string) => ({
        id,
        code: REPORT_TEMPLATE_CODE.PPE_DAILY_SHIFT,
        name: "Báo cáo Ca Làm Việc Hàng Ngày",
        fileType: "PDF",
        version: "1.0.0",
        status: REPORT_TEMPLATE_STATUS.ACTIVE,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      deleteReportTemplate: async () => assert.fail("Must not delete system default template"),
      updateReportTemplate: async (id: string, dto: any) => {
        updatedPayload = { id, dto };
        return {
          id,
          code: REPORT_TEMPLATE_CODE.PPE_DAILY_SHIFT,
          name: dto.name || "Báo cáo Ca Làm Việc Hàng Ngày",
          fileType: "PDF",
          version: "1.0.0",
          status: dto.status || REPORT_TEMPLATE_STATUS.INACTIVE,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      },
    };

    const service = new ReportingService(mockRepo);
    await assert.rejects(
      () => service.deleteReportTemplate(tmplId, { actorId: "admin-1" }),
      (err: any) => err instanceof AppError && err.statusCode === 400,
    );

    const updated = await service.updateReportTemplate(
      tmplId,
      { status: REPORT_TEMPLATE_STATUS.INACTIVE },
      { actorId: "admin-1" },
    );
    assert.equal(updated.status, REPORT_TEMPLATE_STATUS.INACTIVE);
    assert.deepEqual(updatedPayload.dto, { status: "INACTIVE" });

    assert.equal(updateReportTemplateSchema.safeParse({}).success, false);
    assert.equal(updateReportTemplateSchema.safeParse({ status: "INACTIVE" }).success, true);
  });

  it("captures immutable snapshot on generateReport, allows ADMIN null siteId, and fails closed on missing upstream data", async () => {
    let persistedSnapshot: any = null;
    const sampleSnapshot = {
      reportId,
      reportType: REPORT_TYPE.DAILY,
      templateCode: "PPE_DAILY_SHIFT",
      templateName: "Daily PPE Report",
      siteId: null,
      siteName: "Tất cả công trường",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-01",
      generatedBy: "admin-1",
      generatedAt: "2026-12-01T10:00:00.000Z",
      summary: {
        totalIncidents: 4,
        openIncidents: 1,
        resolvedIncidents: 2,
        trueViolations: 3,
        falseAlarms: 0,
        falseAlarmRate: 0,
        complianceRate: 25,
        meanTimeToResolveHours: 0.5,
        severityBreakdown: {
          CRITICAL: { count: 1, resolved: 1, targetSlaMinutes: 15, actualMttrMinutes: 10 },
          HIGH: { count: 3, resolved: 1, targetSlaMinutes: 30, actualMttrMinutes: 40 },
          MEDIUM: { count: 0, resolved: 0, targetSlaMinutes: 60, actualMttrMinutes: 0 },
          LOW: { count: 0, resolved: 0, targetSlaMinutes: 120, actualMttrMinutes: 0 },
        },
      },
      violationsBreakdown: [],
      cameraRankings: [],
      zoneRankings: [],
      trends: [],
    };

    const mockRepo: any = {
      findReportTemplateById: async (id: string) => ({
        id,
        code: "PPE_DAILY_SHIFT",
        name: "Daily",
        fileType: "PDF",
        version: "1.0.0",
        status: REPORT_TEMPLATE_STATUS.ACTIVE,
      }),
      getAggregatedReportData: async () => ({ ...sampleSnapshot }),
      createReportGeneration: async (dto: any, actorId: string, _ft: string, snap: any) => {
        persistedSnapshot = snap;
        return {
          id: reportId,
          templateId: dto.templateId,
          siteId: dto.siteId ?? null,
          reportType: dto.reportType,
          periodStart: dto.periodStart,
          periodEnd: dto.periodEnd,
          generatedBy: actorId,
          status: "COMPLETED",
          fileName: "report_daily.pdf",
          hasSnapshot: Boolean(snap),
          generatedAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          template: { id: dto.templateId, code: "PPE_DAILY_SHIFT", name: "Daily", fileType: "PDF" },
        };
      },
      updateReportGenerationSnapshot: async (_id: string, snap: any) => {
        persistedSnapshot = snap;
      },
      findReportGenerationById: async () => ({
        id: reportId,
        templateId: tmplId,
        siteId: null,
        reportType: REPORT_TYPE.DAILY,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-01",
        generatedBy: "admin-1",
        status: "COMPLETED",
        fileName: "report_daily.pdf",
        generatedAt: "2026-12-01T10:00:00.000Z",
        createdAt: "2026-12-01T10:00:00.000Z",
        template: { code: "PPE_DAILY_SHIFT", name: "Daily", fileType: "PDF" },
      }),
      findReportGenerationSnapshotById: async () => persistedSnapshot,
    };

    const service = new ReportingService(mockRepo);

    // Non-admin blocked from null siteId
    await assert.rejects(
      () =>
        service.generateReport(
          {
            templateId: tmplId,
            siteId: null,
            reportType: REPORT_TYPE.DAILY,
            periodStart: "2026-12-01",
            periodEnd: "2026-12-01",
          },
          { actorRole: ROLES.SAFETY_MANAGER, actorSiteIds: [siteA] },
        ),
      (err: any) => err instanceof AppError && err.statusCode === 403,
    );

    const generated = await service.generateReport(
      {
        templateId: tmplId,
        siteId: null,
        reportType: REPORT_TYPE.DAILY,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-01",
      },
      { actorId: "admin-1", actorRole: ROLES.ADMIN },
    );
    assert.equal(generated.siteId, null);
    assert.equal(persistedSnapshot.reportId, reportId);

    // Non-admin blocked from reading all-sites report snapshot
    await assert.rejects(
      () => service.getReportGenerationSnapshot(reportId, "mgr-1", ROLES.SAFETY_MANAGER, undefined, [siteA]),
      (err: any) => err instanceof AppError && err.statusCode === 403,
    );

    // Legacy failure fail-closes with 502 instead of fake 100% compliance / 0 violations
    const failingRepo: any = {
      findReportGenerationById: async () => ({
        id: reportId,
        templateId: tmplId,
        siteId: siteA,
        reportType: REPORT_TYPE.DAILY,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-01",
        generatedBy: "admin-1",
        status: "COMPLETED",
        fileName: "report_daily.pdf",
        generatedAt: "2026-12-01T10:00:00.000Z",
        createdAt: "2026-12-01T10:00:00.000Z",
        template: { code: "PPE_DAILY_SHIFT", name: "Daily", fileType: "PDF" },
      }),
      findReportGenerationSnapshotById: async () => null,
      getAggregatedReportData: async () => {
        throw new Error("DB unreachable");
      },
    };
    const failingService = new ReportingService(failingRepo);
    await assert.rejects(
      () => failingService.getReportGenerationContent(reportId, "admin-1", ROLES.ADMIN),
      (err: any) => err instanceof AppError && err.statusCode === 502,
    );

    // Aggregate daily throws 502 when upstream analytics fails
    const failRollupService = new ReportingService({
      findIncidentStatistic: async () => null,
      fetchServerSideAnalyticsFromIncidentService: async () => null,
    } as any);
    await assert.rejects(
      () => failRollupService.aggregateDailyStats({ siteId: siteA, statDate: "2026-12-01" }, { actorRole: ROLES.ADMIN }),
      (err: any) => err instanceof AppError && err.statusCode === 502,
    );
  });

  it("sanitizes Excel formula injection (CWE-1236) and rejects invalid date combinations & expired JWKS storm", async () => {
    const injectedBuf = await ExcelReportEngine.generate({
      reportId,
      reportType: REPORT_TYPE.DAILY,
      templateCode: "=CMD|'/C calc'!A0",
      templateName: "+SUM(1+1)",
      siteId: null,
      siteName: "@HYPERLINK(\"http://evil\")",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-01",
      generatedBy: "-1+1",
      generatedAt: "2026-12-01T10:00:00.000Z",
      summary: {
        totalIncidents: 1,
        openIncidents: 0,
        resolvedIncidents: 1,
        trueViolations: 1,
        falseAlarms: 0,
        falseAlarmRate: 0,
        complianceRate: 0,
        meanTimeToResolveHours: 0.1,
        severityBreakdown: {
          CRITICAL: { count: 1, resolved: 1, targetSlaMinutes: 15, actualMttrMinutes: 6 },
          HIGH: { count: 0, resolved: 0, targetSlaMinutes: 30, actualMttrMinutes: 0 },
          MEDIUM: { count: 0, resolved: 0, targetSlaMinutes: 60, actualMttrMinutes: 0 },
          LOW: { count: 0, resolved: 0, targetSlaMinutes: 120, actualMttrMinutes: 0 },
        },
      },
      violationsBreakdown: [
        {
          violationType: "=NO_HELMET",
          count: 1,
          percentage: 100,
          severityBreakdown: { LOW: 0, NORMAL: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 1 },
        },
      ],
      cameraRankings: [],
      zoneRankings: [
        {
          zoneId: null,
          zoneName: "=ZoneX",
          siteId: siteA,
          cameraCount: 1,
          totalViolations: 1,
          confirmedCount: 0,
          falseAlarmCount: 0,
          resolvedCount: 1,
        },
      ],
      trends: [],
    });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(injectedBuf as any);
    const s1 = wb.getWorksheet("1. Tổng quan & KPI HSE")!;
    assert.equal(String(s1.getCell("A1").value).startsWith("'+SUM"), true);
    assert.equal(String(s1.getCell("B5").value).startsWith("'@HYPERLINK"), true);

    assert.equal(
      hourlyRiskFilterSchema.safeParse({ date: "2026-12-01", startDate: "2026-12-01" }).success,
      false,
    );
    assert.equal(
      generateReportSchema.safeParse({
        templateId: tmplId,
        siteId: null,
        reportType: REPORT_TYPE.DAILY,
        periodStart: "2026-12-01",
        periodEnd: "2026-12-01",
      }).success,
      true,
    );

    // Ensure TokenExpiredError does NOT trigger JWKS forceRefresh
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    const origKey = jwtConfig.publicKey;
    const origJwks = (jwtConfig as any).authJwksUrl;
    const origResolve = defaultJwksResolver.resolveKey;
    let resolveCalled = false;
    (jwtConfig as any).publicKey = publicKey;
    (jwtConfig as any).authJwksUrl = "http://identity-service:9999/.well-known/jwks.json";
    (defaultJwksResolver as any).resolveKey = async () => {
      resolveCalled = true;
      return publicKey;
    };

    try {
      const expiredToken = jwt.sign(
        { id: siteA, role: ROLES.ADMIN, purpose: "ACCESS" },
        privateKey,
        { algorithm: "RS256", keyid: "kid-1", expiresIn: -10 },
      );
      let caughtErr: any = null;
      await authMiddleware(
        { headers: { authorization: `Bearer ${expiredToken}` }, query: {}, cookies: {} } as any,
        {} as any,
        (err?: any) => {
          caughtErr = err;
        },
      );
      assert.ok(caughtErr && caughtErr.statusCode === 401);
      assert.equal(resolveCalled, false, "TokenExpiredError must NEVER trigger JWKS forceRefresh");
    } finally {
      (jwtConfig as any).publicKey = origKey;
      (jwtConfig as any).authJwksUrl = origJwks;
      (defaultJwksResolver as any).resolveKey = origResolve;
    }

    // PDF engine works cleanly even with empty/zone data and restricted local access policy
    const pdfBuf = await PdfReportEngine.generate({
      reportId,
      reportType: REPORT_TYPE.DAILY,
      siteId: null,
      siteName: "Tất cả công trường",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-01",
      generatedBy: "admin-1",
      generatedAt: "2026-12-01T10:00:00.000Z",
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
      zoneRankings: [
        {
          zoneId: null,
          zoneName: "Khu vực A",
          siteId: siteA,
          cameraCount: 2,
          totalViolations: 0,
          confirmedCount: 0,
          falseAlarmCount: 0,
          resolvedCount: 0,
        },
      ],
      trends: [],
    });
    assert.ok(pdfBuf.toString("utf-8").startsWith("%PDF-1.4"));
  });

  it("merges siteBreakdown, maps zoneBreakdown, computes historyCounts, and decrements confirmedCount on RESOLVED", async () => {
    const upsertCalls: any[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : input?.url;
      if (url.includes("/api/v1/cameras")) {
        return new Response(
          JSON.stringify({ data: [{ id: camA1, siteId: siteA, zoneId: "zone-1" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/zones")) {
        return new Response(
          JSON.stringify({ data: [{ id: "zone-1", name: "Khu Vực Cổng Chính" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as any;

    try {
      const mockRepo: any = {
        getIncidentSummary: async (f: any) => ({
          totalIncidents: f.siteId === siteA ? 5 : 0,
          openIncidents: 1,
          resolvedIncidents: 2,
          trueViolations: 3,
          falseAlarms: 1,
          falseAlarmRate: 25,
          complianceRate: 40,
          meanTimeToResolveHours: 0.4,
        }),
        getCameraRankings: async () => [
          {
            cameraId: camA1,
            totalViolations: 5,
            confirmedCount: 1,
            falseAlarmCount: 1,
            resolvedCount: 2,
          },
        ],
        findReportHistoryCounts: async () => ({
          total: 3,
          byType: { DAILY: 2, WEEKLY: 1, MONTHLY: 0, VIOLATION_SUMMARY: 0, AI_PERFORMANCE: 0 },
          byStatus: { COMPLETED: 3, PROCESSING: 0, PENDING: 0, FAILED: 0 },
        }),
        upsertReportStatistic: async (data: any) => {
          upsertCalls.push(data);
          return data;
        },
      };

      const service = new ReportingService(mockRepo);
      const user = { role: ROLES.SAFETY_MANAGER, siteIds: [siteA] };

      const siteBreakdown = await service.getSiteBreakdown({}, user);
      assert.equal(siteBreakdown.length, 1);
      assert.equal(siteBreakdown[0].siteId, siteA);
      assert.equal(siteBreakdown[0].summary.totalIncidents, 5);

      const zoneBreakdown = await service.getZoneBreakdown(
        {},
        user,
        { authHeader: "Bearer tok" },
      );
      assert.equal(zoneBreakdown.length, 1);
      assert.equal(zoneBreakdown[0].zoneName, "Khu Vực Cổng Chính");
      assert.equal(zoneBreakdown[0].totalViolations, 5);

      const counts = await service.getReportHistoryCounts({}, user);
      assert.equal(counts.total, 3);
      assert.equal(counts.byType.DAILY, 2);

      // Event dedup & CONFIRMED -> RESOLVED confirmedCount decrement
      await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.resolved",
        payload: {
          eventId: "evt-1",
          siteId: siteA,
          cameraId: camA1,
          violationType: "NO_HELMET",
          severity: "HIGH",
          detectedAt: "2026-12-01T18:30:00.000Z", // UTC+7 => 2026-12-02
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
      });
      await service.handleIncidentLifecycleEvent({
        eventType: "ppe.incident.resolved",
        payload: {
          eventId: "evt-1",
          siteId: siteA,
          cameraId: camA1,
          violationType: "NO_HELMET",
          severity: "HIGH",
          detectedAt: "2026-12-01T18:30:00.000Z",
          previousStatus: "CONFIRMED",
          newStatus: "RESOLVED",
        },
      });

      assert.equal(upsertCalls.length, 1);
      assert.equal(upsertCalls[0].confirmedCount, -1);
      assert.equal(upsertCalls[0].resolvedCount, 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
