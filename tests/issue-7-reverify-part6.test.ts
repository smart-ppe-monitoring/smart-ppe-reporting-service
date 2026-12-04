import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import reportingApp from "../src/reporting.app";
import { reportingPrisma } from "../src/database/reporting.client";
import { envConfig, envSchema } from "../src/config/env.config";
import { jwtConfig } from "../src/config/jwt.config";
import { GATEWAY_HEADERS } from "../src/common/constants/gateway.constant";
import { EVENT_NAMES } from "../src/common/constants/event.constant";
import { JWT_ALGORITHM, JWT_PURPOSE } from "../src/common/constants/jwt.constant";
import { PERMISSIONS } from "../src/common/constants/permission.constant";
import { ROLES } from "../src/common/constants/role.constant";
import {
  AI_MODEL_DEPLOY_SYNC_STATUS,
  AI_MODEL_STATUS,
} from "../src/common/constants/reporting.constant";
import { AppError } from "../src/common/errors/app-error";
import { ERROR_CODE } from "../src/common/errors/error-code";
import { ReportingRepository } from "../src/modules/reporting/reporting.repository";
import {
  DefaultAiModelDeployNotifier,
  ReportingService,
} from "../src/modules/reporting/reporting.service";

describe("Issue #7: Re-verify Part 6 (modelPath Deploy Guard, Atomic Telemetry, M2M Camera IDs & AI Sync Resilience)", () => {
  after(async () => {
    await reportingPrisma.$disconnect().catch(() => {});
  });
  describe("Item 1: Block deploying version without modelPath & align findActiveModelDetails", () => {
    const modelId = "01950000-0000-7000-8000-000000000101";
    const versionId = "01950000-0000-7000-8000-000000000102";

    it("ReportingService.deployAiModelVersion rejects null, undefined, and whitespace modelPath with 400 before calling repository.deployAiModelVersion or notifier", async () => {
      for (const badModelPath of [null, undefined, "", "   "]) {
        let deployRepoCalled = false;
        let notifierCalled = false;

        const mockRepo: any = {
          findAiModelById: async () => ({
            id: modelId,
            code: "YOLO_TEST",
            name: "YOLO Test",
            modelType: "OBJECT_DETECTION",
            status: AI_MODEL_STATUS.ACTIVE,
          }),
          findAiModelVersionById: async () => ({
            id: versionId,
            modelId,
            version: "1.2.0",
            modelPath: badModelPath,
            framework: "PyTorch",
            inputSize: "640x640",
            status: "DEVELOPMENT",
          }),
          deployAiModelVersion: async () => {
            deployRepoCalled = true;
            return {};
          },
        };

        const mockNotifier: any = {
          notifyModelDeployed: async () => {
            notifierCalled = true;
            return {};
          },
        };

        const service = new ReportingService(mockRepo, undefined, mockNotifier);

        await assert.rejects(
          () => service.deployAiModelVersion(modelId, versionId),
          (err: any) =>
            err instanceof AppError &&
            err.statusCode === 400 &&
            err.code === ERROR_CODE.VALIDATION_ERROR,
          `Expected 400 VALIDATION_ERROR for modelPath=${JSON.stringify(badModelPath)}`,
        );

        assert.equal(deployRepoCalled, false);
        assert.equal(notifierCalled, false);
      }
    });

    it("ReportingRepository.deployAiModelVersion rejects null/empty modelPath inside $transaction before archiving active versions", async () => {
      for (const badModelPath of [null, "", "  "]) {
        let updateManyCalled = false;
        let updateCalled = false;

        const mockPrisma: any = {
          $transaction: async (fn: any) =>
            fn({
              $queryRaw: async () => [{ id: modelId, status: AI_MODEL_STATUS.ACTIVE }],
              aiModelVersion: {
                findFirst: async () => ({
                  id: versionId,
                  modelId,
                  version: "1.2.0",
                  modelPath: badModelPath,
                }),
                updateMany: async () => {
                  updateManyCalled = true;
                  return { count: 1 };
                },
                update: async () => {
                  updateCalled = true;
                  return {};
                },
              },
            }),
        };

        const repo = new ReportingRepository(mockPrisma);
        await assert.rejects(
          () => repo.deployAiModelVersion(modelId, versionId),
          (err: any) =>
            err instanceof AppError &&
            err.statusCode === 400 &&
            err.code === ERROR_CODE.VALIDATION_ERROR,
        );
        assert.equal(updateManyCalled, false);
        assert.equal(updateCalled, false);
      }
    });

    it("ReportingRepository.findActiveModelDetails enforces deployedAt: { not: null } and modelPath: { not: null }", async () => {
      let capturedWhere: any = null;
      const mockPrisma: any = {
        aiModelVersion: {
          findFirst: async (args: any) => {
            capturedWhere = args.where;
            return null;
          },
        },
      };

      const repo = new ReportingRepository(mockPrisma);
      await repo.findActiveModelDetails();

      assert.equal(capturedWhere.status, "DEPLOYED");
      assert.deepEqual(capturedWhere.deployedAt, { not: null });
      assert.deepEqual(capturedWhere.modelPath, { not: null });
      assert.deepEqual(capturedWhere.model, { status: AI_MODEL_STATUS.ACTIVE });
    });

    it("Live PostgreSQL/HTTP: draft version without modelPath cannot be deployed and leaves active deployed version intact", async (t) => {
      let dbAvailable = false;
      try {
        await reportingPrisma.$queryRaw`SELECT 1`;
        dbAvailable = true;
      } catch {
        dbAvailable = false;
      }
      if (!dbAvailable) {
        t.skip("PostgreSQL ppe_reporting_db is unavailable");
        return;
      }

      const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });

      const originalPublicKey = jwtConfig.publicKey;
      (jwtConfig as any).publicKey = publicKey;

      const suffix = crypto.randomBytes(4).toString("hex").toUpperCase();
      let createdModelId = "";
      let server: http.Server | null = null;

      try {
        const model = await reportingPrisma.aiModel.create({
          data: {
            name: `Issue7 Guard Model ${suffix}`,
            code: `ISS7_${suffix}`,
            modelType: "OBJECT_DETECTION",
            status: "ACTIVE",
          },
        });
        createdModelId = model.id;

        const v1 = await reportingPrisma.aiModelVersion.create({
          data: {
            modelId: createdModelId,
            version: "1.0.0",
            modelPath: "models/yolo11m-ppe.pt",
            framework: "PyTorch",
            inputSize: "640x640",
            status: "DEPLOYED",
            deployedAt: new Date(),
          },
        });

        const token = jwt.sign(
          {
            id: crypto.randomUUID(),
            email: "model-admin@smartppe.local",
            role: ROLES.ADMIN,
            permissions: [PERMISSIONS.PPE_MODEL_MANAGE, PERMISSIONS.PPE_MODEL_READ],
            purpose: JWT_PURPOSE.ACCESS,
          },
          privateKey,
          { algorithm: JWT_ALGORITHM.RS256, expiresIn: "10m" },
        );

        server = await new Promise<http.Server>((resolve) => {
          const s = reportingApp.listen(0, "127.0.0.1", () => resolve(s));
        });
        const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

        const gwHeaders: Record<string, string> = {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        };
        if (envConfig.gateway.internalSecret) {
          gwHeaders[GATEWAY_HEADERS.INTERNAL_SECRET] = envConfig.gateway.internalSecret;
        }

        // 1. Create draft DEVELOPMENT version without modelPath -> 201
        const createDraftRes = await fetch(
          `${baseUrl}/api/v1/ai-models/${createdModelId}/versions`,
          {
            method: "POST",
            headers: gwHeaders,
            body: JSON.stringify({ version: "2.0.0" }),
          },
        );
        assert.equal(createDraftRes.status, 201);
        const draftBody = (await createDraftRes.json()) as any;
        const draftVersionId = draftBody.data.id;

        // 2. Attempt to deploy draft version without modelPath -> 400
        const deployDraftRes = await fetch(
          `${baseUrl}/api/v1/ai-models/${createdModelId}/versions/${draftVersionId}/deploy`,
          {
            method: "PATCH",
            headers: gwHeaders,
          },
        );
        assert.equal(deployDraftRes.status, 400);

        // 3. Previously deployed v1 remains DEPLOYED and returned by /active-version
        const activeRes = await fetch(
          `${baseUrl}/api/v1/ai-models/active-version?modelId=${createdModelId}`,
          {
            headers: gwHeaders,
          },
        );
        assert.equal(activeRes.status, 200);
        const activeBody = (await activeRes.json()) as any;
        assert.equal(activeBody.data.id, v1.id);
        assert.equal(activeBody.data.status, "DEPLOYED");
      } finally {
        if (server) {
          await new Promise<void>((resolve) => server!.close(() => resolve()));
        }
        (jwtConfig as any).publicKey = originalPublicKey;
        if (createdModelId) {
          await reportingPrisma.aiModelVersion
            .deleteMany({ where: { modelId: createdModelId } })
            .catch(() => {});
          await reportingPrisma.aiModel
            .deleteMany({ where: { id: createdModelId } })
            .catch(() => {});
        }
      }
    });
  });

  describe("Item 2: Atomic recordAiPerformanceMetric preventing lost-update under concurrency", () => {
    it("Live PostgreSQL: concurrent cold-start and existing-row telemetry batches accumulate exact totals and weighted averages with zero lost updates", async (t) => {
      let dbAvailable = false;
      try {
        await reportingPrisma.$queryRaw`SELECT 1`;
        dbAvailable = true;
      } catch {
        dbAvailable = false;
      }
      if (!dbAvailable) {
        t.skip("PostgreSQL ppe_reporting_db is unavailable");
        return;
      }

      const repo = new ReportingRepository(reportingPrisma);
      const cameraId = crypto.randomUUID();
      const statDate = "2026-12-04";

      try {
        // Case A: 8 parallel calls on empty (cameraId, statDate)
        // 4 calls: fps=20, latencyMs=30, frameCount=50
        // 4 calls: fps=30, latencyMs=50, frameCount=50
        // Expected: totalFrames=400, avgFps=25, avgLatencyMs=40, maxLatencyMs=60, p95=60, e2e=300
        const coldResults = await Promise.all(
          Array.from({ length: 8 }, (_, idx) =>
            repo.recordAiPerformanceMetric({
              cameraId,
              statDate,
              fps: idx < 4 ? 20 : 30,
              latencyMs: idx < 4 ? 30 : 50,
              p95LatencyMs: 60,
              e2eAlertLatencyMs: 300,
              frameCount: 50,
            }),
          ),
        );
        assert.equal(coldResults.length, 8);

        const afterCold = await reportingPrisma.aiPerformanceStatistic.findUnique({
          where: {
            cameraId_statDate: {
              cameraId,
              statDate: new Date(statDate),
            },
          },
        });
        assert.ok(afterCold);
        assert.equal(afterCold.totalFrames, 400n);
        assert.equal(Number(afterCold.avgFps), 25);
        assert.equal(Number(afterCold.avgLatencyMs), 40);
        assert.equal(afterCold.maxLatencyMs, 60);
        assert.equal(Number(afterCold.p95LatencyMs), 60);
        assert.equal(Number(afterCold.e2eAlertLatencyMs), 300);

        // Case B: 6 parallel updates on the existing 400-frame row (frameCount=100 each)
        // Expected totalFrames: 400 + 600 = 1000n
        await Promise.all(
          Array.from({ length: 6 }, (_, idx) =>
            repo.recordAiPerformanceMetric({
              cameraId,
              statDate,
              fps: idx % 2 === 0 ? 25 : 35,
              latencyMs: idx % 2 === 0 ? 40 : 60,
              p95LatencyMs: 80,
              e2eAlertLatencyMs: 400,
              frameCount: 100,
            }),
          ),
        );

        const afterExisting = await reportingPrisma.aiPerformanceStatistic.findUnique({
          where: {
            cameraId_statDate: {
              cameraId,
              statDate: new Date(statDate),
            },
          },
        });
        assert.ok(afterExisting);
        assert.equal(afterExisting.totalFrames, 1000n);
        assert.equal(afterExisting.maxLatencyMs, 80);
      } finally {
        await reportingPrisma.aiPerformanceStatistic
          .deleteMany({ where: { cameraId } })
          .catch(() => {});
      }
    });
  });

  describe("Item 3: M2M fetchSiteCameraIds without PPE_CAMERA_READ and >100 cameras", () => {
    const siteA = "01950000-0000-7000-8000-000000000501";
    const siteB = "01950000-0000-7000-8000-000000000502";

    it("uses GET /api/v1/cameras/internal/camera-ids with x-internal-service-token (no user Authorization), supports >100 cameras and multi-site batching", async () => {
      const origCameraUrl = envConfig.camera.serviceUrl;
      const origInternalToken = envConfig.internalService.token;
      const origGatewaySecret = envConfig.gateway.internalSecret;

      const camerasA = Array.from({ length: 135 }, (_, i) => ({
        id: `01950000-0000-7000-8100-${String(i + 1).padStart(12, "0")}`,
        siteId: siteA,
      }));
      const camerasB = [
        { id: "01950000-0000-7000-8200-000000000001", siteId: siteB },
      ];

      const receivedRequests: Array<{
        path: string;
        internalToken?: string;
        authorization?: string;
      }> = [];

      const mockCameraServer = http.createServer((req, res) => {
        receivedRequests.push({
          path: req.url || "",
          internalToken: req.headers[GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN] as
            | string
            | undefined,
          authorization: req.headers.authorization,
        });

        const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (parsedUrl.pathname === "/api/v1/cameras/internal/camera-ids") {
          const singleSite = parsedUrl.searchParams.get("siteId");
          const multiSites = parsedUrl.searchParams.get("siteIds");
          const targetSites = singleSite
            ? [singleSite]
            : multiSites
              ? multiSites.split(",")
              : [];
          const matched = [...camerasA, ...camerasB].filter((c) =>
            targetSites.includes(c.siteId),
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ success: true, data: matched }));
          return;
        }

        // Simulate public endpoint rejecting with 403 when user lacks PPE_CAMERA_READ
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: false, message: "Forbidden" }));
      });

      await new Promise<void>((resolve) =>
        mockCameraServer.listen(0, "127.0.0.1", () => resolve()),
      );
      const port = (mockCameraServer.address() as AddressInfo).port;

      let queriedCameraIds: string[] = [];
      const mockRepo: any = {
        findCameraIdsBySiteId: async () => [],
        getAiPerformanceStats: async (filter: any) => {
          queriedCameraIds = filter.cameraIds || [];
          return [
            {
              id: "stat-135",
              cameraId: camerasA[134].id,
              modelVersionId: null,
              statDate: "2026-12-04",
              avgFps: 29,
              avgLatencyMs: 22,
              maxLatencyMs: 40,
              p95LatencyMs: 35,
              e2eAlertLatencyMs: 180,
              totalFrames: "5000",
            },
          ];
        },
      };

      try {
        (envConfig.camera as any).serviceUrl = `http://127.0.0.1:${port}`;
        (envConfig.internalService as any).token = "m2m-reporting-token-32-chars-ok";
        (envConfig.gateway as any).internalSecret = "";

        const service = new ReportingService(mockRepo);
        const safetyManagerOnlyAiMetrics = {
          role: ROLES.SAFETY_MANAGER,
          siteIds: [siteA],
        };

        // 1. Single-site user with only PPE_AI_METRICS_READ gets camera #135 (>100)
        const resSingle = await service.getAiPerformanceMetrics(
          {},
          safetyManagerOnlyAiMetrics,
          { authHeader: "Bearer user-without-camera-read" },
        );
        assert.equal(resSingle.length, 1);
        assert.equal(queriedCameraIds.length, 135);
        assert.ok(queriedCameraIds.includes(camerasA[134].id));
        assert.equal(
          receivedRequests[0].path,
          `/api/v1/cameras/internal/camera-ids?siteId=${encodeURIComponent(siteA)}`,
        );
        assert.equal(
          receivedRequests[0].internalToken,
          "m2m-reporting-token-32-chars-ok",
        );
        assert.equal(receivedRequests[0].authorization, undefined);

        // 2. Multi-site user batches ?siteIds=siteA,siteB in 1 M2M call
        await service.getAiPerformanceMetrics(
          {},
          { role: ROLES.SAFETY_MANAGER, siteIds: [siteA, siteB] },
          { authHeader: "Bearer user-without-camera-read" },
        );
        assert.equal(queriedCameraIds.length, 136);
        assert.ok(queriedCameraIds.includes(camerasB[0].id));
        assert.ok(
          receivedRequests[1].path.startsWith(
            "/api/v1/cameras/internal/camera-ids?siteIds=",
          ),
        );
      } finally {
        (envConfig.camera as any).serviceUrl = origCameraUrl;
        (envConfig.internalService as any).token = origInternalToken;
        (envConfig.gateway as any).internalSecret = origGatewaySecret;
        await new Promise<void>((resolve) =>
          mockCameraServer.close(() => resolve()),
        );
      }
    });

    it("falls back to paginated public /api/v1/cameras when /internal/camera-ids returns 404 (rolling deploy compatibility)", async () => {
      const origCameraUrl = envConfig.camera.serviceUrl;
      const origInternalToken = envConfig.internalService.token;
      const origGatewaySecret = envConfig.gateway.internalSecret;

      const camerasA = Array.from({ length: 135 }, (_, i) => ({
        id: `01950000-0000-7000-8300-${String(i + 1).padStart(12, "0")}`,
        siteId: siteA,
      }));

      const mockCameraServer = http.createServer((req, res) => {
        const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (parsedUrl.pathname === "/api/v1/cameras/internal/camera-ids") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ success: false, message: "Not found" }));
          return;
        }
        if (parsedUrl.pathname === "/api/v1/cameras") {
          const page = Number(parsedUrl.searchParams.get("page") || "1");
          const limit = Number(parsedUrl.searchParams.get("limit") || "100");
          const start = (page - 1) * limit;
          const slice = camerasA.slice(start, start + limit);
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              success: true,
              data: slice,
              meta: {
                page,
                limit,
                total: camerasA.length,
                totalPages: Math.ceil(camerasA.length / limit),
              },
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

      let queriedCameraIds: string[] = [];
      const mockRepo: any = {
        findCameraIdsBySiteId: async () => [],
        getAiPerformanceStats: async (filter: any) => {
          queriedCameraIds = filter.cameraIds || [];
          return [];
        },
      };

      try {
        (envConfig.camera as any).serviceUrl = `http://127.0.0.1:${port}`;
        (envConfig.internalService as any).token = "m2m-reporting-token-32-chars-ok";
        (envConfig.gateway as any).internalSecret = "";

        const service = new ReportingService(mockRepo);
        await service.getAiPerformanceMetrics(
          {},
          { role: ROLES.SAFETY_MANAGER, siteIds: [siteA] },
          { authHeader: "Bearer user-with-camera-read" },
        );
        assert.equal(queriedCameraIds.length, 135);
        assert.ok(queriedCameraIds.includes(camerasA[134].id));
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

  describe("Item 4: AI_SERVICE_SYNC_TIMEOUT_MS default 10000 & transient retry in DefaultAiModelDeployNotifier", () => {
    it("envSchema defaults AI_SERVICE_SYNC_TIMEOUT_MS to 10000ms", () => {
      const parsed = envSchema.parse({
        REPORTING_DATABASE_URL:
          "postgresql://ppe_reporting_user:pass@localhost:5433/ppe_reporting_db",
      });
      assert.equal(parsed.AI_SERVICE_SYNC_TIMEOUT_MS, 10000);
    });

    it("retries once on transient 503/timeout and succeeds on attempt 2, without retrying 4xx", async () => {
      let transientAttempts = 0;
      const retrySuccessNotifier = new DefaultAiModelDeployNotifier({
        serviceUrl: "http://ai-engine.internal:8000",
        syncEnabled: true,
        timeoutMs: 10000,
        httpClient: async () => {
          transientAttempts++;
          if (transientAttempts === 1) {
            return { ok: false, status: 503, error: "Service Unavailable" };
          }
          return { ok: true, status: 200, data: { status: "synced" } };
        },
        redisPublisher: async () => false,
      });

      const payload = {
        eventName: EVENT_NAMES.PPE_AI_MODEL_DEPLOYED,
        modelId: "01950000-0000-7000-8000-000000000101",
        modelCode: "YOLO_V11",
        modelName: "YOLO v11",
        modelType: "OBJECT_DETECTION",
        versionId: "01950000-0000-7000-8000-000000000102",
        version: "1.0.0",
        modelPath: "models/yolo11m-ppe.pt",
        framework: "PyTorch",
        inputSize: "640x640",
        deployedAt: "2026-12-04T12:00:00.000Z",
      };

      const okRes = await retrySuccessNotifier.notifyModelDeployed(payload);
      assert.equal(transientAttempts, 2);
      assert.equal(okRes.status, AI_MODEL_DEPLOY_SYNC_STATUS.SYNCED);
      assert.equal(okRes.httpStatus, 200);

      let forbiddenAttempts = 0;
      const noRetryNotifier = new DefaultAiModelDeployNotifier({
        serviceUrl: "http://ai-engine.internal:8000",
        syncEnabled: true,
        timeoutMs: 10000,
        httpClient: async () => {
          forbiddenAttempts++;
          return { ok: false, status: 403, error: "Forbidden" };
        },
        redisPublisher: async () => false,
      });

      const failRes = await noRetryNotifier.notifyModelDeployed(payload);
      assert.equal(forbiddenAttempts, 1);
      assert.equal(failRes.status, AI_MODEL_DEPLOY_SYNC_STATUS.FAILED);
      assert.equal(failRes.httpStatus, 403);
    });
  });
});
