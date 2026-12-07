import {
  ReportType,
  ReportStatus,
  ReportFileType,
  ReportTemplateStatus,
  AiModelType,
  AiModelStatus,
  AiModelVersionStatus,
  AiModelDeploySyncStatus,
  AiModelDeploySyncChannel,
  StatisticGroupBy,
} from "../../common/constants/reporting.constant";
import { PaginationMeta } from "../../common/types/pagination.type";

export interface PaginatedResultDto<T> {
  data: T[];
  meta: PaginationMeta;
}

// ── Dashboard & KPI Filter DTOs ───────────────────────────────────────────────

export interface DashboardFilterDto {
  siteId?: string;
  siteIds?: string[];
  startDate?: string;
  endDate?: string;
}

export interface TrendsFilterDto extends DashboardFilterDto {
  groupBy?: StatisticGroupBy;
}

export interface CameraStatsFilterDto extends DashboardFilterDto {
  limit?: number;
}

export interface HourlyRiskFilterDto {
  siteId?: string;
  siteIds?: string[];
  date?: string;
  startDate?: string;
  endDate?: string;
}

export interface HourlyRiskItemDto {
  hour: number;
  label: string;
  shift: "MORNING" | "AFTERNOON" | "NIGHT";
  count: number;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  severityBreakdown: {
    CRITICAL: number;
    HIGH: number;
    MEDIUM: number;
    LOW: number;
  };
}

export interface ShiftRiskSummaryDto {
  name: string;
  timeRange: string;
  totalIncidents: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}

export interface HourlyRiskResponseDto {
  date: string;
  startDate?: string;
  endDate?: string;
  siteId?: string;
  hourly: HourlyRiskItemDto[];
  shifts: {
    morning: ShiftRiskSummaryDto;
    afternoon: ShiftRiskSummaryDto;
    night: ShiftRiskSummaryDto;
  };
  summary: {
    totalIncidents: number;
    peakHour: number;
    peakShift: "MORNING" | "AFTERNOON" | "NIGHT";
    riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  };
}

export interface AiPerformanceFilterDto {
  siteId?: string;
  siteIds?: string[];
  cameraId?: string;
  cameraIds?: string[];
  startDate?: string;
  endDate?: string;
}

export interface ListPaginationQueryDto {
  page?: number;
  limit?: number;
}

export interface IncidentAnalyticsSummaryPayload {
  totalIncidents: number;
  openIncidents: number;
  resolvedIncidents: number;
  trueViolations: number;
  falseAlarms: number;
  meanTimeToResolveHours: number;
  severityBreakdown: {
    CRITICAL: { count: number; pending?: number; confirmed?: number; resolved: number; dismissed?: number; actualMttrMinutes: number };
    HIGH: { count: number; pending?: number; confirmed?: number; resolved: number; dismissed?: number; actualMttrMinutes: number };
    MEDIUM: { count: number; pending?: number; confirmed?: number; resolved: number; dismissed?: number; actualMttrMinutes: number };
    LOW: { count: number; pending?: number; confirmed?: number; resolved: number; dismissed?: number; actualMttrMinutes: number };
  };
  byViolationType: Array<{
    violationType: string;
    severity: string;
    count: number;
  }>;
  byCamera: Array<{
    cameraId: string;
    totalViolations: number;
    confirmedCount: number;
    falseAlarmCount: number;
    resolvedCount: number;
  }>;
  byDate: Array<{
    date: string;
    totalIncidents: number;
    trueViolations: number;
    falseAlarms: number;
    resolvedCount: number;
  }>;
  byHour: Array<{
    hour: number;
    severity: string;
    count: number;
  }>;
  dailyRollupRows: Array<{
    cameraId: string | null;
    violationType: string;
    severity: string;
    totalCount: number;
    confirmedCount: number;
    resolvedCount: number;
    falseAlarmCount: number;
  }>;
}

export interface IngestStatisticEventDto {
  eventType: string;
  payload: Record<string, unknown>;
}

// ── Dashboard Summary & Analytics Results DTOs ───────────────────────────────

export interface CameraStatusSummaryDto {
  total: number;
  online: number;
  offline: number;
}

export interface ActiveModelSummaryDto {
  name: string;
  version: string;
  latencyMs: number;
  fps: number;
}

export interface DashboardKpiDto {
  totalIncidents: number;
  pendingReview: number;
  complianceRate: number;
  cameraStatus: CameraStatusSummaryDto;
  activeModel: ActiveModelSummaryDto;
}

export interface DashboardKpiFilterDto extends DashboardFilterDto {}

export interface SeverityBreakdownItemDto {
  count: number;
  pending?: number;
  confirmed?: number;
  resolved: number;
  dismissed?: number;
  targetSlaMinutes: number;
  actualMttrMinutes: number;
}

export interface SeverityBreakdownMapDto {
  CRITICAL: SeverityBreakdownItemDto;
  HIGH: SeverityBreakdownItemDto;
  MEDIUM: SeverityBreakdownItemDto;
  LOW: SeverityBreakdownItemDto;
}

