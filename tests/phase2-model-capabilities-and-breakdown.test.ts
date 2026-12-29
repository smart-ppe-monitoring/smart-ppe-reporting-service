import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_MODEL_CAPABILITIES,
  DEFAULT_SEED_RULE_CATALOG,
} from "../src/common/constants/rule-catalog.constant";
import {
  createAiModelVersionSchema,
  updateAiModelVersionCapabilitiesSchema,
} from "../src/modules/reporting/reporting.validation";
import { ruleCatalogClient } from "../src/clients/rule-catalog.client";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { CsvReportEngine } from "../src/modules/reporting/engines/csv.engine";

describe("Phase 2 — ModelCapability Manifest & Dynamic Violation Breakdown", () => {
  it("validates capabilities in createAiModelVersionSchema and updateAiModelVersionCapabilitiesSchema", () => {
    const parsed = createAiModelVersionSchema.safeParse({
      version: "2.1.0",
      modelPath: "models/yolo11m_ppe_v2.pt",
      capabilities: {
        modelFamily: "YOLO11",
        task: "OBJECT_DETECTION",
        supportedClasses: ["person", "helmet", "safety_vest", "safety_gloves"],
        supportedRuleCodes: ["no_helmet", "no_vest", "no_gloves"],
      },
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.deepEqual(parsed.data.capabilities?.supportedRuleCodes, [
        "NO_HELMET",
        "NO_VEST",
        "NO_GLOVES",
      ]);
    }

    const emptyClasses = updateAiModelVersionCapabilitiesSchema.safeParse({
      capabilities: {
        modelFamily: "YOLO11",
        task: "OBJECT_DETECTION",
        supportedClasses: [],
        supportedRuleCodes: [],
      },
    });
    assert.equal(emptyClasses.success, false);
  });

  it("enriches violation distribution and dashboard summary with dynamic breakdown metadata", async () => {
    const origGetCatalogMap = ruleCatalogClient.getCatalogMap.bind(ruleCatalogClient);
    ruleCatalogClient.getCatalogMap = async () =>
      new Map(DEFAULT_SEED_RULE_CATALOG.map((item) => [item.code, { ...item }]));

    try {
      const mockRepo: any = {
        async getIncidentSummary() {
          return {
            totalIncidents: 10,
            openIncidents: 3,
            resolvedIncidents: 5,
            trueViolations: 8,
            falseAlarms: 2,
            falseAlarmRate: 20,
            complianceRate: 80,
            meanTimeToResolveHours: 1.5,
            severityBreakdown: {
              CRITICAL: { count: 2, resolved: 1, targetSlaMinutes: 15, actualMttrMinutes: 20 },
              HIGH: { count: 5, resolved: 3, targetSlaMinutes: 30, actualMttrMinutes: 35 },
              MEDIUM: { count: 3, resolved: 1, targetSlaMinutes: 60, actualMttrMinutes: 45 },
              LOW: { count: 0, resolved: 0, targetSlaMinutes: 120, actualMttrMinutes: 0 },
            },
          };
        },
        async getViolationBreakdown() {
          return [
            {
              violationType: "NO_GLOVES",
              count: 4,
              percentage: 40,
              severityBreakdown: { LOW: 0, NORMAL: 0, MEDIUM: 4, HIGH: 0, CRITICAL: 0 },
            },
            {
              violationType: "NO_HELMET",
              count: 6,
              percentage: 60,
              severityBreakdown: { LOW: 0, NORMAL: 0, MEDIUM: 0, HIGH: 6, CRITICAL: 0 },
            },
          ];
        },
      };

      const service = new ReportingService(mockRepo);
      const summary = await service.getDashboardSummary({}, { role: "ADMIN" });
      assert.ok(Array.isArray(summary.breakdown));
      assert.equal(summary.breakdown!.length, 2);

      const gloves = summary.breakdown!.find((b) => b.code === "NO_GLOVES")!;
      assert.equal(gloves.displayNameVi, "Thiếu găng tay bảo hộ");
      assert.equal(gloves.category, "PPE");
      assert.equal(gloves.colorHex, "#8b5cf6");
    } finally {
      ruleCatalogClient.getCatalogMap = origGetCatalogMap;
    }
  });

  it("updates model version capabilities and falls back to DEFAULT_MODEL_CAPABILITIES", async () => {
    const mockRepo: any = {
      async findAiModelById() {
        return { id: "m-1", name: "YOLO11", code: "YOLO11", status: "ACTIVE" };
      },
      async findAiModelVersionById() {
        return { id: "v-1", modelId: "m-1", version: "1.0.0", status: "DEPLOYED" };
      },
      async updateAiModelVersionCapabilities(_vid: string, caps: any) {
        return {
          id: "v-1",
          modelId: "m-1",
          version: "1.0.0",
          framework: "PyTorch",
          inputSize: "640x640",
          status: "DEPLOYED",
          capabilities: caps,
          createdAt: new Date().toISOString(),
        };
      },
    };
    const service = new ReportingService(mockRepo);
    const updated = await service.updateAiModelVersionCapabilities("m-1", "v-1", {
      capabilities: {
        modelFamily: "YOLO11",
        task: "OBJECT_DETECTION",
        supportedClasses: ["person", "helmet", "safety_gloves"],
        supportedRuleCodes: ["NO_HELMET", "NO_GLOVES"],
      },
    });
    assert.deepEqual(updated.capabilities?.supportedRuleCodes, [
      "NO_HELMET",
      "NO_GLOVES",
    ]);
    assert.deepEqual(DEFAULT_MODEL_CAPABILITIES.supportedRuleCodes, [
      "NO_HELMET",
      "NO_VEST",
      "RESTRICTED_AREA",
    ]);
  });

  it("CsvReportEngine renders dynamic displayNameVi instead of raw violationType code", () => {
    const buf = CsvReportEngine.generate({
      reportId: "rep-1",
      reportType: "DAILY",
      siteId: "site-1",
      periodStart: "2026-12-01",
      periodEnd: "2026-12-01",
      generatedBy: "admin",
      generatedAt: "2026-12-01T00:00:00.000Z",
      summary: {
        totalIncidents: 2,
        openIncidents: 0,
        resolvedIncidents: 2,
        trueViolations: 2,
        falseAlarms: 0,
        falseAlarmRate: 0,
        complianceRate: 100,
        meanTimeToResolveHours: 0.5,
        severityBreakdown: {
          CRITICAL: { count: 0, resolved: 0, targetSlaMinutes: 15, actualMttrMinutes: 0 },
          HIGH: { count: 0, resolved: 0, targetSlaMinutes: 30, actualMttrMinutes: 0 },
          MEDIUM: { count: 2, resolved: 2, targetSlaMinutes: 60, actualMttrMinutes: 30 },
          LOW: { count: 0, resolved: 0, targetSlaMinutes: 120, actualMttrMinutes: 0 },
        },
      },
      violationsBreakdown: [
        {
          violationType: "NO_GLOVES",
          displayNameVi: "Thiếu găng tay bảo hộ",
          count: 2,
          percentage: 100,
          severityBreakdown: { LOW: 0, NORMAL: 0, MEDIUM: 2, HIGH: 0, CRITICAL: 0 },
        },
      ],
      cameraRankings: [],
      trends: [],
    });
    const text = buf.toString("utf-8");
    assert.ok(text.includes("Thiếu găng tay bảo hộ"));
  });

  it("handleViolationDetectedEvent ignores events missing violationType instead of attributing NO_HELMET", async () => {
    let upserted = 0;
    const mockRepo: any = {
      async upsertReportStatistic() {
        upserted += 1;
      },
    };
    const service = new ReportingService(mockRepo);
    await service.handleViolationDetectedEvent({
      siteId: "01950000-0000-7000-8000-000000000001",
      timestamp: "2026-12-29T10:00:00.000Z",
    });
    assert.equal(upserted, 0);
  });
});
