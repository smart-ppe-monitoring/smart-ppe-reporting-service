import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statisticRouter } from "../src/modules/reporting/reporting.route";
import { createRateLimiter } from "../src/middlewares/rate-limit.middleware";
import { ReportingService } from "../src/modules/reporting/reporting.service";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";
import { envConfig } from "../src/config/env.config";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { AI_MODEL_STATUS } from "../src/common/constants/reporting.constant";

describe("M6 AI Metrics Remediation Regression Suite", () => {
  it("guards POST /statistics/record-ai-performance with requireAdminRole middleware", () => {
    const stack = (statisticRouter as any).stack as any[];
    const routeLayer = stack.find(
      (layer) =>
        layer.route?.path === "/record-ai-performance" &&
        layer.route?.methods?.post,
    );
    assert.ok(routeLayer, "POST /record-ai-performance route must exist");
    const mwNames = routeLayer.route.stack.map((s: any) => s.name);
    assert.ok(
      mwNames.includes("requireAdminRole"),
      `Expected requireAdminRole in middleware chain: ${mwNames.join(", ")}`,
    );
  });

  it("createAiModelVersion rejects INACTIVE or DEPRECATED parent models", async () => {
    for (const badStatus of [AI_MODEL_STATUS.INACTIVE, AI_MODEL_STATUS.DEPRECATED]) {
      const repo: any = {
        findAiModelById: async () => ({
          id: "0192e21b-8321-789a-bcde-000000000010",
          name: "Old Model",
          status: badStatus,
        }),
      };
      const service = new ReportingService(repo);
      await assert.rejects(
        () =>
          service.createAiModelVersion("0192e21b-8321-789a-bcde-000000000010", {
            version: "1.0.1",
            modelPath: "models/yolo.pt",
          }),
        (err: any) =>
          err instanceof AppError &&
          err.statusCode === 400 &&
          err.code === ERROR_CODE.VALIDATION_ERROR,
      );
    }
  });

  it("findActiveDeployedModelVersion includes parent model metadata for FE ActiveModelBanner", async () => {
    const repo = new ReportingRepository({
      aiModelVersion: {
        findFirst: async () => ({
          id: "ver-1",
          modelId: "mod-1",
          version: "1.1.0",
          modelPath: "models/yolo11s_joint_phase3.pt",
          framework: "PyTorch",
          inputSize: "640x640",
          status: "DEPLOYED",
          metrics: null,
          deployedAt: new Date("2026-12-01T00:00:00.000Z"),
          createdAt: new Date("2026-12-01T00:00:00.000Z"),
          model: {
            id: "mod-1",
            name: "YOLOv11s PPE",
            code: "YOLO11S_PHASE3",
            modelType: "OBJECT_DETECTION",
            status: "ACTIVE",
          },
        }),
      },
    } as any);

    const active = await repo.findActiveDeployedModelVersion();
    assert.ok(active);
    assert.equal(active.modelName, "YOLOv11s PPE");
    assert.equal(active.model?.code, "YOLO11S_PHASE3");
  });

  it("rateLimitMiddleware does not allow /internal/* skip with spoofed x-internal-service-token", async () => {
    const origToken = envConfig.internalService.token;
    (envConfig.internalService as any).token = "valid-secret-internal-token-32-chars";
    try {
      const { rateLimitMiddleware } = await import(
        "../src/middlewares/rate-limit.middleware"
      );
      let statusCode = 200;
      const fakeReq: any = {
        ip: "10.9.9.9",
        path: "/internal/record-ai-performance",
        baseUrl: "/api/v1/statistics",
        headers: { "x-internal-service-token": "wrong-token" },
        socket: {},
      };
      const fakeRes: any = {
        setHeader: (_k: string, _v: string) => {},
        status: (code: number) => {
          statusCode = code;
          return fakeRes;
        },
        json: () => {},
      };
      let nextCount = 0;
      rateLimitMiddleware(fakeReq, fakeRes, () => {
        nextCount += 1;
      });
      assert.equal(nextCount, 1);
      assert.equal(statusCode, 200);
      // Verify limiter was NOT skipped by checking rate limit header assignment
      const headerKeys: string[] = [];
      const headerSpyRes: any = {
        setHeader: (k: string) => headerKeys.push(k),
        status: () => headerSpyRes,
        json: () => {},
      };
      rateLimitMiddleware(fakeReq, headerSpyRes, () => {});
      assert.ok(
        headerKeys.includes("X-RateLimit-Remaining"),
        "Spoofed token must go through rate limiter (not skipped)",
      );
    } finally {
      (envConfig.internalService as any).token = origToken;
    }
  });
});
