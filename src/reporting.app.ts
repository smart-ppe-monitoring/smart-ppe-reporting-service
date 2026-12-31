import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import {
  errorMiddleware,
  notFoundMiddleware,
} from "./middlewares/error.middleware";
import {
  statisticRouter,
  statisticInternalRouter,
  reportRouter,
  aiModelRouter,
  aiModelInternalRouter,
} from "./modules/reporting/reporting.route";
import {
  rateLimitMiddleware,
  internalRateLimitMiddleware,
} from "./middlewares/rate-limit.middleware";
import {
  requestIdMiddleware,
  requireGatewayOrigin,
} from "./middlewares/request-id.middleware";
import { envConfig } from "./config/env.config";
import { serviceLogger, serviceMetrics } from "./common/observability";
import { reportingPrisma } from "./database/reporting.client";
import { buildOpenApiSpec } from "./config/openapi/openapi.registry";
import { registerReportingOpenApi } from "./modules/reporting/reporting.openapi";

// Khởi tạo các định nghĩa OpenAPI
registerReportingOpenApi();

/**
 * Express Application cho Reporting & Analytics Microservice (:8894)
 *
 * Đảm nhiệm:
 * - REST API cho thống kê & KPI Dashboard (/api/v1/statistics/*)
 * - REST API cho mẫu báo cáo & sinh báo cáo (/api/v1/reports/*)
 * - REST API cho quản trị mô hình AI & versioning (/api/v1/ai-models/*)
 * - Health check cho Traefik Reverse Proxy load balancer
 */
const reportingApp = express();

reportingApp.set("trust proxy", envConfig.trustProxy);

// 1. Distributed Tracing & Security Headers
reportingApp.use(requestIdMiddleware);
reportingApp.use(serviceMetrics.middleware);
reportingApp.get("/metrics", serviceMetrics.metricsHandler);
reportingApp.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'none'"],
        styleSrc: ["'none'"],
        imgSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  }),
);

// 2. CORS Handling
const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    const allowed = envConfig.cors.allowedOrigins.map((o) =>
      o.replace(/\/+$/, ""),
    );
    if (!origin) {
      callback(null, true);
      return;
    }
    const cleanOrigin = origin.replace(/\/+$/, "");
    if (allowed.includes("*")) {
      if (envConfig.nodeEnv !== "production") {
        callback(null, true);
        return;
      }
      console.error(
        "[CORS] CORS_ALLOWED_ORIGINS=* is not permitted in production.",
      );
      callback(null, false);
      return;
    }
    if (allowed.includes(cleanOrigin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
  exposedHeaders: ["Content-Disposition", "Content-Type", "Content-Length"],
};
reportingApp.use(cors(corsOptions));
reportingApp.use((req, res, next) => {
  const startNs = process.hrtime.bigint();
  res.on("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    serviceLogger.httpAccess({
      method: req.method,
      url: req.originalUrl || req.url || "/",
      statusCode: res.statusCode,
      durationMs,
      contentLength: res.getHeader("content-length") as string | number | undefined,
      ip: req.ip,
      userAgent: req.headers["user-agent"],
    });
  });
  next();
});
reportingApp.use(express.json({ limit: "2mb" }));
reportingApp.use(express.urlencoded({ extended: true, limit: "2mb" }));
reportingApp.use(cookieParser());

// 3. Health check endpoints cho Traefik Gateway & Monitoring
// SEC-10: Caching trạng thái sức khỏe CSDL với TTL 5s để chống DoS connection pool starvation
let lastHealthCheckTime = 0;
let lastHealthStatus = true;
let inFlightHealthCheck: Promise<boolean> | null = null;
let customHealthChecker: (() => Promise<boolean>) | null = null;
const DB_HEALTH_CACHE_TTL_MS = 5000;

export function setCustomHealthChecker(
  checker: (() => Promise<boolean>) | null,
): void {
  customHealthChecker = checker;
}

export function resetDatabaseHealthCache(): void {
  lastHealthCheckTime = 0;
  lastHealthStatus = true;
  inFlightHealthCheck = null;
  customHealthChecker = null;
}

