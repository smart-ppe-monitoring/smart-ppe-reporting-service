import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { uuidv7 } from "uuidv7";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";
import { reportingPrisma } from "../src/database/reporting.client";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { ROLES } from "../src/common/constants/role.constant";
import {
  REPORT_TEMPLATE_STATUS,
  REPORT_TYPE,
} from "../src/common/constants/reporting.constant";

describe("RPT-P1-01: Fail-Closed BOLA, AI Performance Site Scoping, Real Rollup & Server-Side Analytics", () => {
  const siteA = "01950000-0000-7000-8000-000000000501";
  const siteB = "01950000-0000-7000-8000-000000000502";
  const camA1 = "01950000-0000-7000-8000-000000000601";
  const camB1 = "01950000-0000-7000-8000-000000000602";

  it("fail-closes with 403 FORBIDDEN when non-Admin has empty siteIds across dashboard, history, aggregateDaily, generateReport, and aiPerformance", async () => {
    const mockRepo: any = {
      getIncidentSummary: async () => assert.fail("should not query repository"),
      findReportGenerations: async () => assert.fail("should not query history"),
      findIncidentStatistic: async () => assert.fail("should not query rollup"),
      findReportTemplateById: async () => assert.fail("should not query template"),
      getAiPerformanceStats: async () => assert.fail("should not query aiPerformance"),
    };
    const service = new ReportingService(mockRepo);
    const emptySiteUser = { role: ROLES.MANAGER, siteIds: [] as string[] };
    const siteAUser = { role: ROLES.MANAGER, siteIds: [siteA] };

    const assert403 = async (fn: () => Promise<unknown>, label: string) => {
      await assert.rejects(
        fn,
        (err: any) =>
          err instanceof AppError &&
          err.statusCode === 403 &&
          err.code === ERROR_CODE.FORBIDDEN,
        `Expected 403 FORBIDDEN for ${label}`,
      );
    };

    await assert403(() => service.getDashboardSummary({}, emptySiteUser), "getDashboardSummary empty siteIds");
    await assert403(() => service.getDashboardKpi({}, emptySiteUser), "getDashboardKpi empty siteIds");
    await assert403(() => service.getCameraRankings({}, emptySiteUser), "getCameraRankings empty siteIds");
    await assert403(() => service.listReportGenerations({}, emptySiteUser), "listReportGenerations empty siteIds");
    await assert403(
      () =>
        service.aggregateDailyStats(
          { siteId: siteA, statDate: "2026-12-01" },
          { actorRole: ROLES.MANAGER, actorSiteIds: [] },
        ),
      "aggregateDailyStats empty siteIds",
    );
    await assert403(
      () =>
        service.generateReport(
          {
            templateId: "01950000-0000-7000-8000-000000000701",
            siteId: siteB,
            reportType: REPORT_TYPE.DAILY,
            periodStart: "2026-12-01",
            periodEnd: "2026-12-01",
          },
          { actorRole: ROLES.MANAGER, actorSiteIds: siteAUser.siteIds },
        ),
      "generateReport foreign site",
    );
    await assert403(
      () => service.getAiPerformanceMetrics({}, emptySiteUser),
      "getAiPerformanceMetrics empty siteIds",
    );
  });

  it("getAiPerformanceMetrics scopes cameras to authorized site and blocks foreign cameraId", async () => {
    let queriedFilter: any = null;
    const mockRepo: any = {
      findCameraIdsBySiteId: async (sid: string) => (sid === siteA ? [camA1] : []),
      getAiPerformanceStats: async (filter: any) => {
        queriedFilter = filter;
        return [
          {
            id: "ai-stat-1",
            cameraId: camA1,
            modelVersionId: null,
            statDate: "2026-12-01",
            avgFps: 25,
            avgLatencyMs: 30,
            maxLatencyMs: 45,
            p95LatencyMs: 40,
            e2eAlertLatencyMs: 120,
            totalFrames: "1000",
          },
        ];
      },
    };
    const service = new ReportingService(mockRepo);
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ id: camA1 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as any;

    try {
      const siteAUser = { role: ROLES.MANAGER, siteIds: [siteA] };
      const stats = await service.getAiPerformanceMetrics({}, siteAUser);
      assert.equal(stats.length, 1);
      assert.deepEqual(queriedFilter.cameraIds, [camA1]);

      await assert.rejects(
        () => service.getAiPerformanceMetrics({ cameraId: camB1 }, siteAUser),
        (err: any) => err instanceof AppError && err.statusCode === 403 && err.code === ERROR_CODE.FORBIDDEN,
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("aggregateDailyStats persists real server-side analytics counts and falseAlarmCount into rollup tables", async () => {
    let savedIncidentStat: any = null;
    const savedReportStats: any[] = [];

    const mockRepo: any = {
      findIncidentStatistic: async () => null,
      fetchServerSideAnalyticsFromIncidentService: async () => ({
        totalIncidents: 1500,
        openIncidents: 100,
        resolvedIncidents: 900,
        trueViolations: 350,
        falseAlarms: 150,
        meanTimeToResolveHours: 1.5,
        severityBreakdown: {
          CRITICAL: { count: 100, resolved: 80, actualMttrMinutes: 20 },
          HIGH: { count: 400, resolved: 300, actualMttrMinutes: 40 },
          MEDIUM: { count: 700, resolved: 400, actualMttrMinutes: 60 },
          LOW: { count: 300, resolved: 120, actualMttrMinutes: 90 },
        },
        byViolationType: [],
        byCamera: [],
        byDate: [],
        byHour: [],
        dailyRollupRows: [
          {
            cameraId: camA1,
            violationType: "NO_HELMET",
            severity: "HIGH",
            totalCount: 1500,
            confirmedCount: 350,
            resolvedCount: 900,
            falseAlarmCount: 150,
          },
        ],
      }),
      upsertIncidentStatistic: async (data: any) => {
        savedIncidentStat = { id: "inc-stat-real", ...data };
        return savedIncidentStat;
      },
      upsertReportStatistic: async (data: any) => {
        savedReportStats.push(data);
        return data;
      },
    };

    const service = new ReportingService(mockRepo);
    const result = await service.aggregateDailyStats(
      { siteId: siteA, statDate: "2026-12-01" },
      { actorRole: ROLES.ADMIN },
    );

    assert.equal(result.totalIncidents, 1500);
    assert.equal(savedIncidentStat.falseAlarms, 150);
    assert.equal(savedReportStats.length, 1);
    assert.equal(savedReportStats[0].totalCount, 1500);
    assert.equal(savedReportStats[0].falseAlarmCount, 150);
  });

  it("ReportingRepository consumes server-side /analytics-summary on empty rollup without 1,000-incident truncation", async () => {
    const emptyMockPrisma: any = {
      incidentStatistic: { findMany: async () => [] },
      reportStatistic: { findMany: async () => [] },
    };
    const repo = new ReportingRepository(emptyMockPrisma);

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : input?.url;
      if (url.includes("/analytics-summary")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              totalIncidents: 2500,
              openIncidents: 200,
              resolvedIncidents: 1800,
              trueViolations: 400,
              falseAlarms: 100,
              meanTimeToResolveHours: 0.75,
              severityBreakdown: {
                CRITICAL: { count: 250, resolved: 200, actualMttrMinutes: 15 },
                HIGH: { count: 750, resolved: 600, actualMttrMinutes: 30 },
                MEDIUM: { count: 1000, resolved: 700, actualMttrMinutes: 45 },
                LOW: { count: 500, resolved: 300, actualMttrMinutes: 60 },
              },
              byViolationType: [{ violationType: "NO_HELMET", severity: "HIGH", count: 2500 }],
              byCamera: [
                {
                  cameraId: camA1,
                  totalViolations: 2500,
                  confirmedCount: 400,
                  falseAlarmCount: 100,
                  resolvedCount: 1800,
                },
              ],
              byDate: [
                {
                  date: "2026-12-01",
                  totalIncidents: 2500,
                  trueViolations: 400,
                  falseAlarms: 100,
                  resolvedCount: 1800,
                },
              ],
              byHour: [{ hour: 9, severity: "HIGH", count: 2500 }],
              dailyRollupRows: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected HTTP call in test: ${url}`);
    }) as any;

    try {
      const summary = await repo.getIncidentSummary(
        { siteId: siteA },
        { authHeader: "Bearer test-token" },
      );
      assert.equal(summary.totalIncidents, 2500);
      assert.equal(summary.falseAlarms, 100);
      assert.equal(summary.severityBreakdown.HIGH.count, 750);

      const rankings = await repo.getCameraRankings(
        { siteId: siteA },
        { authHeader: "Bearer test-token" },
      );
      assert.equal(rankings.length, 1);
      assert.equal(rankings[0].totalViolations, 2500);
      assert.equal(rankings[0].falseAlarmCount, 100);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("handleIncidentLifecycleEvent updates read-model falseAlarmCount & resolvedCount and live DB column works", async (t) => {
    const upsertCalls: any[] = [];
    const mockRepo: any = {
      upsertReportStatistic: async (data: any) => {
        upsertCalls.push(data);
        return data;
      },
    };
    const service = new ReportingService(mockRepo);

    await service.handleIncidentLifecycleEvent({
      eventType: "ppe.incident.created",
      payload: {
        siteId: siteA,
        cameraId: camA1,
        violationType: "NO_VEST",
        severity: "MEDIUM",
        detectedAt: "2026-12-01T08:00:00.000Z",
      },
    });
    await service.handleIncidentLifecycleEvent({
      eventType: "ppe.incident.status_changed",
      payload: {
        siteId: siteA,
        cameraId: camA1,
        violationType: "NO_VEST",
        severity: "MEDIUM",
        detectedAt: "2026-12-01T08:00:00.000Z",
        previousStatus: "PENDING_REVIEW",
        newStatus: "DISMISSED",
      },
    });
    await service.handleIncidentLifecycleEvent({
      eventType: "ppe.incident.resolved",
      payload: {
        siteId: siteA,
        cameraId: camA1,
        violationType: "NO_VEST",
        severity: "MEDIUM",
        detectedAt: "2026-12-01T08:00:00.000Z",
        previousStatus: "CONFIRMED",
        newStatus: "RESOLVED",
      },
    });

    assert.equal(upsertCalls.length, 3);
    assert.equal(upsertCalls[0].totalCount, 1);
    assert.equal(upsertCalls[1].falseAlarmCount, 1);
    assert.equal(upsertCalls[2].resolvedCount, 1);

    // Live PostgreSQL check for ReportStatistic.falseAlarmCount column
    try {
      await reportingPrisma.$queryRaw`SELECT 1`;
    } catch {
      t.skip("PostgreSQL ppe_reporting_db unavailable");
      return;
    }

    const testSiteId = uuidv7();
    const testCamId = uuidv7();
    const liveRepo = new ReportingRepository(reportingPrisma);
    const statDate = new Date("2026-12-01T00:00:00.000Z");

    try {
      await liveRepo.upsertReportStatistic({
        siteId: testSiteId,
        cameraId: testCamId,
        violationType: "NO_HELMET",
        severity: "HIGH",
        statDate,
        totalCount: 10,
        confirmedCount: 4,
        resolvedCount: 3,
        falseAlarmCount: 4,
      });

      const rankings = await liveRepo.getCameraRankings({ siteId: testSiteId });
      assert.equal(rankings.length, 1);
      assert.equal(rankings[0].falseAlarmCount, 4);
      assert.equal(rankings[0].totalViolations, 10);
    } finally {
      await reportingPrisma.reportStatistic
        .deleteMany({ where: { siteId: testSiteId } })
        .catch(() => {});
    }
  });
});
