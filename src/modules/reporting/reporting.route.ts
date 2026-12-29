import { Router } from "express";
import { ReportingController } from "./reporting.controller";
import { validate } from "../../middlewares/validate.middleware";
import { authMiddleware } from "../../middlewares/auth.middleware";
import { maintenanceGuard } from "../../middlewares/maintenance.middleware";
import { requireInternalServiceToken } from "../../middlewares/internal-auth.middleware";
import {
  requirePermission,
  requireAnyPermission,
  requireAdminRole,
} from "../../middlewares/permission.middleware";
import {
  createRateLimiter,
  heavyExportRateLimitMiddleware,
} from "../../middlewares/rate-limit.middleware";
import { PERMISSIONS } from "../../common/constants/permission.constant";
import {
  dashboardFilterSchema,
  siteBreakdownFilterSchema,
  dashboardKpiFilterSchema,
  hourlyRiskFilterSchema,
  trendsFilterSchema,
  cameraStatsFilterSchema,
  zoneBreakdownFilterSchema,
  aiPerformanceFilterSchema,
  recordAiPerformanceSchema,
  aggregateDailySchema,
  internalAggregateDailySchema,
  createReportTemplateSchema,
  updateReportTemplateSchema,
  generateReportSchema,
  reportHistoryQuerySchema,
  reportHistoryCountsQuerySchema,
  reportContentQuerySchema,
  createAiModelSchema,
  createAiModelVersionSchema,
  updateAiModelVersionCapabilitiesSchema,
  activeModelVersionQuerySchema,
  ingestStatisticEventSchema,
  listPaginationQuerySchema,
  uuidParamSchema,
  modelVersionParamSchema,
  versionIdParamSchema,
} from "./reporting.validation";

export const statisticRouter = Router();
export const statisticInternalRouter = Router();
export const reportRouter = Router();
export const aiModelRouter = Router();
export const aiModelInternalRouter = Router();

const controller = new ReportingController();

const telemetryWriteRateLimitMiddleware = createRateLimiter({
  windowMs: 60_000,
  maxRequests: process.env.NODE_ENV === "test" ? 1000 : 60,
  message: "Quá nhiều yêu cầu ghi telemetry AI, vui lòng thử lại sau ít phút",
});

// ── 1. Statistics & Dashboard Routes (/api/v1/statistics) ────────────────────

// Dedicated Internal M2M router (mounted outside requireGatewayOrigin)
statisticInternalRouter.post(
  "/record-ai-performance",
  requireInternalServiceToken,
  validate(recordAiPerformanceSchema, "body"),
  controller.recordInternalAiPerformance,
);
statisticInternalRouter.post(
  "/ingest-event",
  requireInternalServiceToken,
  validate(ingestStatisticEventSchema, "body"),
  controller.ingestStatisticEvent,
);
statisticInternalRouter.get(
  "/summary",
  requireInternalServiceToken,
  validate(dashboardFilterSchema, "query"),
  controller.getInternalDashboardSummary,
);
statisticInternalRouter.post(
  "/aggregate-daily",
  requireInternalServiceToken,
  validate(internalAggregateDailySchema, "body"),
  controller.aggregateInternalDaily,
);

// Internal M2M endpoints (phải đặt trước authMiddleware)
statisticRouter.post(
  "/internal/record-ai-performance",
  requireInternalServiceToken,
  validate(recordAiPerformanceSchema, "body"),
  controller.recordInternalAiPerformance,
);

statisticRouter.post(
  "/internal/ingest-event",
  requireInternalServiceToken,
  validate(ingestStatisticEventSchema, "body"),
  controller.ingestStatisticEvent,
);

statisticRouter.get(
  "/internal/summary",
  requireInternalServiceToken,
  validate(dashboardFilterSchema, "query"),
  controller.getInternalDashboardSummary,
);

statisticRouter.post(
  "/internal/aggregate-daily",
  requireInternalServiceToken,
  validate(internalAggregateDailySchema, "body"),
  controller.aggregateInternalDaily,
);