export const checkDatabaseHealth = async (): Promise<boolean> => {
  const now = Date.now();
  if (now - lastHealthCheckTime <= DB_HEALTH_CACHE_TTL_MS) {
    return lastHealthStatus;
  }

  if (inFlightHealthCheck) {
    return inFlightHealthCheck;
  }

  inFlightHealthCheck = (async () => {
    try {
      if (customHealthChecker) {
        lastHealthStatus = await customHealthChecker();
      } else {
        await reportingPrisma.$queryRaw`SELECT 1`;
        lastHealthStatus = true;
      }
    } catch {
      lastHealthStatus = false;
    } finally {
      lastHealthCheckTime = Date.now();
      inFlightHealthCheck = null;
    }
    return lastHealthStatus;
  })();

  return inFlightHealthCheck;
};

export const healthHandler = async (_req: express.Request, res: express.Response) => {
  const isHealthy = await checkDatabaseHealth();
  const dbStatus = isHealthy ? "up" : "down";

  res.status(isHealthy ? 200 : 503).json({
    status: isHealthy ? "ok" : "degraded",
    service: "reporting-service",
    checks: {
      database: dbStatus,
    },
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
};

reportingApp.get("/health", healthHandler);
reportingApp.get("/health/live", (_req, res) => res.status(200).json({ status: "ok" }));
reportingApp.get("/api/v1/reports/health", healthHandler);
reportingApp.get("/reports/health", healthHandler);
reportingApp.get("/api/v1/statistics/health", healthHandler);
reportingApp.get("/statistics/health", healthHandler);
reportingApp.get("/api/v1/ai-models/health", healthHandler);
reportingApp.get("/ai-models/health", healthHandler);

// 3.1 OpenAPI Specification Endpoint (Chỉ mở trên dev/staging, ẩn trên production)
if (envConfig.nodeEnv !== "production") {
  reportingApp.get("/openapi.json", (_req, res) => res.status(200).json(buildOpenApiSpec()));
  reportingApp.get("/api/v1/reports/openapi.json", (_req, res) => res.status(200).json(buildOpenApiSpec()));
}

// Internal M2M routers bypass requireGatewayOrigin (fail-closed via requireInternalServiceToken + Traefik block)
reportingApp.use(
  "/api/v1/statistics/internal",
  internalRateLimitMiddleware,
  statisticInternalRouter,
);
reportingApp.use(
  "/statistics/internal",
  internalRateLimitMiddleware,
  statisticInternalRouter,
);
reportingApp.use(
  "/api/v1/ai-models/internal",
  internalRateLimitMiddleware,
  aiModelInternalRouter,
);
reportingApp.use(
  "/ai-models/internal",
  internalRateLimitMiddleware,
  aiModelInternalRouter,
);

// 3.2 Gateway Origin Guard (SEC-19)
// Bảo vệ cổng nội bộ 8894 — chỉ chấp nhận request từ API Gateway tin cậy khi có GATEWAY_INTERNAL_SECRET
reportingApp.use(requireGatewayOrigin);

// 4. Mount Reporting, Statistics & AI Model Routes
// Hỗ trợ dual-mount cả prefix /api/v1/... và /... khi qua Gateway hoặc gọi trực tiếp
reportingApp.use(
  "/api/v1/statistics",
  rateLimitMiddleware,
  statisticRouter,
);
reportingApp.use(
  "/statistics",
  rateLimitMiddleware,
  statisticRouter,
);

reportingApp.use(
  "/api/v1/reports",
  rateLimitMiddleware,
  reportRouter,
);
reportingApp.use(
  "/reports",
  rateLimitMiddleware,
  reportRouter,
);

reportingApp.use(
  "/api/v1/ai-models",
  rateLimitMiddleware,
  aiModelRouter,
);
reportingApp.use(
  "/ai-models",
  rateLimitMiddleware,
  aiModelRouter,
);

// 5. Error & 404 Handlers
reportingApp.use(notFoundMiddleware);
reportingApp.use(errorMiddleware);

export default reportingApp;
