import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statisticRouter } from "../src/modules/reporting/reporting.route";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";

describe("M8 Wave 3 Internal Cron Endpoints (/statistics/internal/*)", () => {
  it("mounts GET /internal/summary and POST /internal/aggregate-daily BEFORE authMiddleware", () => {
    const stack = (statisticRouter as any).stack as any[];
    const authIdx = stack.findIndex(
      (layer) => !layer.route && layer.name === "authMiddleware",
    );
    const summaryIdx = stack.findIndex(
      (layer) => layer.route?.path === "/internal/summary",
    );
    const aggregateIdx = stack.findIndex(
      (layer) => layer.route?.path === "/internal/aggregate-daily",
    );

    assert.ok(authIdx > 0, "Expected authMiddleware on statisticRouter");
    assert.ok(summaryIdx >= 0 && summaryIdx < authIdx, "GET /internal/summary must precede authMiddleware");
    assert.ok(aggregateIdx >= 0 && aggregateIdx < authIdx, "POST /internal/aggregate-daily must precede authMiddleware");
  });

  it("aggregateInternalDailyStats handles partial skips (409) and throws 502 if all sites fail", async () => {
    const site1 = "01950000-0000-7000-8000-000000000001";
    const site2 = "01950000-0000-7000-8000-000000000002";

    const service = new ReportingService({} as any, { recordLog: async () => {} } as any);
    (service as any).fetchAllSitesCatalog = async () => [
      { id: site1, name: "Site 1" },
      { id: site2, name: "Site 2" },
    ];
    (service as any).aggregateDailyStats = async (dto: { siteId: string }) => {
      if (dto.siteId === site1) {
        throw new AppError("Already closed", 409, ERROR_CODE.DUPLICATE_ENTRY);
      }
      return { id: "stat-2", totalIncidents: 4 };
    };

    const res = await service.aggregateInternalDailyStats({ statDate: "2026-12-14" });
    assert.equal(res.statDate, "2026-12-14");
    assert.equal(res.totalSites, 2);
    assert.equal(res.skippedCount, 1);
    assert.equal(res.aggregatedCount, 1);
    assert.equal(res.failedCount, 0);

    (service as any).aggregateDailyStats = async () => {
      throw new AppError("Incident service timeout", 502, ERROR_CODE.BAD_GATEWAY);
    };
    await assert.rejects(
      () => service.aggregateInternalDailyStats({ statDate: "2026-12-14" }),
      (err: AppError) => err.statusCode === 502 && err.code === ERROR_CODE.BAD_GATEWAY,
    );
  });
});