statisticRouter.use(authMiddleware);
statisticRouter.use(maintenanceGuard());

statisticRouter.get(
  "/dashboard-kpi",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(dashboardKpiFilterSchema, "query"),
  controller.getDashboardKpi,
);

statisticRouter.get(
  "/summary",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(dashboardFilterSchema, "query"),
  controller.getDashboardSummary,
);

statisticRouter.get(
  "/hourly-risk",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(hourlyRiskFilterSchema, "query"),
  controller.getHourlyRisk,
);

statisticRouter.get(
  "/trends",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(trendsFilterSchema, "query"),
  controller.getViolationTrends,
);

statisticRouter.get(
  "/by-violation",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(dashboardFilterSchema, "query"),
  controller.getViolationDistribution,
);

statisticRouter.get(
  "/by-camera",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(cameraStatsFilterSchema, "query"),
  controller.getCameraRankings,
);

statisticRouter.get(
  "/by-site",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(siteBreakdownFilterSchema, "query"),
  controller.getSiteBreakdown,
);

statisticRouter.get(
  "/by-zone",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(zoneBreakdownFilterSchema, "query"),
  controller.getZoneBreakdown,
);

statisticRouter.get(
  "/ai-performance",
  requirePermission(PERMISSIONS.PPE_AI_METRICS_READ),
  validate(aiPerformanceFilterSchema, "query"),
  controller.getAiPerformance,
);

statisticRouter.post(
  "/record-ai-performance",
  requirePermission(PERMISSIONS.PPE_MODEL_MANAGE),
  requireAdminRole,
  telemetryWriteRateLimitMiddleware,
  validate(recordAiPerformanceSchema, "body"),
  controller.recordAiPerformance,
);

statisticRouter.post(
  "/aggregate-daily",
  requirePermission(PERMISSIONS.PPE_REPORTING_EXPORT),
  heavyExportRateLimitMiddleware,
  validate(aggregateDailySchema, "body"),
  controller.aggregateDaily,
);

// ── 2. Reports & Templates Routes (/api/v1/reports) ──────────────────────────
 
reportRouter.use(authMiddleware);
reportRouter.use(maintenanceGuard());

reportRouter.get(
  "/templates",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(listPaginationQuerySchema, "query"),
  controller.listReportTemplates,
);

reportRouter.get(
  "/templates/:id",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(uuidParamSchema, "params"),
  controller.getReportTemplateById,
);

reportRouter.post(
  "/templates",
  requirePermission(PERMISSIONS.PPE_REPORTING_EXPORT),
  requireAdminRole,
  validate(createReportTemplateSchema, "body"),
  controller.createReportTemplate,
);

reportRouter.patch(
  "/templates/:id",
  requirePermission(PERMISSIONS.PPE_REPORTING_EXPORT),
  requireAdminRole,
  validate(uuidParamSchema, "params"),
  validate(updateReportTemplateSchema, "body"),
  controller.updateReportTemplate,
);

reportRouter.delete(
  "/templates/:id",
  requirePermission(PERMISSIONS.PPE_REPORTING_EXPORT),
  requireAdminRole,
  validate(uuidParamSchema, "params"),
  controller.deleteReportTemplate,
);

reportRouter.post(
  "/generate",
  requirePermission(PERMISSIONS.PPE_REPORTING_EXPORT),
  heavyExportRateLimitMiddleware,
  validate(generateReportSchema, "body"),
  controller.generateReport,
);

reportRouter.get(
  "/history/counts",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(reportHistoryCountsQuerySchema, "query"),
  controller.getReportHistoryCounts,
);

reportRouter.get(
  "/history",
  requirePermission(PERMISSIONS.PPE_REPORTING_READ),
  validate(reportHistoryQuerySchema, "query"),
  controller.listReportGenerations,
);