export interface StatisticsSummaryDto {
  totalIncidents: number;
  openIncidents: number;
  resolvedIncidents: number;
  trueViolations: number;
  falseAlarms: number;
  falseAlarmRate: number; // Tỷ lệ cảnh báo sai: 0 - 100%
  complianceRate: number; // Tỷ lệ tuân thủ an toàn: 0 - 100%
  meanTimeToResolveHours: number; // Thời gian giải quyết trung bình (MTTR)
  periodStart?: string;
  periodEnd?: string;
  severityBreakdown: SeverityBreakdownMapDto;
}

export interface TrendItemDto {
  date: string;
  totalIncidents: number;
  trueViolations: number;
  falseAlarms: number;
  resolvedCount: number;
}

export interface ViolationTypeStatDto {
  violationType: string;
  count: number;
  percentage: number;
  severityBreakdown: {
    LOW: number;
    NORMAL: number;
    MEDIUM: number;
    HIGH: number;
    CRITICAL: number;
  };
}

export interface CameraStatDto {
  cameraId: string;
  totalViolations: number;
  confirmedCount: number;
  falseAlarmCount: number;
  resolvedCount: number;
}

export interface AiPerformanceStatDto {
  id: string;
  cameraId: string;
  modelVersionId?: string | null;
  statDate: string;
  avgFps: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  p95LatencyMs?: number | null;
  e2eAlertLatencyMs?: number | null;
  totalFrames: string;
}

export interface RecordAiPerformanceDto {
  cameraId: string;
  modelVersionId?: string;
  statDate?: string;
  fps: number;
  latencyMs: number;
  p95LatencyMs?: number;
  e2eAlertLatencyMs?: number;
  frameCount?: number;
}

export interface AggregateDailyDto {
  siteId: string;
  statDate: string;
}

// ── Report Templates & Generations DTOs ───────────────────────────────────────

export interface ReportTemplateDto {
  id: string;
  name: string;
  code: string;
  description?: string | null;
  filePath?: string | null;
  fileName?: string | null;
  fileType: ReportFileType | string;
  version: string;
  status: ReportTemplateStatus | string;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateReportTemplateDto {
  name: string;
  code: string;
  description?: string;
  filePath?: string;
  fileName?: string;
  fileType?: ReportFileType | string;
  version?: string;
}

export interface GenerateReportDto {
  templateId: string;
  siteId: string;
  reportType: ReportType | string;
  periodStart: string;
  periodEnd: string;
}

export interface ReportGenerationDto {
  id: string;
  templateId: string;
  siteId: string;
  reportType: ReportType | string;
  periodStart: string;
  periodEnd: string;
  generatedBy: string;
  status: ReportStatus | string;
  filePath?: string | null;
  fileName?: string | null;
  errorMessage?: string | null;
  generatedAt: string;
  createdAt: string;
  template?: ReportTemplateDto;
}

export interface ReportHistoryQueryDto {
  page?: number;
  limit?: number;
  siteId?: string;
  siteIds?: string[];
  reportType?: string;
  status?: string;
}

// ── AI Models & Version Governance DTOs ───────────────────────────────────────

export interface AiModelDto {
  id: string;
  name: string;
  code: string;
  modelType: AiModelType | string;
  description?: string | null;
  status: AiModelStatus | string;
  createdAt: string;
  updatedAt: string;
  versions?: AiModelVersionDto[];
}

export interface CreateAiModelDto {
  name: string;
  code: string;
  modelType: AiModelType | string;
  description?: string;
}

export interface AiModelVersionDto {
  id: string;
  modelId: string;
  version: string;
  modelPath?: string | null;
  framework: string;
  inputSize: string;
  status: AiModelVersionStatus | string;
  metrics?: Record<string, any> | null;
  deployedAt?: string | null;
  createdAt: string;
}

export interface AiModelDeploySyncResultDto {
  status: AiModelDeploySyncStatus;
  channel: AiModelDeploySyncChannel;
  synced: boolean;
  eventName: string;
  targetUrl?: string;
  httpStatus?: number | null;
  redisPublished?: boolean;
  syncedAt: string;
  message: string;
}

export interface DeployedAiModelVersionDto extends AiModelVersionDto {
  aiRuntimeSync: AiModelDeploySyncResultDto;
}

export interface CreateAiModelVersionDto {
  version: string;
  modelPath?: string;
  framework?: string;
  inputSize?: string;
  metrics?: {
    precision?: number;
    recall?: number;
    f1?: number;
    mAP50?: number;
    mAP95?: number;
    fps?: number;
    latencyMs?: number;
    [key: string]: any;
  };
}

export interface ActiveModelVersionQueryDto {
  modelId?: string;
  modelType?: string;
}

export interface AggregatedReportDataDto {
  reportId: string;
  reportType: string;
  templateCode?: string;
  templateName?: string;
  siteId: string;
  periodStart: string;
  periodEnd: string;
  generatedBy: string;
  generatedAt: string;
  summary: StatisticsSummaryDto;
  violationsBreakdown: ViolationTypeStatDto[];
  cameraRankings: CameraStatDto[];
  trends: TrendItemDto[];
  aiPerformance?: AiPerformanceStatDto[];
}
