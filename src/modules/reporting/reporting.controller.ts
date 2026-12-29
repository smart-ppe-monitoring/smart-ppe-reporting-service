import { Request, Response, NextFunction } from "express";
import { ReportingService, AuditLogger } from "./reporting.service";
import { ROLES } from "../../common/constants/role.constant";
import {
  STATISTIC_GROUP_BY,
  StatisticGroupBy,
} from "../../common/constants/reporting.constant";
import {
  DashboardFilterDto,
  DashboardKpiFilterDto,
  HourlyRiskFilterDto,
  TrendsFilterDto,
  CameraStatsFilterDto,
  AiPerformanceFilterDto,
  RecordAiPerformanceDto,
  AggregateDailyDto,
  CreateReportTemplateDto,
  UpdateReportTemplateDto,
  GenerateReportDto,
  ReportHistoryQueryDto,
  ReportHistoryCountsQueryDto,
  CreateAiModelDto,
  CreateAiModelVersionDto,
  UpdateAiModelVersionCapabilitiesDto,
  IngestStatisticEventDto,
} from "./reporting.dto";

function sanitizeAttachmentFileName(fileName?: string | null): string {
  const cleaned = String(fileName || "")
    .replace(/[\r\n\x00-\x1f\x7f]+/g, "")
    .replace(/["\\/]+/g, "_")
    .trim();
  return cleaned || "report_export";
}

function toAsciiFallbackFileName(fileName: string): string {
  const ascii = fileName
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\/]+/g, "_")
    .trim();
  return ascii || "report_export";
}

export class ReportingController {
  private readonly service: ReportingService;

  constructor(service?: ReportingService, auditLogger?: AuditLogger) {
    this.service = service || new ReportingService(undefined, auditLogger);
  }

  // ── Helper ─────────────────────────────────────────────────────────────────

  private extractAuthHeader(req: {
    headers?: Record<string, any>;
    cookies?: Record<string, any>;
  }): string | undefined {
    if (req.headers?.authorization) {
      return req.headers.authorization;
    }
    if (req.cookies?.accessToken) {
      return `Bearer ${req.cookies.accessToken}`;
    }
    return undefined;
  }

  private extractCallOptions(req: {
    id?: string;
    headers?: Record<string, any>;
    cookies?: Record<string, any>;
  }): { authHeader?: string; requestId?: string } {
    return {
      authHeader: this.extractAuthHeader(req),
      requestId: req.id || (req.headers?.["x-request-id"] as string),
    };
  }

  private extractUserSiteIds(req: {
    user?: { siteIds?: string[]; siteId?: string | null };
  }): string[] | undefined {
    if (!req.user) return undefined;
    const siteIds = Array.isArray(req.user.siteIds) ? req.user.siteIds : [];
    const combined = [
      ...siteIds,
      ...(req.user.siteId ? [req.user.siteId] : []),
    ].filter((id): id is string => typeof id === "string" && id.trim().length > 0);
    return Array.from(new Set(combined));
  }

  // ── 1. Statistics & Dashboard Endpoints ─────────────────────────────────────