reportRouter.get(
  "/:id/download",
  requireAnyPermission(
    PERMISSIONS.PPE_REPORTING_READ,
    PERMISSIONS.PPE_REPORTING_EXPORT,
  ),
  validate(uuidParamSchema, "params"),
  controller.getReportGenerationDownload,
);

reportRouter.get(
  "/:id/snapshot",
  requireAnyPermission(
    PERMISSIONS.PPE_REPORTING_READ,
    PERMISSIONS.PPE_REPORTING_EXPORT,
  ),
  validate(uuidParamSchema, "params"),
  validate(reportContentQuerySchema, "query"),
  controller.getReportGenerationSnapshot,
);

reportRouter.get(
  "/:id/content",
  requireAnyPermission(
    PERMISSIONS.PPE_REPORTING_READ,
    PERMISSIONS.PPE_REPORTING_EXPORT,
  ),
  heavyExportRateLimitMiddleware,
  validate(uuidParamSchema, "params"),
  validate(reportContentQuerySchema, "query"),
  controller.getReportGenerationContent,
);

// ── 3. AI Models & Governance Routes (/api/v1/ai-models) ─────────────────────

aiModelInternalRouter.get(
  "/active-version",
  requireInternalServiceToken,
  validate(activeModelVersionQuerySchema, "query"),
  controller.getActiveModelVersion,
);
aiModelInternalRouter.get(
  "/versions/:versionId",
  requireInternalServiceToken,
  validate(versionIdParamSchema, "params"),
  controller.getAiModelVersionById,
);

// Internal M2M endpoints cho Site Service / AI Service (phải đặt trước authMiddleware)
aiModelRouter.get(
  "/internal/active-version",
  requireInternalServiceToken,
  validate(activeModelVersionQuerySchema, "query"),
  controller.getActiveModelVersion,
);

aiModelRouter.get(
  "/internal/versions/:versionId",
  requireInternalServiceToken,
  validate(versionIdParamSchema, "params"),
  controller.getAiModelVersionById,
);

aiModelRouter.use(authMiddleware);
aiModelRouter.use(maintenanceGuard());

aiModelRouter.get(
  "/active-version",
  requirePermission(PERMISSIONS.PPE_MODEL_READ),
  validate(activeModelVersionQuerySchema, "query"),
  controller.getActiveModelVersion,
);

aiModelRouter.get(
  "/versions/:versionId",
  requirePermission(PERMISSIONS.PPE_MODEL_READ),
  validate(versionIdParamSchema, "params"),
  controller.getAiModelVersionById,
);

aiModelRouter.get(
  "/",
  requirePermission(PERMISSIONS.PPE_MODEL_READ),
  validate(listPaginationQuerySchema, "query"),
  controller.listAiModels,
);

aiModelRouter.get(
  "/:id",
  requirePermission(PERMISSIONS.PPE_MODEL_READ),
  validate(uuidParamSchema, "params"),
  controller.getAiModelById,
);

aiModelRouter.post(
  "/",
  requirePermission(PERMISSIONS.PPE_MODEL_MANAGE),
  validate(createAiModelSchema, "body"),
  controller.createAiModel,
);

aiModelRouter.post(
  "/:id/versions",
  requirePermission(PERMISSIONS.PPE_MODEL_MANAGE),
  validate(uuidParamSchema, "params"),
  validate(createAiModelVersionSchema, "body"),
  controller.createAiModelVersion,
);

aiModelRouter.patch(
  "/:id/versions/:versionId/capabilities",
  requirePermission(PERMISSIONS.PPE_MODEL_MANAGE),
  validate(modelVersionParamSchema, "params"),
  validate(updateAiModelVersionCapabilitiesSchema, "body"),
  controller.updateAiModelVersionCapabilities,
);

aiModelRouter.patch(
  "/:id/versions/:versionId/deploy",
  requirePermission(PERMISSIONS.PPE_MODEL_MANAGE),
  validate(modelVersionParamSchema, "params"),
  controller.deployAiModelVersion,
);
