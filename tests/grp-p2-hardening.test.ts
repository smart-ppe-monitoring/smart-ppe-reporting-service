import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  dashboardKpiFilterSchema,
  generateReportSchema,
  isDateRangeWithinDays,
  isValidCalendarDate,
  listPaginationQuerySchema,
} from "../src/modules/reporting/reporting.validation";
import {
  DefaultAiModelDeployNotifier,
  ReportingService,
  closeAiModelDeployNotifierRedis,
} from "../src/modules/reporting/reporting.service";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { ROLES } from "../src/common/constants/role.constant";
import {
  AI_MODEL_STATUS,
  AI_MODEL_VERSION_STATUS,
  REPORT_TYPE,
} from "../src/common/constants/reporting.constant";

describe("GRP-P2-02 Reporting Service Hardening", () => {
  const siteA = "018f0000-0000-7000-8000-000000000001";
  const siteB = "018f0000-0000-7000-8000-000000000002";
  const templateId = "018f0000-0000-7000-8000-000000000010";

  it("rejects impossible calendar dates like 2026-02-31 and >90 day generateReport ranges", () => {
    assert.equal(isValidCalendarDate("2026-02-31"), false);
    assert.equal(isValidCalendarDate("2026-02-29"), false);
    assert.equal(isValidCalendarDate("2024-02-29"), true);
    assert.equal(isValidCalendarDate("2026-02-28"), true);
    assert.equal(isDateRangeWithinDays("not-a-date", "2026-03-01"), false);

    const invalidCal = dashboardKpiFilterSchema.safeParse({
      startDate: "2026-02-31",
      endDate: "2026-03-01",
    });
    assert.equal(invalidCal.success, false);

    const validLeap = dashboardKpiFilterSchema.safeParse({
      startDate: "2024-02-29",
      endDate: "2024-03-01",
    });
    assert.equal(validLeap.success, true);

    const over90Days = generateReportSchema.safeParse({
      templateId,
      siteId: siteA,
      reportType: REPORT_TYPE.VIOLATION_SUMMARY,
      periodStart: "2026-01-01",
      periodEnd: "2026-06-01",
    });
    assert.equal(over90Days.success, false);

    const within90Days = generateReportSchema.safeParse({
      templateId,
      siteId: siteA,
      reportType: REPORT_TYPE.VIOLATION_SUMMARY,
      periodStart: "2026-01-01",
      periodEnd: "2026-03-01",
    });
    assert.equal(within90Days.success, true);

    const pag = listPaginationQuerySchema.parse({ page: "", limit: "" });
    assert.deepStrictEqual(pag, { page: 1, limit: 20 });
    assert.equal(listPaginationQuerySchema.safeParse({ limit: 101 }).success, false);
  });

  it("propagates all permitted siteIds when multi-site user omits siteId and preserves siteId for single-site user", async () => {
    const capturedFilters: any[] = [];
    const mockRepo = {
      getIncidentSummary: async (filter: any) => {
        capturedFilters.push(filter);
        return {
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
        };
      },
      findActiveModelDetails: async () => ({
        name: "yolov8",
        version: "1.0.0",
        latencyMs: 10,
        fps: 30,
      }),
    } as any;

    const service = new ReportingService(mockRepo);
    await service.getDashboardSummary({}, { role: ROLES.MANAGER, siteId: siteA });
    assert.equal(capturedFilters[0].siteId, siteA);
    assert.equal(capturedFilters[0].siteIds, undefined);

    await service.getDashboardSummary(
      {},
      { role: ROLES.MANAGER, siteIds: [siteA, siteB] },
    );
    assert.equal(capturedFilters[1].siteId, undefined);
    assert.deepStrictEqual(capturedFilters[1].siteIds, [siteA, siteB]);
  });

  it("paginates report templates and AI models with { data, meta }", async () => {
    let templateSkipTake: any = null;
    let modelSkipTake: any = null;
    const fakePrisma = {
      reportTemplate: {
        findMany: async (args: any) => {
          templateSkipTake = { skip: args.skip, take: args.take };
          return [
            {
              id: templateId,
              name: "Daily",
              code: "DAILY_V1",
              description: null,
              filePath: "/t.pdf",
              fileName: "t.pdf",
              fileType: "PDF",
              version: "1.0.0",
              status: "ACTIVE",
              createdBy: "admin",
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
              updatedAt: new Date("2026-01-01T00:00:00.000Z"),
            },
          ];
        },
        count: async () => 25,
      },
      aiModel: {
        findMany: async (args: any) => {
          modelSkipTake = { skip: args.skip, take: args.take };
          return [];
        },
        count: async () => 42,
      },
    } as any;

    const repo = new ReportingRepository(fakePrisma);
    const templatesPage = await repo.findReportTemplates({ page: 2, limit: 10 });
    assert.deepStrictEqual(templateSkipTake, { skip: 10, take: 10 });
    assert.equal(templatesPage.data.length, 1);
    assert.equal(templatesPage.meta.total, 25);
    assert.equal(templatesPage.meta.totalPages, 3);

    const modelsPage = await repo.findAiModels({ page: 3, limit: 15 });
    assert.deepStrictEqual(modelSkipTake, { skip: 30, take: 15 });
    assert.equal(modelsPage.meta.total, 42);
    assert.equal(modelsPage.meta.totalPages, 3);
  });

  it("deployAiModelVersion acquires FOR UPDATE lock across same modelType and archives peer deployed versions", async () => {
    const queries: string[] = [];
    const inactivePrisma = {
      $transaction: async (fn: any) =>
        fn({
          $queryRaw: async (strings: TemplateStringsArray) => {
            queries.push(strings.join("?"));
            return [{ id: "m1", status: AI_MODEL_STATUS.DEPRECATED, modelType: "OBJECT_DETECTION" }];
          },
        }),
    } as any;

    const repo = new ReportingRepository(inactivePrisma);
    await assert.rejects(
      () => repo.deployAiModelVersion("m1", "v1"),
      (err: any) =>
        err instanceof AppError &&
        err.statusCode === 400 &&
        err.code === ERROR_CODE.VALIDATION_ERROR,
    );
    assert.match(queries[0], /FOR UPDATE/);

    let updateManyWhere: any = null;
    const activePrisma = {
      $transaction: async (fn: any) =>
        fn({
          $queryRaw: async () => [
            { id: "m0", status: AI_MODEL_STATUS.ACTIVE, modelType: "OBJECT_DETECTION" },
            { id: "m1", status: AI_MODEL_STATUS.ACTIVE, modelType: "OBJECT_DETECTION" },
          ],
          aiModelVersion: {
            findFirst: async () => ({
              id: "v2",
              modelId: "m1",
              modelPath: "models/v2.onnx",
            }),
            updateMany: async (args: any) => {
              updateManyWhere = args.where;
              return { count: 1 };
            },
            update: async () => ({
              id: "v2",
              modelId: "m1",
              version: "2.0.0",
              modelPath: "models/v2.onnx",
              framework: "ONNX",
              inputSize: "640x640",
              status: AI_MODEL_VERSION_STATUS.DEPLOYED,
              metrics: null,
              deployedAt: new Date("2026-01-01T00:00:00.000Z"),
              createdAt: new Date("2026-01-01T00:00:00.000Z"),
            }),
          },
        }),
    } as any;

    const activeRepo = new ReportingRepository(activePrisma);
    const deployed = await activeRepo.deployAiModelVersion("m1", "v2");
    assert.equal(deployed.status, AI_MODEL_VERSION_STATUS.DEPLOYED);
    assert.deepStrictEqual(updateManyWhere, {
      status: AI_MODEL_VERSION_STATUS.DEPLOYED,
      id: { not: "v2" },
      model: { modelType: "OBJECT_DETECTION" },
    });
  });

  it("closes AI deploy notifier Redis clients safely and wires cleanup in shutdown handlers", async () => {
    const notifier = new DefaultAiModelDeployNotifier({
      syncEnabled: true,
      skipInTestEnv: false,
      httpClient: async () => ({ ok: true, status: 200, data: {} }),
      redisPublisher: async () => true,
    });
    await notifier.close();
    await closeAiModelDeployNotifierRedis();

    const content = fs.readFileSync(path.join(process.cwd(), "src/server.ts"), "utf8");
    assert.match(content, /closeAiModelDeployNotifierRedis/);
  });
});