  getDashboardKpi = async (
    req: Request<unknown, unknown, unknown, DashboardKpiFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const kpis = await this.service.getDashboardKpi(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: kpis,
      });
    } catch (error) {
      return next(error);
    }
  };

  getDashboardSummary = async (
    req: Request<unknown, unknown, unknown, DashboardFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const summary = await this.service.getDashboardSummary(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: summary,
      });
    } catch (error) {
      return next(error);
    }
  };

  getInternalDashboardSummary = async (
    req: Request<unknown, unknown, unknown, DashboardFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const summary = await this.service.getDashboardSummary(
        req.query,
        { role: ROLES.ADMIN },
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: summary,
      });
    } catch (error) {
      return next(error);
    }
  };

  getHourlyRisk = async (
    req: Request<unknown, unknown, unknown, HourlyRiskFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const hourlyRisk = await this.service.getHourlyRisk(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: hourlyRisk,
      });
    } catch (error) {
      return next(error);
    }
  };

  getViolationTrends = async (
    req: Request<unknown, unknown, unknown, TrendsFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const trends = await this.service.getViolationTrends(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: trends,
      });
    } catch (error) {
      return next(error);
    }
  };

  getViolationDistribution = async (
    req: Request<unknown, unknown, unknown, DashboardFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const distribution = await this.service.getViolationDistribution(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: distribution,
      });
    } catch (error) {
      return next(error);
    }
  };

  getCameraRankings = async (
    req: Request<unknown, unknown, unknown, CameraStatsFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const rankings = await this.service.getCameraRankings(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: rankings,
      });
    } catch (error) {
      return next(error);
    }
  };

  getSiteBreakdown = async (
    req: Request<unknown, unknown, unknown, DashboardFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const siteBreakdown = await this.service.getSiteBreakdown(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: siteBreakdown,
      });
    } catch (error) {
      return next(error);
    }
  };

  getZoneBreakdown = async (
    req: Request<unknown, unknown, unknown, CameraStatsFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const zoneBreakdown = await this.service.getZoneBreakdown(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: zoneBreakdown,
      });
    } catch (error) {
      return next(error);
    }
  };

  getAiPerformance = async (
    req: Request<unknown, unknown, unknown, AiPerformanceFilterDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const performance = await this.service.getAiPerformanceMetrics(
        req.query,
        req.user,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        data: performance,
      });
    } catch (error) {
      return next(error);
    }
  };

  recordInternalAiPerformance = async (
    req: Request<unknown, unknown, RecordAiPerformanceDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const metric = await this.service.recordAiPerformance(req.body);
      return res.status(201).json({
        success: true,
        message: "AI performance telemetry recorded successfully",
        data: metric,
      });
    } catch (error) {
      return next(error);
    }
  };

  recordAiPerformance = async (
    req: Request<unknown, unknown, RecordAiPerformanceDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const metric = await this.service.recordAiPerformance(req.body, {
        validateCameraExists: true,
        callOptions: this.extractCallOptions(req),
      });
      return res.status(201).json({
        success: true,
        message: "AI performance telemetry recorded successfully",
        data: metric,
      });
    } catch (error) {
      return next(error);
    }
  };

  aggregateDaily = async (
    req: Request<unknown, unknown, AggregateDailyDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.aggregateDailyStats(req.body, {
        actorId: req.user?.id,
        actorRole: req.user?.role,
        actorSiteIds: this.extractUserSiteIds(req),
        actorSiteId: req.user?.siteId ?? undefined,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        callOptions: this.extractCallOptions(req),
      });
      return res.status(200).json({
        success: true,
        message: "Daily rollup statistics aggregated successfully",
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  };

  aggregateInternalDaily = async (
    req: Request<unknown, unknown, { siteId?: string; statDate?: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.aggregateInternalDailyStats(
        req.body,
        this.extractCallOptions(req),
      );
      return res.status(200).json({
        success: true,
        message: "Internal daily rollup statistics aggregated successfully",
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  };

  ingestStatisticEvent = async (
    req: Request<unknown, unknown, IngestStatisticEventDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.handleIncidentLifecycleEvent({
        eventType: req.body.eventType,
        payload: req.body.payload,
      });
      return res.status(202).json({
        success: true,
        message: "Statistic event ingested successfully",
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  };

  // ── 2. Report Templates & Generations Endpoints ─────────────────────────────

  listReportTemplates = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.listReportTemplates(req.query as any);
      return res.status(200).json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      return next(error);
    }
  };

  getReportTemplateById = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const template = await this.service.getReportTemplateById(req.params.id);
      return res.status(200).json({
        success: true,
        data: template,
      });
    } catch (error) {
      return next(error);
    }
  };

  createReportTemplate = async (
    req: Request<unknown, unknown, CreateReportTemplateDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const created = await this.service.createReportTemplate(req.body, {
        actorId: req.user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      return res.status(201).json({
        success: true,
        message: "Report template created successfully",
        data: created,
      });
    } catch (error) {
      return next(error);
    }
  };

  updateReportTemplate = async (
    req: Request<{ id: string }, unknown, UpdateReportTemplateDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const updated = await this.service.updateReportTemplate(
        req.params.id,
        req.body,
        {
          actorId: req.user?.id,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        },
      );
      return res.status(200).json({
        success: true,
        message: "Report template updated successfully",
        data: updated,
      });
    } catch (error) {
      return next(error);
    }
  };

  deleteReportTemplate = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      await this.service.deleteReportTemplate(req.params.id, {
        actorId: req.user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      return res.status(200).json({
        success: true,
        message: "Report template deleted successfully",
      });
    } catch (error) {
      return next(error);
    }
  };

  generateReport = async (
    req: Request<unknown, unknown, GenerateReportDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const generated = await this.service.generateReport(req.body, {
        actorId: req.user?.id,
        actorRole: req.user?.role,
        actorSiteIds: this.extractUserSiteIds(req),
        actorSiteId: req.user?.siteId ?? undefined,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        callOptions: this.extractCallOptions(req),
      });
      return res.status(201).json({
        success: true,
        message: "Report generated successfully",
        data: generated,
      });
    } catch (error) {
      return next(error);
    }
  };

  getReportHistoryCounts = async (
    req: Request<unknown, unknown, unknown, ReportHistoryCountsQueryDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const counts = await this.service.getReportHistoryCounts(
        req.query,
        req.user,
      );
      return res.status(200).json({
        success: true,
        data: counts,
      });
    } catch (error) {
      return next(error);
    }
  };

  listReportGenerations = async (
    req: Request<unknown, unknown, unknown, ReportHistoryQueryDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.listReportGenerations(
        req.query,
        req.user,
      );
      return res.status(200).json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      return next(error);
    }
  };

  getReportGenerationDownload = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const download = await this.service.getReportGenerationDownload(
        req.params.id,
        req.user?.id,
        req.user?.role,
        this.extractUserSiteIds(req),
      );
      return res.status(200).json({
        success: true,
        data: download,
      });
    } catch (error) {
      return next(error);
    }
  };

  getReportGenerationSnapshot = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const rawGroupBy = req.query?.groupBy;
      const validGroupBy: StatisticGroupBy | undefined =
        rawGroupBy === STATISTIC_GROUP_BY.DAY ||
        rawGroupBy === STATISTIC_GROUP_BY.WEEK ||
        rawGroupBy === STATISTIC_GROUP_BY.MONTH
          ? rawGroupBy
          : undefined;
      const callOptions = validGroupBy
        ? { ...this.extractCallOptions(req), groupBy: validGroupBy }
        : this.extractCallOptions(req);

      const snapshot = await this.service.getReportGenerationSnapshot(
        req.params.id,
        req.user?.id,
        req.user?.role,
        callOptions,
        this.extractUserSiteIds(req),
      );
      return res.status(200).json({
        success: true,
        data: snapshot,
      });
    } catch (error) {
      return next(error);
    }
  };

  getReportGenerationContent = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const rawGroupBy = req.query?.groupBy;
      const validGroupBy: StatisticGroupBy | undefined =
        rawGroupBy === STATISTIC_GROUP_BY.DAY ||
        rawGroupBy === STATISTIC_GROUP_BY.WEEK ||
        rawGroupBy === STATISTIC_GROUP_BY.MONTH
          ? rawGroupBy
          : undefined;
      const callOptions = validGroupBy
        ? { ...this.extractCallOptions(req), groupBy: validGroupBy }
        : this.extractCallOptions(req);

      const file = await this.service.getReportGenerationContent(
        req.params.id,
        req.user?.id,
        req.user?.role,
        callOptions,
        this.extractUserSiteIds(req),
      );
      const safeFileName = sanitizeAttachmentFileName(file.fileName);
      const asciiFileName = toAsciiFallbackFileName(safeFileName);
      const contentDisposition =
        safeFileName === asciiFileName
          ? `attachment; filename="${asciiFileName}"`
          : `attachment; filename="${asciiFileName}"; filename*=UTF-8''${encodeURIComponent(safeFileName)}`;
      res.setHeader("Content-Type", file.contentType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", contentDisposition);
      return res.status(200).send(file.content);
    } catch (error) {
      return next(error);
    }
  };

  // ── 3. AI Models & Governance Endpoints ─────────────────────────────────────

  listAiModels = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const result = await this.service.listAiModels(req.query as any);
      return res.status(200).json({
        success: true,
        data: result.data,
        meta: result.meta,
      });
    } catch (error) {
      return next(error);
    }
  };

  getAiModelById = async (
    req: Request<{ id: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const model = await this.service.getAiModelById(req.params.id);
      return res.status(200).json({
        success: true,
        data: model,
      });
    } catch (error) {
      return next(error);
    }
  };

  createAiModel = async (
    req: Request<unknown, unknown, CreateAiModelDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const created = await this.service.createAiModel(req.body, {
        actorId: req.user?.id,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
      });
      return res.status(201).json({
        success: true,
        message: "AI Model registered successfully",
        data: created,
      });
    } catch (error) {
      return next(error);
    }
  };

  createAiModelVersion = async (
    req: Request<{ id: string }, unknown, CreateAiModelVersionDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const version = await this.service.createAiModelVersion(
        req.params.id,
        req.body,
        {
          actorId: req.user?.id,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        },
      );
      return res.status(201).json({
        success: true,
        message: "AI Model version registered successfully",
        data: version,
      });
    } catch (error) {
      return next(error);
    }
  };

  updateAiModelVersionCapabilities = async (
    req: Request<{ id: string; versionId: string }, unknown, UpdateAiModelVersionCapabilitiesDto>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const updated = await this.service.updateAiModelVersionCapabilities(
        req.params.id,
        req.params.versionId,
        req.body,
        {
          actorId: req.user?.id,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
        },
      );
      return res.status(200).json({
        success: true,
        message: "Cập nhật năng lực mô hình AI thành công",
        data: updated,
      });
    } catch (error) {
      return next(error);
    }
  };

  deployAiModelVersion = async (
    req: Request<{ id: string; versionId: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const deployed = await this.service.deployAiModelVersion(
        req.params.id,
        req.params.versionId,
        {
          actorId: req.user?.id,
          ipAddress: req.ip,
          userAgent: req.get("user-agent"),
          requestId: req.id || (req.headers?.["x-request-id"] as string),
        },
      );
      return res.status(200).json({
        success: true,
        message: "AI Model version deployed successfully",
        data: deployed,
      });
    } catch (error) {
      return next(error);
    }
  };

  getAiModelVersionById = async (
    req: Request<{ versionId: string }>,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const data = await this.service.getAiModelVersionById(req.params.versionId);
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (error) {
      return next(error);
    }
  };

  getActiveModelVersion = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    try {
      const modelId = typeof req.query?.modelId === "string" ? req.query.modelId : undefined;
      const modelType = typeof req.query?.modelType === "string" ? req.query.modelType : undefined;
      const data = await this.service.getActiveModelVersion({ modelId, modelType });
      return res.status(200).json({
        success: true,
        data,
      });
    } catch (error) {
      return next(error);
    }
  };
}
