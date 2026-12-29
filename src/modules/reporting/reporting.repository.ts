import type { PrismaClient as ReportingPrismaClient } from "@prisma/client-reporting";
import {
  reportingPrisma,
  DEFAULT_REPORTING_TRANSACTION_OPTIONS,
} from "../../database/reporting.client";
import {
  calculatePaginationSkip,
  formatPaginationMeta,
} from "../../common/helpers/pagination.helper";
import {
  formatVietnamDate,
  getIsoWeekString,
  getVietnamHour,
  getVietnamDayRange,
} from "../../common/helpers/date.helper";
import {
  DEFAULT_MODEL_CAPABILITIES,
  ModelCapabilityManifest,
  SafetyRuleCatalogItem,
} from "../../common/constants/rule-catalog.constant";
import { ruleCatalogClient } from "../../clients/rule-catalog.client";
import {
  DashboardFilterDto,
  TrendsFilterDto,
  CameraStatsFilterDto,
  HourlyRiskFilterDto,
  HourlyRiskResponseDto,
  HourlyRiskItemDto,
  ShiftRiskSummaryDto,
  SeverityBreakdownMapDto,
  AiPerformanceFilterDto,
  StatisticsSummaryDto,
  TrendItemDto,
  ViolationTypeStatDto,
  CameraStatDto,
  AiPerformanceStatDto,
  RecordAiPerformanceDto,
  CreateReportTemplateDto,
  UpdateReportTemplateDto,
  GenerateReportDto,
  ReportHistoryQueryDto,
  ReportHistoryCountsQueryDto,
  ReportHistoryCountsDto,
  ReportTemplateDto,
  ReportGenerationDto,
  ZoneStatDto,
  CreateAiModelDto,
  CreateAiModelVersionDto,
  AiModelDto,
  AiModelVersionDto,
  PaginatedResultDto,
  AggregatedReportDataDto,
  ActiveModelSummaryDto,
  IncidentAnalyticsSummaryPayload,
  ListPaginationQueryDto,
} from "./reporting.dto";
import { envConfig } from "../../config/env.config";
import { fetchInternalService } from "../../common/helpers/http-client.helper";
import {
  REPORT_STATUS,
  REPORT_TYPE,
  AI_MODEL_STATUS,
  AI_MODEL_VERSION_STATUS,
  STATISTIC_GROUP_BY,
  StatisticGroupBy,
} from "../../common/constants/reporting.constant";
import { AppError } from "../../common/errors/app-error";
import { ERROR_CODE } from "../../common/errors/error-code";

export interface ReportingCallOptions {
  authHeader?: string;
  requestId?: string;
  groupBy?: StatisticGroupBy;
  getRealtimeIncidents?: () => Promise<any[] | null>;
  getServerSideAnalytics?: () => Promise<IncidentAnalyticsSummaryPayload | null>;
  siteCameraIds?: string[];
  siteName?: string | null;
  zoneRankings?: ZoneStatDto[];
}

/**
 * Phân loại kết quả thực tế của một sự cố (tách CLOSED sau RESOLVED vs CLOSED sau DISMISSED).
 */
function classifyIncidentOutcome(
  inc: any,
): "pending" | "confirmed" | "resolved" | "dismissed" | "other" {
  const status = String(inc?.status || "").toUpperCase();
  if (status === "PENDING_REVIEW") return "pending";
  if (status === "CONFIRMED") return "confirmed";
  if (status === "RESOLVED") return "resolved";
  if (status === "DISMISSED") return "dismissed";
  if (status === "CLOSED") {
    if (Array.isArray(inc?.statusHistory) && inc.statusHistory.length > 0) {
      const closing = [...inc.statusHistory]
        .filter((r: any) => String(r?.newStatus || "").toUpperCase() === "CLOSED")
        .sort(
          (a: any, b: any) =>
            Date.parse(String(b?.changedAt || 0)) - Date.parse(String(a?.changedAt || 0)),
        )[0];
      if (closing) {
        const prev = String(closing.oldStatus || "").toUpperCase();
        if (prev === "RESOLVED") return "resolved";
        if (prev === "DISMISSED") return "dismissed";
      }
    }
    return inc?.resolvedAt ? "resolved" : "dismissed";
  }
  return "other";
}

const MAX_REALTIME_PAGES = 100;
const MAX_ENUMERATED_DAYS = 366;

interface RollupCoverage {
  rolledUpDates: Set<string>;
  rolledUpSiteDates: Set<string>;
}

function normalizeIncidentDateBoundary(
  dateStr: string,
  bound: "start" | "end",
): string {
  const trimmed = dateStr.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    try {
      const { startOfDay, endOfDay } = getVietnamDayRange(trimmed);
      return (bound === "start" ? startOfDay : endOfDay).toISOString();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function normalizeStatDateKey(
  statDate: Date | string | null | undefined,
): string | null {
  if (!statDate) return null;
  if (statDate instanceof Date) {
    return isNaN(statDate.getTime()) ? null : statDate.toISOString().slice(0, 10);
  }
  const str = String(statDate).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

function getIncidentVietnamDateKey(inc: any): string | null {
  const rawDate = inc?.detectedAt || inc?.createdAt;
  if (!rawDate) return null;
  const d = new Date(rawDate);
  if (isNaN(d.getTime())) return null;
  return formatVietnamDate(d, "YYYY-MM-DD");
}

function enumerateIsoDateRange(startDate: string, endDate: string): string[] {
  const startMatch = startDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const endMatch = endDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!startMatch || !endMatch || startDate > endDate) {
    return [];
  }
  const cursor = new Date(
    Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, Number(startMatch[3])),
  );
  const endUtc = new Date(
    Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3])),
  );
  const days: string[] = [];
  while (cursor.getTime() <= endUtc.getTime() && days.length < MAX_ENUMERATED_DAYS) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

function buildRollupCoverage<
  T extends { statDate?: Date | string | null; siteId?: string | null },
>(rows: T[], getCount: (row: T) => number): RollupCoverage {
  const dateTotals = new Map<string, number>();
  const siteDateTotals = new Map<string, number>();

  for (const row of rows) {
    const dateKey = normalizeStatDateKey(row.statDate);
    if (!dateKey) continue;
    const count = Number(getCount(row)) || 0;
    dateTotals.set(dateKey, (dateTotals.get(dateKey) ?? 0) + count);

    const siteId = typeof row.siteId === "string" ? row.siteId.trim() : "";
    if (siteId) {
      const siteDateKey = `${siteId}|${dateKey}`;
      siteDateTotals.set(siteDateKey, (siteDateTotals.get(siteDateKey) ?? 0) + count);
    }
  }

  const rolledUpDates = new Set<string>();
  for (const [dateKey, total] of dateTotals.entries()) {
    if (total > 0) {
      rolledUpDates.add(dateKey);
    }
  }

  const rolledUpSiteDates = new Set<string>();
  for (const [siteDateKey, total] of siteDateTotals.entries()) {
    if (total > 0) {
      rolledUpSiteDates.add(siteDateKey);
    }
  }

  return { rolledUpDates, rolledUpSiteDates };
}

function extractPagedIncidents(res: { data?: any; meta?: any }): {
  items: any[] | null;
  totalPages: number;
} {
  if (Array.isArray(res.data)) {
    return {
      items: res.data,
      totalPages: Number(res.meta?.totalPages) || 1,
    };
  }
  if (res.data && Array.isArray(res.data.data)) {
    return {
      items: res.data.data,
      totalPages: Number(res.data?.meta?.totalPages ?? res.meta?.totalPages) || 1,
    };
  }
  return { items: null, totalPages: 1 };
}

function serializeAiPerformance(stat: any): AiPerformanceStatDto {
  return {
    id: stat.id,
    cameraId: stat.cameraId,
    modelVersionId: stat.modelVersionId ?? null,
    statDate:
      stat.statDate instanceof Date
        ? stat.statDate.toISOString().slice(0, 10)
        : String(stat.statDate),
    avgFps: Number(stat.avgFps ?? 0),
    avgLatencyMs: Number(stat.avgLatencyMs ?? 0),
    maxLatencyMs: Number(stat.maxLatencyMs ?? 0),
    p95LatencyMs:
      stat.p95LatencyMs !== null && stat.p95LatencyMs !== undefined
        ? Number(stat.p95LatencyMs)
        : null,
    e2eAlertLatencyMs:
      stat.e2eAlertLatencyMs !== null && stat.e2eAlertLatencyMs !== undefined
        ? Number(stat.e2eAlertLatencyMs)
        : null,
    ...(stat.e2eAlertCount !== undefined && stat.e2eAlertCount !== null
      ? { e2eAlertCount: Number(stat.e2eAlertCount) }
      : {}),
    totalFrames: stat.totalFrames != null ? stat.totalFrames.toString() : "0",
  };
}

export class ReportingRepository {
  private customPrisma?: ReportingPrismaClient;

  constructor(customPrisma?: any) {
    this.customPrisma = customPrisma;
  }

  private get prisma(): ReportingPrismaClient {
    return (this.customPrisma || reportingPrisma) as ReportingPrismaClient;
  }

  // ── 1. Dashboard Summary & Incident Statistics ──────────────────────────────

  /**
   * Truy vấn danh sách incident thời gian thực từ ppe_incident_db thông qua HTTP endpoint
   * dùng làm Real-time Fallback khi ngày hiện tại chưa chạy cronjob tổng hợp
   */
  async fetchRealtimeIncidentsFromIncidentService(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<any[] | null> {
    if (!filter.siteId && filter.siteIds && filter.siteIds.length > 0) {
      const perSiteLists = await Promise.all(
        filter.siteIds.map((sid) =>
          this.fetchRealtimeIncidentsFromIncidentService(
            { ...filter, siteId: sid, siteIds: undefined },
            callOptions,
          ),
        ),
      );
      const nonNull = perSiteLists.filter(
        (items): items is any[] => Array.isArray(items),
      );
      if (nonNull.length === 0) return null;
      const deduped = new Map<string, any>();
      const noIdItems: any[] = [];
      for (const item of nonNull.flat()) {
        if (item?.id) {
          deduped.set(String(item.id), item);
        } else {
          noIdItems.push(item);
        }
      }
      return [...deduped.values(), ...noIdItems];
    }

    try {
      const queryParams = new URLSearchParams();
      queryParams.set("page", "1");
      queryParams.set("limit", "100");
      if (filter.siteId) queryParams.set("siteId", filter.siteId);
      if (filter.startDate) {
        queryParams.set(
          "fromDate",
          normalizeIncidentDateBoundary(filter.startDate, "start"),
        );
      }
      if (filter.endDate) {
        queryParams.set(
          "toDate",
          normalizeIncidentDateBoundary(filter.endDate, "end"),
        );
      }

      const headers: Record<string, string> = {};
      if (callOptions?.authHeader) {
        headers["Authorization"] = callOptions.authHeader;
      }
      if (callOptions?.requestId) {
        headers["x-request-id"] = callOptions.requestId;
      }
      if (envConfig.gateway.internalSecret) {
        headers["x-gateway-secret"] = envConfig.gateway.internalSecret;
      }

      const url = `${envConfig.incident.serviceUrl}/api/v1/incidents?${queryParams.toString()}`;
      const res = await fetchInternalService<any>(url, {
        headers,
        timeoutMs: 3000,
      });

      if (res.ok && res.data !== undefined) {
        const firstPage = extractPagedIncidents(res);
        if (!firstPage.items) return null;

        const allIncidents = [...firstPage.items];
        if (firstPage.totalPages > MAX_REALTIME_PAGES) {
          console.warn(
            `[ReportingRepository] Realtime incident fallback exceeded ${MAX_REALTIME_PAGES} pages (totalPages=${firstPage.totalPages}); results may be partial.`,
          );
        }
        const totalPages = Math.min(
          Math.max(firstPage.totalPages, 1),
          MAX_REALTIME_PAGES,
        );
        if (totalPages > 1) {
          for (let page = 2; page <= totalPages; page++) {
            queryParams.set("page", String(page));
            const pageUrl = `${envConfig.incident.serviceUrl}/api/v1/incidents?${queryParams.toString()}`;
            const pageRes = await fetchInternalService<any>(pageUrl, {
              headers,
              timeoutMs: 3000,
            });
            if (!pageRes.ok) break;
            const nextPage = extractPagedIncidents(pageRes);
            if (!nextPage.items || nextPage.items.length === 0) {
              break;
            }
            allIncidents.push(...nextPage.items);
          }
        }
        return allIncidents;
      }
      return null;
    } catch {
      return null;
    }
  }

  private shouldPreferServerSideAnalytics(
    callOptions?: ReportingCallOptions,
  ): boolean {
    if (typeof callOptions?.getRealtimeIncidents === "function") {
      return false;
    }
    if (
      Object.prototype.hasOwnProperty.call(
        this,
        "fetchRealtimeIncidentsFromIncidentService",
      )
    ) {
      return false;
    }
    return true;
  }

  private mergeAnalyticsPayloads(
    payloads: IncidentAnalyticsSummaryPayload[],
  ): IncidentAnalyticsSummaryPayload {
    const emptySev = () => ({
      count: 0,
      pending: 0,
      confirmed: 0,
      resolved: 0,
      dismissed: 0,
      actualMttrMinutes: 0,
    });
    const merged: IncidentAnalyticsSummaryPayload = {
      totalIncidents: 0,
      openIncidents: 0,
      resolvedIncidents: 0,
      trueViolations: 0,
      falseAlarms: 0,
      meanTimeToResolveHours: 0,
      severityBreakdown: {
        CRITICAL: emptySev(),
        HIGH: emptySev(),
        MEDIUM: emptySev(),
        LOW: emptySev(),
      },
      byViolationType: [],
      byCamera: [],
      byDate: [],
      byHour: [],
      dailyRollupRows: [],
    };

    let weightedTotalMttrHours = 0;
    const sevMttrWeight: Record<string, { weighted: number; resolved: number }> = {
      CRITICAL: { weighted: 0, resolved: 0 },
      HIGH: { weighted: 0, resolved: 0 },
      MEDIUM: { weighted: 0, resolved: 0 },
      LOW: { weighted: 0, resolved: 0 },
    };
    const vtMap = new Map<string, { violationType: string; severity: string; count: number }>();
    const camMap = new Map<
      string,
      { cameraId: string; totalViolations: number; confirmedCount: number; falseAlarmCount: number; resolvedCount: number }
    >();
    const dateMap = new Map<
      string,
      { date: string; totalIncidents: number; trueViolations: number; falseAlarms: number; resolvedCount: number }
    >();
    const hourMap = new Map<string, { hour: number; severity: string; count: number }>();
    const rollupMap = new Map<
      string,
      {
        cameraId: string | null;
        violationType: string;
        severity: string;
        totalCount: number;
        confirmedCount: number;
        resolvedCount: number;
        falseAlarmCount: number;
      }
    >();

    for (const p of payloads) {
      merged.totalIncidents += Number(p.totalIncidents) || 0;
      merged.openIncidents += Number(p.openIncidents) || 0;
      const pResolved = Number(p.resolvedIncidents) || 0;
      merged.resolvedIncidents += pResolved;
      merged.trueViolations += Number(p.trueViolations) || 0;
      merged.falseAlarms += Number(p.falseAlarms) || 0;
      weightedTotalMttrHours += (Number(p.meanTimeToResolveHours) || 0) * pResolved;

      for (const lvl of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
        const s = p.severityBreakdown?.[lvl];
        if (!s) continue;
        const t = merged.severityBreakdown[lvl];
        const sRes = Number(s.resolved) || 0;
        t.count += Number(s.count) || 0;
        t.pending = (t.pending ?? 0) + (Number(s.pending) || 0);
        t.confirmed = (t.confirmed ?? 0) + (Number(s.confirmed) || 0);
        t.resolved += sRes;
        t.dismissed = (t.dismissed ?? 0) + (Number(s.dismissed) || 0);
        sevMttrWeight[lvl].weighted += (Number(s.actualMttrMinutes) || 0) * sRes;
        sevMttrWeight[lvl].resolved += sRes;
      }

      for (const v of p.byViolationType || []) {
        const key = `${v.violationType}|${v.severity}`;
        const cur = vtMap.get(key) || { violationType: v.violationType, severity: v.severity, count: 0 };
        cur.count += Number(v.count) || 0;
        vtMap.set(key, cur);
      }

      for (const c of p.byCamera || []) {
        const cur = camMap.get(c.cameraId) || {
          cameraId: c.cameraId,
          totalViolations: 0,
          confirmedCount: 0,
          falseAlarmCount: 0,
          resolvedCount: 0,
        };
        cur.totalViolations += Number(c.totalViolations) || 0;
        cur.confirmedCount += Number(c.confirmedCount) || 0;
        cur.falseAlarmCount += Number(c.falseAlarmCount) || 0;
        cur.resolvedCount += Number(c.resolvedCount) || 0;
        camMap.set(c.cameraId, cur);
      }

      for (const d of p.byDate || []) {
        const cur = dateMap.get(d.date) || {
          date: d.date,
          totalIncidents: 0,
          trueViolations: 0,
          falseAlarms: 0,
          resolvedCount: 0,
        };
        cur.totalIncidents += Number(d.totalIncidents) || 0;
        cur.trueViolations += Number(d.trueViolations) || 0;
        cur.falseAlarms += Number(d.falseAlarms) || 0;
        cur.resolvedCount += Number(d.resolvedCount) || 0;
        dateMap.set(d.date, cur);
      }

      for (const h of p.byHour || []) {
        const key = `${h.hour}|${h.severity}`;
        const cur = hourMap.get(key) || { hour: h.hour, severity: h.severity, count: 0 };
        cur.count += Number(h.count) || 0;
        hourMap.set(key, cur);
      }

      for (const r of p.dailyRollupRows || []) {
        const key = `${r.cameraId ?? ""}|${r.violationType}|${r.severity}`;
        const cur = rollupMap.get(key) || {
          cameraId: r.cameraId,
          violationType: r.violationType,
          severity: r.severity,
          totalCount: 0,
          confirmedCount: 0,
          resolvedCount: 0,
          falseAlarmCount: 0,
        };
        cur.totalCount += Number(r.totalCount) || 0;
        cur.confirmedCount += Number(r.confirmedCount) || 0;
        cur.resolvedCount += Number(r.resolvedCount) || 0;
        cur.falseAlarmCount += Number(r.falseAlarmCount) || 0;
        rollupMap.set(key, cur);
      }
    }

    merged.meanTimeToResolveHours =
      merged.resolvedIncidents > 0
        ? Number((weightedTotalMttrHours / merged.resolvedIncidents).toFixed(2))
        : 0;
    for (const lvl of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
      merged.severityBreakdown[lvl].actualMttrMinutes =
        sevMttrWeight[lvl].resolved > 0
          ? Number((sevMttrWeight[lvl].weighted / sevMttrWeight[lvl].resolved).toFixed(1))
          : 0;
    }

    merged.byViolationType = Array.from(vtMap.values());
    merged.byCamera = Array.from(camMap.values());
    merged.byDate = Array.from(dateMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    merged.byHour = Array.from(hourMap.values());
    merged.dailyRollupRows = Array.from(rollupMap.values());
    return merged;
  }

  /**
   * Gọi endpoint tổng hợp phía server của Incident Service (/analytics-summary)
   * để lấy toàn bộ số liệu không bị cắt cụt ở ngưỡng phân trang 1.000 sự cố.
   */
  async fetchServerSideAnalyticsFromIncidentService(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<IncidentAnalyticsSummaryPayload | null> {
    if (!filter.siteId && Array.isArray(filter.siteIds) && filter.siteIds.length > 0) {
      if (filter.siteIds.length === 1) {
        return this.fetchServerSideAnalyticsFromIncidentService(
          { ...filter, siteId: filter.siteIds[0], siteIds: undefined },
          callOptions,
        );
      }
      const perSiteResults = await Promise.all(
        filter.siteIds.map((sid) =>
          this.fetchServerSideAnalyticsFromIncidentService(
            { ...filter, siteId: sid, siteIds: undefined },
            callOptions,
          ),
        ),
      );
      if (perSiteResults.some((item) => item === null)) {
        return null;
      }
      return this.mergeAnalyticsPayloads(
        perSiteResults as IncidentAnalyticsSummaryPayload[],
      );
    }

    try {
      const queryParams = new URLSearchParams();
      if (filter.siteId) queryParams.set("siteId", filter.siteId);
      if (filter.startDate) {
        queryParams.set(
          "fromDate",
          normalizeIncidentDateBoundary(filter.startDate, "start"),
        );
      }
      if (filter.endDate) {
        queryParams.set(
          "toDate",
          normalizeIncidentDateBoundary(filter.endDate, "end"),
        );
      }

      const headers: Record<string, string> = {};
      if (callOptions?.requestId) {
        headers["x-request-id"] = callOptions.requestId;
      }
      if (envConfig.gateway.internalSecret) {
        headers["x-gateway-secret"] = envConfig.gateway.internalSecret;
      }

      const hasInternalToken = Boolean(envConfig.internalService?.token?.trim());
      let endpointPath = "/api/v1/incidents/analytics-summary";
      if (callOptions?.authHeader) {
        headers["Authorization"] = callOptions.authHeader;
      } else if (hasInternalToken) {
        endpointPath = "/api/v1/incidents/internal/analytics-summary";
        headers["x-internal-service-token"] = envConfig.internalService.token;
      } else {
        return null;
      }

      const url = `${envConfig.incident.serviceUrl}${endpointPath}?${queryParams.toString()}`;
      const res = await fetchInternalService<any>(url, {
        headers,
        timeoutMs: 5000,
      });

      const payload = res.ok
        ? (res.data?.data ?? res.data)
        : null;
      if (
        payload &&
        typeof payload === "object" &&
        typeof payload.totalIncidents === "number"
      ) {
        return payload as IncidentAnalyticsSummaryPayload;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async resolveServerSideAnalytics(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<IncidentAnalyticsSummaryPayload | null> {
    if (typeof callOptions?.getServerSideAnalytics === "function") {
      return callOptions.getServerSideAnalytics();
    }
    return this.fetchServerSideAnalyticsFromIncidentService(filter, callOptions);
  }

  private async resolveRealtimeIncidents(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<any[] | null> {
    if (typeof callOptions?.getRealtimeIncidents === "function") {
      return callOptions.getRealtimeIncidents();
    }
    return this.fetchRealtimeIncidentsFromIncidentService(filter, callOptions);
  }

  private hasRealtimeCallCapability(callOptions?: ReportingCallOptions): boolean {
    return Boolean(
      callOptions?.authHeader ||
        typeof callOptions?.getRealtimeIncidents === "function" ||
        Object.prototype.hasOwnProperty.call(
          this,
          "fetchRealtimeIncidentsFromIncidentService",
        ),
    );
  }

  private resolvePartialRealtimePlan(
    filter: DashboardFilterDto,
    coverage: RollupCoverage,
  ): { shouldFetch: boolean; realtimeFilter: DashboardFilterDto } {
    const startDay = normalizeStatDateKey(filter.startDate);
    const endDay = normalizeStatDateKey(filter.endDate);
    const todayVn = formatVietnamDate(new Date(), "YYYY-MM-DD");

    if (!filter.siteId) {
      return { shouldFetch: true, realtimeFilter: filter };
    }

    if (startDay && endDay) {
      if (startDay > endDay) {
        return { shouldFetch: false, realtimeFilter: filter };
      }
      const missingDays = enumerateIsoDateRange(startDay, endDay).filter(
        (d) => !coverage.rolledUpDates.has(d),
      );
      if (missingDays.length === 0) {
        return { shouldFetch: false, realtimeFilter: filter };
      }
      return {
        shouldFetch: true,
        realtimeFilter: {
          ...filter,
          startDate: missingDays[0],
          endDate: missingDays[missingDays.length - 1],
        },
      };
    }

    if (startDay && !endDay) {
      if (startDay <= todayVn) {
        const missingDays = enumerateIsoDateRange(startDay, todayVn).filter(
          (d) => !coverage.rolledUpDates.has(d),
        );
        if (missingDays.length === 0) {
          return { shouldFetch: false, realtimeFilter: filter };
        }
        return {
          shouldFetch: true,
          realtimeFilter: {
            ...filter,
            startDate: missingDays[0],
          },
        };
      }
      return { shouldFetch: true, realtimeFilter: filter };
    }

    return { shouldFetch: true, realtimeFilter: filter };
  }

  private filterUnrolledRealtimeIncidents(
    incidents: any[],
    filter: DashboardFilterDto,
    coverage: RollupCoverage,
  ): any[] {
    const startDay = normalizeStatDateKey(filter.startDate);
    const endDay = normalizeStatDateKey(filter.endDate);

    return incidents.filter((inc) => {
      const incSiteId =
        typeof inc?.siteId === "string" ? inc.siteId.trim() : "";
      if (filter.siteId && incSiteId && incSiteId !== filter.siteId) {
        return false;
      }
      if (
        !filter.siteId &&
        filter.siteIds &&
        filter.siteIds.length > 0 &&
        incSiteId &&
        !filter.siteIds.includes(incSiteId)
      ) {
        return false;
      }

      const dateKey = getIncidentVietnamDateKey(inc);
      if (!dateKey) {
        return false;
      }

      if ((startDay && dateKey < startDay) || (endDay && dateKey > endDay)) {
        return false;
      }

      if (filter.siteId) {
        return !coverage.rolledUpDates.has(dateKey);
      }

      if (incSiteId && coverage.rolledUpSiteDates.size > 0) {
        return !coverage.rolledUpSiteDates.has(`${incSiteId}|${dateKey}`);
      }

      return !coverage.rolledUpDates.has(dateKey);
    });
  }

  private mapSeverityToSlaKey(
    severity: unknown,
  ): keyof SeverityBreakdownMapDto {
    const sev = String(severity || "NORMAL").toUpperCase();
    if (sev === "CRITICAL") return "CRITICAL";
    if (sev === "HIGH") return "HIGH";
    if (sev === "MEDIUM" || sev === "NORMAL") return "MEDIUM";
    return "LOW";
  }

  private computeResolutionMetrics(incidents: any[]): {
    actualMttrBySeverity: Record<keyof SeverityBreakdownMapDto, number>;
    meanTimeToResolveHours: number;
  } {
    const resolutionMinutesMap: Record<keyof SeverityBreakdownMapDto, number[]> = {
      CRITICAL: [],
      HIGH: [],
      MEDIUM: [],
      LOW: [],
    };

    for (const inc of incidents) {
      const outcome = classifyIncidentOutcome(inc);
      if (outcome !== "resolved") continue;

      const sev = String(inc.severity || "NORMAL").toUpperCase();
      let sevKey: keyof SeverityBreakdownMapDto = "LOW";
      if (sev === "CRITICAL") sevKey = "CRITICAL";
      else if (sev === "HIGH") sevKey = "HIGH";
      else if (sev === "MEDIUM" || sev === "NORMAL") sevKey = "MEDIUM";

      if (inc.detectedAt && (inc.resolvedAt || inc.updatedAt)) {
        const resolvedTime = new Date(inc.resolvedAt || inc.updatedAt).getTime();
        const detectedTime = new Date(inc.detectedAt).getTime();
        const diffMs = resolvedTime - detectedTime;
        if (Number.isFinite(diffMs) && diffMs >= 0) {
          resolutionMinutesMap[sevKey].push(diffMs / 60_000);
        }
      }
    }

    const actualMttrBySeverity: Record<keyof SeverityBreakdownMapDto, number> = {
      CRITICAL: 0,
      HIGH: 0,
      MEDIUM: 0,
      LOW: 0,
    };
    const allResolutionMinutes: number[] = [];

    for (const key of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
      const recorded = resolutionMinutesMap[key];
      if (recorded.length > 0) {
        actualMttrBySeverity[key] = Number(
          (recorded.reduce((a, b) => a + b, 0) / recorded.length).toFixed(1),
        );
        allResolutionMinutes.push(...recorded);
      }
    }

    const meanTimeToResolveHours =
      allResolutionMinutes.length > 0
        ? Number(
            (
              allResolutionMinutes.reduce((sum, mins) => sum + mins, 0) /
              allResolutionMinutes.length /
              60
            ).toFixed(2),
          )
        : 0;

    return { actualMttrBySeverity, meanTimeToResolveHours };
  }

  computeSummaryFromIncidentList(
    incidents: any[],
    filter: DashboardFilterDto,
  ): StatisticsSummaryDto {
    const totalIncidents = incidents.length;
    let openIncidents = 0;
    let resolvedIncidents = 0;
    let trueViolations = 0;
    let falseAlarms = 0;

    const severityBreakdown: SeverityBreakdownMapDto = {
      CRITICAL: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 15,
        actualMttrMinutes: 0,
      },
      HIGH: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 30,
        actualMttrMinutes: 0,
      },
      MEDIUM: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 60,
        actualMttrMinutes: 0,
      },
      LOW: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 120,
        actualMttrMinutes: 0,
      },
    };

    for (const inc of incidents) {
      const outcome = classifyIncidentOutcome(inc);
      if (outcome === "pending") {
        openIncidents++;
      } else if (outcome === "confirmed") {
        trueViolations++;
      } else if (outcome === "dismissed") {
        falseAlarms++;
      } else if (outcome === "resolved") {
        resolvedIncidents++;
        trueViolations++;
      }

      const sev = String(inc.severity || "NORMAL").toUpperCase();
      let sevKey: keyof SeverityBreakdownMapDto = "LOW";
      if (sev === "CRITICAL") sevKey = "CRITICAL";
      else if (sev === "HIGH") sevKey = "HIGH";
      else if (sev === "MEDIUM" || sev === "NORMAL") sevKey = "MEDIUM";
      else sevKey = "LOW";

      severityBreakdown[sevKey].count++;

      if (outcome === "pending") {
        severityBreakdown[sevKey].pending = (severityBreakdown[sevKey].pending ?? 0) + 1;
      } else if (outcome === "confirmed") {
        severityBreakdown[sevKey].confirmed = (severityBreakdown[sevKey].confirmed ?? 0) + 1;
      } else if (outcome === "resolved") {
        severityBreakdown[sevKey].resolved++;
      } else if (outcome === "dismissed") {
        severityBreakdown[sevKey].dismissed = (severityBreakdown[sevKey].dismissed ?? 0) + 1;
      }
    }

    const { actualMttrBySeverity, meanTimeToResolveHours } =
      this.computeResolutionMetrics(incidents);
    for (const key of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
      severityBreakdown[key].actualMttrMinutes = actualMttrBySeverity[key];
    }

    const reviewedCount = trueViolations + falseAlarms;
    const falseAlarmRate =
      reviewedCount > 0
        ? Number(((falseAlarms / reviewedCount) * 100).toFixed(2))
        : 0;

    const complianceRate =
      totalIncidents > 0
        ? Number(
            Math.max(
              0,
              100 - (trueViolations / totalIncidents) * 100,
            ).toFixed(2),
          )
        : 100;

    return {
      totalIncidents,
      openIncidents,
      resolvedIncidents,
      trueViolations,
      falseAlarms,
      falseAlarmRate,
      complianceRate,
      meanTimeToResolveHours,
      periodStart: filter.startDate,
      periodEnd: filter.endDate,
      severityBreakdown,
    };
  }

  computeTrendsFromIncidentList(
    incidents: any[],
    groupBy: string = STATISTIC_GROUP_BY.DAY,
  ): TrendItemDto[] {
    const groups = new Map<string, TrendItemDto>();

    for (const inc of incidents) {
      const rawDate = inc.detectedAt || inc.createdAt;
      if (!rawDate) continue;
      const d = new Date(rawDate);
      if (isNaN(d.getTime())) continue;

      const dayKey = formatVietnamDate(d, "YYYY-MM-DD");
      let key = dayKey;
      if (groupBy === STATISTIC_GROUP_BY.WEEK) {
        key = getIsoWeekString(new Date(`${dayKey}T12:00:00Z`));
      } else if (groupBy === STATISTIC_GROUP_BY.MONTH) {
        key = dayKey.slice(0, 7);
      }

      const existing = groups.get(key) || {
        date: key,
        totalIncidents: 0,
        trueViolations: 0,
        falseAlarms: 0,
        resolvedCount: 0,
      };

      const outcome = classifyIncidentOutcome(inc);
      existing.totalIncidents++;
      if (outcome === "confirmed") {
        existing.trueViolations++;
      } else if (outcome === "dismissed") {
        existing.falseAlarms++;
      } else if (outcome === "resolved") {
        existing.resolvedCount++;
        existing.trueViolations++;
      }

      groups.set(key, existing);
    }

    return Array.from(groups.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );
  }

  computeCameraRankingsFromIncidentList(
    incidents: any[],
    limit: number = 10,
  ): CameraStatDto[] {
    const cameraMap = new Map<
      string,
      {
        totalViolations: number;
        confirmedCount: number;
        falseAlarmCount: number;
        resolvedCount: number;
      }
    >();

    for (const inc of incidents) {
      const camId =
        typeof inc.cameraId === "string" ? inc.cameraId.trim() : "";
      if (!camId) continue;

      const item = cameraMap.get(camId) || {
        totalViolations: 0,
        confirmedCount: 0,
        falseAlarmCount: 0,
        resolvedCount: 0,
      };

      item.totalViolations++;
      const outcome = classifyIncidentOutcome(inc);
      if (outcome === "confirmed") {
        item.confirmedCount++;
      } else if (outcome === "dismissed") {
        item.falseAlarmCount++;
      } else if (outcome === "resolved") {
        item.resolvedCount++;
      }

      cameraMap.set(camId, item);
    }

    return Array.from(cameraMap.entries())
      .map(([cameraId, stats]) => ({
        cameraId,
        totalViolations: stats.totalViolations,
        confirmedCount: stats.confirmedCount,
        falseAlarmCount: stats.falseAlarmCount,
        resolvedCount: stats.resolvedCount,
      }))
      .sort((a, b) => b.totalViolations - a.totalViolations)
      .slice(0, limit);
  }

  computeViolationBreakdownFromIncidentList(
    incidents: any[],
  ): ViolationTypeStatDto[] {
    const breakdownMap = new Map<
      string,
      {
        count: number;
        severityBreakdown: {
          LOW: number;
          NORMAL: number;
          MEDIUM: number;
          HIGH: number;
          CRITICAL: number;
        };
      }
    >();

    let grandTotal = 0;

    for (const inc of incidents) {
      grandTotal++;
      const vType = inc.violationType || "UNKNOWN";
      const item = breakdownMap.get(vType) || {
        count: 0,
        severityBreakdown: {
          LOW: 0,
          NORMAL: 0,
          MEDIUM: 0,
          HIGH: 0,
          CRITICAL: 0,
        },
      };

      item.count++;
      const sev = String(inc.severity || "NORMAL").toUpperCase();
      if (Object.prototype.hasOwnProperty.call(item.severityBreakdown, sev)) {
        (item.severityBreakdown as any)[sev]++;
      }
      breakdownMap.set(vType, item);
    }

    return Array.from(breakdownMap.entries()).map(([violationType, data]) => ({
      violationType,
      count: data.count,
      percentage:
        grandTotal > 0
          ? Number(((data.count / grandTotal) * 100).toFixed(2))
          : 0,
      severityBreakdown: data.severityBreakdown,
    }));
  }

  async getIncidentSummary(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<StatisticsSummaryDto> {
    const where: any = {};
    if (filter.siteId) {
      where.siteId = filter.siteId;
    } else if (filter.siteIds && filter.siteIds.length > 0) {
      where.siteId = { in: filter.siteIds };
    }
    if (filter.startDate || filter.endDate) {
      where.statDate = {};
      if (filter.startDate) {
        where.statDate.gte = new Date(filter.startDate);
      }
      if (filter.endDate) {
        where.statDate.lte = new Date(filter.endDate);
      }
    }

    const rows = await this.prisma.incidentStatistic.findMany({
      where,
      take: 5000,
    });

    let totalIncidents = 0;
    let openIncidents = 0;
    let resolvedIncidents = 0;
    let falseAlarms = 0;
    let trueViolations = 0;

    for (const r of rows) {
      totalIncidents += r.totalIncidents;
      openIncidents += r.openIncidents;
      resolvedIncidents += r.resolvedIncidents;
      falseAlarms += r.falseAlarms;
      const maxNonFalse = Math.max(
        0,
        r.totalIncidents - r.openIncidents - r.falseAlarms,
      );
      trueViolations += Math.max(
        r.trueViolations,
        Math.min(r.resolvedIncidents, maxNonFalse),
      );
    }

    // Real-time Fallback nếu bảng incident_statistics chưa có dữ liệu tổng hợp
    if (rows.length === 0 || totalIncidents === 0) {
      if (this.shouldPreferServerSideAnalytics(callOptions)) {
        const analytics = await this.resolveServerSideAnalytics(
          filter,
          callOptions,
        );
        if (analytics && analytics.totalIncidents > 0) {
          const reviewed = analytics.trueViolations + analytics.falseAlarms;
          const falseAlarmRate =
            reviewed > 0
              ? Number(((analytics.falseAlarms / reviewed) * 100).toFixed(2))
              : 0;
          const complianceRate =
            analytics.totalIncidents > 0
              ? Number(
                  Math.max(
                    0,
                    100 -
                      (analytics.trueViolations / analytics.totalIncidents) * 100,
                  ).toFixed(2),
                )
              : 100;
          const sev = analytics.severityBreakdown || ({} as any);
          return {
            totalIncidents: analytics.totalIncidents,
            openIncidents: analytics.openIncidents,
            resolvedIncidents: analytics.resolvedIncidents,
            trueViolations: analytics.trueViolations,
            falseAlarms: analytics.falseAlarms,
            falseAlarmRate,
            complianceRate,
            meanTimeToResolveHours: analytics.meanTimeToResolveHours ?? 0,
            periodStart: filter.startDate,
            periodEnd: filter.endDate,
            severityBreakdown: {
              CRITICAL: {
                count: sev.CRITICAL?.count ?? 0,
                ...(typeof sev.CRITICAL?.pending === "number" ? { pending: sev.CRITICAL.pending } : {}),
                ...(typeof sev.CRITICAL?.confirmed === "number" ? { confirmed: sev.CRITICAL.confirmed } : {}),
                resolved: sev.CRITICAL?.resolved ?? 0,
                ...(typeof sev.CRITICAL?.dismissed === "number" ? { dismissed: sev.CRITICAL.dismissed } : {}),
                targetSlaMinutes: 15,
                actualMttrMinutes: sev.CRITICAL?.actualMttrMinutes ?? 0,
              },
              HIGH: {
                count: sev.HIGH?.count ?? 0,
                ...(typeof sev.HIGH?.pending === "number" ? { pending: sev.HIGH.pending } : {}),
                ...(typeof sev.HIGH?.confirmed === "number" ? { confirmed: sev.HIGH.confirmed } : {}),
                resolved: sev.HIGH?.resolved ?? 0,
                ...(typeof sev.HIGH?.dismissed === "number" ? { dismissed: sev.HIGH.dismissed } : {}),
                targetSlaMinutes: 30,
                actualMttrMinutes: sev.HIGH?.actualMttrMinutes ?? 0,
              },
              MEDIUM: {
                count: sev.MEDIUM?.count ?? 0,
                ...(typeof sev.MEDIUM?.pending === "number" ? { pending: sev.MEDIUM.pending } : {}),
                ...(typeof sev.MEDIUM?.confirmed === "number" ? { confirmed: sev.MEDIUM.confirmed } : {}),
                resolved: sev.MEDIUM?.resolved ?? 0,
                ...(typeof sev.MEDIUM?.dismissed === "number" ? { dismissed: sev.MEDIUM.dismissed } : {}),
                targetSlaMinutes: 60,
                actualMttrMinutes: sev.MEDIUM?.actualMttrMinutes ?? 0,
              },
              LOW: {
                count: sev.LOW?.count ?? 0,
                ...(typeof sev.LOW?.pending === "number" ? { pending: sev.LOW.pending } : {}),
                ...(typeof sev.LOW?.confirmed === "number" ? { confirmed: sev.LOW.confirmed } : {}),
                resolved: sev.LOW?.resolved ?? 0,
                ...(typeof sev.LOW?.dismissed === "number" ? { dismissed: sev.LOW.dismissed } : {}),
                targetSlaMinutes: 120,
                actualMttrMinutes: sev.LOW?.actualMttrMinutes ?? 0,
              },
            },
          };
        }
      }

      const realtimeIncidents = await this.resolveRealtimeIncidents(
        filter,
        callOptions,
      );
      if (realtimeIncidents && realtimeIncidents.length > 0) {
        return this.computeSummaryFromIncidentList(realtimeIncidents, filter);
      }
    }

    const incidentCoverage = buildRollupCoverage(
      rows,
      (r) => r.totalIncidents,
    );
    const partialPlan = this.resolvePartialRealtimePlan(
      filter,
      incidentCoverage,
    );

    let realtimeIncidents: any[] | null = null;
    let serverAnalyticsForMttr: IncidentAnalyticsSummaryPayload | null = null;
    if (this.hasRealtimeCallCapability(callOptions)) {
      if (partialPlan.shouldFetch) {
        try {
          realtimeIncidents = await this.resolveRealtimeIncidents(
            partialPlan.realtimeFilter,
            callOptions,
          );
        } catch {
          realtimeIncidents = null;
        }
      } else if (resolvedIncidents > 0) {
        if (this.shouldPreferServerSideAnalytics(callOptions)) {
          serverAnalyticsForMttr = await this.resolveServerSideAnalytics(
            filter,
            callOptions,
          );
        } else {
          try {
            realtimeIncidents = await this.resolveRealtimeIncidents(
              filter,
              callOptions,
            );
          } catch {
            // Giữ dữ liệu rollup an toàn nếu dịch vụ sự cố không phản hồi
            realtimeIncidents = null;
          }
        }
      }
    }

    if (
      partialPlan.shouldFetch &&
      realtimeIncidents &&
      realtimeIncidents.length > 0
    ) {
      const unrolledIncidents = this.filterUnrolledRealtimeIncidents(
        realtimeIncidents,
        filter,
        incidentCoverage,
      );
      for (const inc of unrolledIncidents) {
        totalIncidents++;
        const outcome = classifyIncidentOutcome(inc);
        if (outcome === "pending") {
          openIncidents++;
        } else if (outcome === "confirmed") {
          trueViolations++;
        } else if (outcome === "dismissed") {
          falseAlarms++;
        } else if (outcome === "resolved") {
          resolvedIncidents++;
          trueViolations++;
        }
      }
    }

    const reviewedCount = trueViolations + falseAlarms;
    const falseAlarmRate =
      reviewedCount > 0
        ? Number(((falseAlarms / reviewedCount) * 100).toFixed(2))
        : 0;

    // SEC-26: Loại bỏ hệ số phóng đại 1.5 ở mẫu số để đảm bảo tính tuyến tính chính xác của tỷ lệ tuân thủ (0% - 100%)
    const complianceRate =
      totalIncidents > 0
        ? Number(
            Math.max(
              0,
              100 - (trueViolations / totalIncidents) * 100,
            ).toFixed(2),
          )
        : 100;

    // SEC-25: Loại bỏ hằng số ảo 2.5h MTTR; tính toán MTTR thực tế từ thời gian giải quyết thực tế (hoặc 0 khi chưa theo dõi thời lượng)
    let meanTimeToResolveHours = 0;
    let resolvedMttrBySeverity: Record<keyof SeverityBreakdownMapDto, number> | null = null;
    if (resolvedIncidents > 0 && serverAnalyticsForMttr) {
      meanTimeToResolveHours = serverAnalyticsForMttr.meanTimeToResolveHours ?? 0;
      const sev = serverAnalyticsForMttr.severityBreakdown;
      if (sev) {
        resolvedMttrBySeverity = {
          CRITICAL: sev.CRITICAL?.actualMttrMinutes ?? 0,
          HIGH: sev.HIGH?.actualMttrMinutes ?? 0,
          MEDIUM: sev.MEDIUM?.actualMttrMinutes ?? 0,
          LOW: sev.LOW?.actualMttrMinutes ?? 0,
        };
      }
    } else if (
      resolvedIncidents > 0 &&
      realtimeIncidents &&
      realtimeIncidents.length > 0
    ) {
      const metrics = this.computeResolutionMetrics(realtimeIncidents);
      meanTimeToResolveHours = metrics.meanTimeToResolveHours;
      resolvedMttrBySeverity = metrics.actualMttrBySeverity;
    }

    const severityBreakdown: SeverityBreakdownMapDto = {
      CRITICAL: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 15,
        actualMttrMinutes: 0,
      },
      HIGH: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 30,
        actualMttrMinutes: 0,
      },
      MEDIUM: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 60,
        actualMttrMinutes: 0,
      },
      LOW: {
        count: 0,
        pending: 0,
        confirmed: 0,
        resolved: 0,
        dismissed: 0,
        targetSlaMinutes: 120,
        actualMttrMinutes: 0,
      },
    };

    let statRows: any[] = [];
    let statRowsTotal = 0;
    let hasFullReportStatStatusSplit = true;
    try {
      statRows = await this.prisma.reportStatistic.findMany({
        where,
        take: 5000,
      });

      hasFullReportStatStatusSplit = statRows.every(
        (s: any) =>
          typeof s.confirmedCount === "number" &&
          typeof s.falseAlarmCount === "number",
      );

      for (const s of statRows) {
        const sevKey = this.mapSeverityToSlaKey(s.severity);
        const sTotal = Number(s.totalCount) || 0;
        const sConfirmed = Number(s.confirmedCount) || 0;
        const sResolved = Number(s.resolvedCount) || 0;
        const sFalseAlarm = Number(s.falseAlarmCount) || 0;
        statRowsTotal += sTotal;
        severityBreakdown[sevKey].count += sTotal;
        severityBreakdown[sevKey].resolved += sResolved;
        if (hasFullReportStatStatusSplit) {
          severityBreakdown[sevKey].confirmed =
            (severityBreakdown[sevKey].confirmed ?? 0) + sConfirmed;
          severityBreakdown[sevKey].dismissed =
            (severityBreakdown[sevKey].dismissed ?? 0) + sFalseAlarm;
          severityBreakdown[sevKey].pending =
            (severityBreakdown[sevKey].pending ?? 0) +
            Math.max(0, sTotal - sConfirmed - sResolved - sFalseAlarm);
        }
      }
    } catch {
      // Bỏ qua lỗi truy vấn phụ nếu có
    }

    if (realtimeIncidents && realtimeIncidents.length > 0) {
      const reportStatCoverage = buildRollupCoverage(
        statRows,
        (s) => s.totalCount,
      );
      const hasReportStatDates = statRows.some(
        (s: any) => normalizeStatDateKey(s.statDate) !== null,
      );
      const effectiveSeverityCoverage =
        statRowsTotal > 0 && !hasReportStatDates
          ? incidentCoverage
          : reportStatCoverage;

      const unrolledForSeverity = this.filterUnrolledRealtimeIncidents(
        realtimeIncidents,
        filter,
        effectiveSeverityCoverage,
      );

      for (const inc of unrolledForSeverity) {
        const sevKey = this.mapSeverityToSlaKey(inc.severity);
        severityBreakdown[sevKey].count++;
        const outcome = classifyIncidentOutcome(inc);
        if (outcome === "resolved") {
          severityBreakdown[sevKey].resolved++;
        } else if (hasFullReportStatStatusSplit) {
          if (outcome === "pending") {
            severityBreakdown[sevKey].pending =
              (severityBreakdown[sevKey].pending ?? 0) + 1;
          } else if (outcome === "confirmed") {
            severityBreakdown[sevKey].confirmed =
              (severityBreakdown[sevKey].confirmed ?? 0) + 1;
          } else if (outcome === "dismissed") {
            severityBreakdown[sevKey].dismissed =
              (severityBreakdown[sevKey].dismissed ?? 0) + 1;
          }
        }
      }
    }

    if (!hasFullReportStatStatusSplit) {
      for (const key of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
        delete severityBreakdown[key].pending;
        delete severityBreakdown[key].confirmed;
        delete severityBreakdown[key].dismissed;
      }
    }

    if (resolvedMttrBySeverity) {
      for (const key of ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const) {
        severityBreakdown[key].actualMttrMinutes = resolvedMttrBySeverity[key];
      }
    }

    return {
      totalIncidents,
      openIncidents,
      resolvedIncidents,
      trueViolations,
      falseAlarms,
      falseAlarmRate,
      complianceRate,
      meanTimeToResolveHours,
      periodStart: filter.startDate,
      periodEnd: filter.endDate,
      severityBreakdown,
    };
  }

  /**
   * Thống kê rủi ro vi phạm theo 24 giờ và phân ca trực (Sáng 06:00-14:00, Chiều 14:00-22:00, Đêm 22:00-06:00)
   */
  async getHourlyRisk(
    filter: HourlyRiskFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<HourlyRiskResponseDto> {
    const today = formatVietnamDate(new Date(), "YYYY-MM-DD");
    const resolvedStartDate =
      filter.startDate || filter.date || filter.endDate || today;
    const resolvedEndDate =
      filter.endDate || filter.date || filter.startDate || today;

    const { startOfDay } = getVietnamDayRange(resolvedStartDate);
    const { endOfDay } = getVietnamDayRange(resolvedEndDate);

    const hourly: HourlyRiskItemDto[] = Array.from({ length: 24 }, (_, hour) => {
      const shift: "MORNING" | "AFTERNOON" | "NIGHT" =
        hour >= 6 && hour < 14
          ? "MORNING"
          : hour >= 14 && hour < 22
          ? "AFTERNOON"
          : "NIGHT";
      return {
        hour,
        label: `${String(hour).padStart(2, "0")}:00`,
        shift,
        count: 0,
        riskLevel: "LOW",
        severityBreakdown: {
          CRITICAL: 0,
          HIGH: 0,
          MEDIUM: 0,
          LOW: 0,
        },
      };
    });

    let populatedFromServerAnalytics = false;
    if (this.shouldPreferServerSideAnalytics(callOptions)) {
      const analyticsByHourRows: any[] = [];
      if (!filter.siteId && filter.siteIds && filter.siteIds.length > 0) {
        const analyticsList = await Promise.all(
          filter.siteIds.map((sid) =>
            this.fetchServerSideAnalyticsFromIncidentService(
              {
                siteId: sid,
                startDate: startOfDay.toISOString(),
                endDate: endOfDay.toISOString(),
              },
              callOptions,
            ),
          ),
        );
        for (const a of analyticsList) {
          if (a && Array.isArray(a.byHour)) {
            populatedFromServerAnalytics = true;
            analyticsByHourRows.push(...a.byHour);
          }
        }
      } else {
        const analytics = await this.fetchServerSideAnalyticsFromIncidentService(
          {
            siteId: filter.siteId,
            startDate: startOfDay.toISOString(),
            endDate: endOfDay.toISOString(),
          },
          callOptions,
        );
        if (analytics && Array.isArray(analytics.byHour)) {
          populatedFromServerAnalytics = true;
          analyticsByHourRows.push(...analytics.byHour);
        }
      }
      if (populatedFromServerAnalytics) {
        for (const hRow of analyticsByHourRows) {
          const hour = Number(hRow.hour);
          if (hour >= 0 && hour < 24) {
            const item = hourly[hour];
            const cnt = Number(hRow.count) || 0;
            item.count += cnt;
            const sev = String(hRow.severity || "NORMAL").toUpperCase();
            if (sev === "CRITICAL") item.severityBreakdown.CRITICAL += cnt;
            else if (sev === "HIGH") item.severityBreakdown.HIGH += cnt;
            else if (sev === "MEDIUM" || sev === "NORMAL") {
              item.severityBreakdown.MEDIUM += cnt;
            } else {
              item.severityBreakdown.LOW += cnt;
            }
          }
        }
      }
    }

    const realtimeIncidents = populatedFromServerAnalytics
      ? null
      : await this.resolveRealtimeIncidents(
          {
            siteId: filter.siteId,
            siteIds: filter.siteIds,
            startDate: startOfDay.toISOString(),
            endDate: endOfDay.toISOString(),
          },
          callOptions,
        );

    if (realtimeIncidents && Array.isArray(realtimeIncidents)) {
      for (const inc of realtimeIncidents) {
        const rawDate = inc.detectedAt || inc.createdAt;
        if (!rawDate) continue;
        const d = new Date(rawDate);
        if (isNaN(d.getTime())) continue;

        const hour = getVietnamHour(d);
        if (hour >= 0 && hour < 24) {
          const item = hourly[hour];
          item.count++;

          const sev = String(inc.severity || "NORMAL").toUpperCase();
          if (sev === "CRITICAL") item.severityBreakdown.CRITICAL++;
          else if (sev === "HIGH") item.severityBreakdown.HIGH++;
          else if (sev === "MEDIUM" || sev === "NORMAL") item.severityBreakdown.MEDIUM++;
          else item.severityBreakdown.LOW++;
        }
      }
    }

    // Xác định riskLevel từng giờ
    for (const item of hourly) {
      if (item.severityBreakdown.CRITICAL > 0) {
        item.riskLevel = "CRITICAL";
      } else if (item.severityBreakdown.HIGH > 0) {
        item.riskLevel = "HIGH";
      } else if (item.severityBreakdown.MEDIUM > 0 || item.count >= 3) {
        item.riskLevel = "MEDIUM";
      } else {
        item.riskLevel = "LOW";
      }
    }

    // Tổng hợp 3 ca trực
    const morningHours = hourly.filter((h) => h.shift === "MORNING");
    const afternoonHours = hourly.filter((h) => h.shift === "AFTERNOON");
    const nightHours = hourly.filter((h) => h.shift === "NIGHT");

    const aggregateShift = (
      name: string,
      timeRange: string,
      hours: HourlyRiskItemDto[],
    ): ShiftRiskSummaryDto => {
      const totalIncidents = hours.reduce((acc, h) => acc + h.count, 0);
      const criticalCount = hours.reduce((acc, h) => acc + h.severityBreakdown.CRITICAL, 0);
      const highCount = hours.reduce((acc, h) => acc + h.severityBreakdown.HIGH, 0);
      const mediumCount = hours.reduce((acc, h) => acc + h.severityBreakdown.MEDIUM, 0);
      const lowCount = hours.reduce((acc, h) => acc + h.severityBreakdown.LOW, 0);

      let riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" = "LOW";
      if (criticalCount > 0 || highCount >= 3) {
        riskLevel = "CRITICAL";
      } else if (highCount > 0 || mediumCount >= 3) {
        riskLevel = "HIGH";
      } else if (mediumCount > 0 || totalIncidents >= 2) {
        riskLevel = "MEDIUM";
      }

      return {
        name,
        timeRange,
        totalIncidents,
        criticalCount,
        highCount,
        mediumCount,
        lowCount,
        riskLevel,
      };
    };

    const shifts = {
      morning: aggregateShift("Ca Sáng", "06:00 - 14:00", morningHours),
      afternoon: aggregateShift("Ca Chiều", "14:00 - 22:00", afternoonHours),
      night: aggregateShift("Ca Đêm", "22:00 - 06:00", nightHours),
    };

    const totalIncidents = hourly.reduce((acc, h) => acc + h.count, 0);

    // Xác định giờ cao điểm (peakHour)
    let peakHour = 0;
    let maxHourCount = -1;
    for (const h of hourly) {
      if (h.count > maxHourCount) {
        maxHourCount = h.count;
        peakHour = h.hour;
      }
    }

    // Xác định ca cao điểm (peakShift)
    let peakShift: "MORNING" | "AFTERNOON" | "NIGHT" = "MORNING";
    const maxShiftCount = Math.max(
      shifts.morning.totalIncidents,
      shifts.afternoon.totalIncidents,
      shifts.night.totalIncidents,
    );
    if (maxShiftCount === shifts.afternoon.totalIncidents && shifts.afternoon.totalIncidents > shifts.morning.totalIncidents) {
      peakShift = "AFTERNOON";
    } else if (maxShiftCount === shifts.night.totalIncidents && shifts.night.totalIncidents > shifts.morning.totalIncidents) {
      peakShift = "NIGHT";
    }

    let overallRiskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" = "LOW";
    if (shifts.morning.riskLevel === "CRITICAL" || shifts.afternoon.riskLevel === "CRITICAL" || shifts.night.riskLevel === "CRITICAL") {
      overallRiskLevel = "CRITICAL";
    } else if (shifts.morning.riskLevel === "HIGH" || shifts.afternoon.riskLevel === "HIGH" || shifts.night.riskLevel === "HIGH") {
      overallRiskLevel = "HIGH";
    } else if (shifts.morning.riskLevel === "MEDIUM" || shifts.afternoon.riskLevel === "MEDIUM" || shifts.night.riskLevel === "MEDIUM") {
      overallRiskLevel = "MEDIUM";
    }

    return {
      date:
        resolvedStartDate === resolvedEndDate
          ? resolvedStartDate
          : `${resolvedStartDate}..${resolvedEndDate}`,
      startDate: resolvedStartDate,
      endDate: resolvedEndDate,
      siteId: filter.siteId,
      hourly,
      shifts,
      summary: {
        totalIncidents,
        peakHour,
        peakShift,
        riskLevel: overallRiskLevel,
      },
    };
  }

  // ── 2. Time-Series Trends ───────────────────────────────────────────────────

  async getIncidentTrends(
    filter: TrendsFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<TrendItemDto[]> {
    const where: any = {};
    if (filter.siteId) {
      where.siteId = filter.siteId;
    } else if (filter.siteIds && filter.siteIds.length > 0) {
      where.siteId = { in: filter.siteIds };
    }
    if (filter.startDate || filter.endDate) {
      where.statDate = {};
      if (filter.startDate) {
        where.statDate.gte = new Date(filter.startDate);
      }
      if (filter.endDate) {
        where.statDate.lte = new Date(filter.endDate);
      }
    }

    const rows = await this.prisma.incidentStatistic.findMany({
      where,
      orderBy: { statDate: "asc" },
      take: 5000,
    });

    const groupBy = filter.groupBy || STATISTIC_GROUP_BY.DAY;
    const groups = new Map<string, TrendItemDto>();
    let totalRolledUp = 0;

    for (const r of rows) {
      const d =
        r.statDate instanceof Date ? r.statDate : new Date(r.statDate);
      let key = d.toISOString().slice(0, 10);

      if (groupBy === STATISTIC_GROUP_BY.WEEK) {
        // SEC-37: Gom theo tuần ISO: YYYY-Www dùng thuật toán chuẩn ISO 8601
        key = getIsoWeekString(d);
      } else if (groupBy === STATISTIC_GROUP_BY.MONTH) {
        key = d.toISOString().slice(0, 7); // YYYY-MM
      }

      const existing = groups.get(key) || {
        date: key,
        totalIncidents: 0,
        trueViolations: 0,
        falseAlarms: 0,
        resolvedCount: 0,
      };

      const maxNonFalse = Math.max(
        0,
        r.totalIncidents - r.openIncidents - r.falseAlarms,
      );
      existing.totalIncidents += r.totalIncidents;
      existing.trueViolations += Math.max(
        r.trueViolations,
        Math.min(r.resolvedIncidents, maxNonFalse),
      );
      existing.falseAlarms += r.falseAlarms;
      existing.resolvedCount += r.resolvedIncidents;
      totalRolledUp += r.totalIncidents;
      groups.set(key, existing);
    }

    if (rows.length === 0 || totalRolledUp === 0) {
      if (this.shouldPreferServerSideAnalytics(callOptions)) {
        const analytics = await this.resolveServerSideAnalytics(
          filter,
          callOptions,
        );
        if (analytics && Array.isArray(analytics.byDate) && analytics.byDate.length > 0) {
          const serverGroups = new Map<string, TrendItemDto>();
          for (const dRow of analytics.byDate) {
            const parsedDate = new Date(`${dRow.date}T00:00:00.000Z`);
            let key = dRow.date;
            if (groupBy === STATISTIC_GROUP_BY.WEEK && !Number.isNaN(parsedDate.getTime())) {
              key = getIsoWeekString(parsedDate);
            } else if (groupBy === STATISTIC_GROUP_BY.MONTH) {
              key = dRow.date.slice(0, 7);
            }
            const cur = serverGroups.get(key) || {
              date: key,
              totalIncidents: 0,
              trueViolations: 0,
              falseAlarms: 0,
              resolvedCount: 0,
            };
            cur.totalIncidents += Number(dRow.totalIncidents) || 0;
            cur.trueViolations += Number(dRow.trueViolations) || 0;
            cur.falseAlarms += Number(dRow.falseAlarms) || 0;
            cur.resolvedCount += Number(dRow.resolvedCount) || 0;
            serverGroups.set(key, cur);
          }
          return Array.from(serverGroups.values()).sort((a, b) =>
            a.date.localeCompare(b.date),
          );
        }
      }

      const realtimeIncidents = await this.resolveRealtimeIncidents(
        filter,
        callOptions,
      );
      if (realtimeIncidents && realtimeIncidents.length > 0) {
        return this.computeTrendsFromIncidentList(realtimeIncidents, groupBy);
      }
    }

    const incidentCoverage = buildRollupCoverage(
      rows,
      (r) => r.totalIncidents,
    );
    const partialPlan = this.resolvePartialRealtimePlan(
      filter,
      incidentCoverage,
    );

    if (partialPlan.shouldFetch && this.hasRealtimeCallCapability(callOptions)) {
      let realtimeIncidents: any[] | null = null;
      try {
        realtimeIncidents = await this.resolveRealtimeIncidents(
          partialPlan.realtimeFilter,
          callOptions,
        );
      } catch {
        realtimeIncidents = null;
      }

      if (realtimeIncidents && realtimeIncidents.length > 0) {
        const unrolledIncidents = this.filterUnrolledRealtimeIncidents(
          realtimeIncidents,
          filter,
          incidentCoverage,
        );
        if (unrolledIncidents.length > 0) {
          const realtimeTrends = this.computeTrendsFromIncidentList(
            unrolledIncidents,
            groupBy,
          );
          for (const rt of realtimeTrends) {
            const existing = groups.get(rt.date) || {
              date: rt.date,
              totalIncidents: 0,
              trueViolations: 0,
              falseAlarms: 0,
              resolvedCount: 0,
            };
            existing.totalIncidents += rt.totalIncidents;
            existing.trueViolations += rt.trueViolations;
            existing.falseAlarms += rt.falseAlarms;
            existing.resolvedCount += rt.resolvedCount;
            groups.set(rt.date, existing);
          }
        }
      }
    }

    return Array.from(groups.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    );
  }

  // ── 3. Violation Type & Severity Breakdown ──────────────────────────────────

  async getViolationBreakdown(
    filter: DashboardFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<ViolationTypeStatDto[]> {
    const where: any = {};
    if (filter.siteId) {
      where.siteId = filter.siteId;
    } else if (filter.siteIds && filter.siteIds.length > 0) {
      where.siteId = { in: filter.siteIds };
    }
    if (filter.startDate || filter.endDate) {
      where.statDate = {};
      if (filter.startDate) {
        where.statDate.gte = new Date(filter.startDate);
      }
      if (filter.endDate) {
        where.statDate.lte = new Date(filter.endDate);
      }
    }

    const rows = await this.prisma.reportStatistic.findMany({
      where,
      take: 5000,
    });

    const breakdownMap = new Map<
      string,
      {
        count: number;
        severityBreakdown: {
          LOW: number;
          NORMAL: number;
          MEDIUM: number;
          HIGH: number;
          CRITICAL: number;
        };
      }
    >();

    let grandTotal = 0;

    for (const r of rows) {
      grandTotal += r.totalCount;
      const vType = r.violationType;
      const item = breakdownMap.get(vType) || {
        count: 0,
        severityBreakdown: {
          LOW: 0,
          NORMAL: 0,
          MEDIUM: 0,
          HIGH: 0,
          CRITICAL: 0,
        },
      };

      item.count += r.totalCount;
      const sev = r.severity.toUpperCase();
      if (Object.prototype.hasOwnProperty.call(item.severityBreakdown, sev)) {
        (item.severityBreakdown as any)[sev] += r.totalCount;
      }
      breakdownMap.set(vType, item);
    }

    // Real-time Fallback nếu bảng report_statistics rỗng (chưa chạy cronjob hôm nay)
    // Query realtime từ incident-service để biểu đồ Donut vi phạm không bị rỗng
    if (rows.length === 0 || grandTotal === 0) {
      if (this.shouldPreferServerSideAnalytics(callOptions)) {
        const analytics = await this.resolveServerSideAnalytics(
          filter,
          callOptions,
        );
        if (analytics && Array.isArray(analytics.byViolationType) && analytics.totalIncidents > 0) {
          const map = new Map<
            string,
            {
              count: number;
              severityBreakdown: {
                LOW: number;
                NORMAL: number;
                MEDIUM: number;
                HIGH: number;
                CRITICAL: number;
              };
            }
          >();
          let total = 0;
          for (const vr of analytics.byViolationType) {
            const cnt = Number(vr.count) || 0;
            total += cnt;
            const entry = map.get(vr.violationType) || {
              count: 0,
              severityBreakdown: { LOW: 0, NORMAL: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 },
            };
            entry.count += cnt;
            const sev = String(vr.severity || "NORMAL").toUpperCase();
            if (Object.prototype.hasOwnProperty.call(entry.severityBreakdown, sev)) {
              (entry.severityBreakdown as any)[sev] += cnt;
            }
            map.set(vr.violationType, entry);
          }
          return Array.from(map.entries()).map(([violationType, data]) => ({
            violationType,
            count: data.count,
            percentage:
              total > 0 ? Number(((data.count / total) * 100).toFixed(2)) : 0,
            severityBreakdown: data.severityBreakdown,
          }));
        }
      }

      const realtimeIncidents = await this.resolveRealtimeIncidents(
        filter,
        callOptions,
      );
      if (realtimeIncidents && realtimeIncidents.length > 0) {
        return this.computeViolationBreakdownFromIncidentList(realtimeIncidents);
      }
    }

    const reportCoverage = buildRollupCoverage(rows, (r) => r.totalCount);
    const partialPlan = this.resolvePartialRealtimePlan(filter, reportCoverage);

    if (partialPlan.shouldFetch && this.hasRealtimeCallCapability(callOptions)) {
      let realtimeIncidents: any[] | null = null;
      try {
        realtimeIncidents = await this.resolveRealtimeIncidents(
          partialPlan.realtimeFilter,
          callOptions,
        );
      } catch {
        realtimeIncidents = null;
      }

      if (realtimeIncidents && realtimeIncidents.length > 0) {
        const unrolledIncidents = this.filterUnrolledRealtimeIncidents(
          realtimeIncidents,
          filter,
          reportCoverage,
        );
        for (const inc of unrolledIncidents) {
          grandTotal++;
          const vType = inc.violationType || "UNKNOWN";
          const item = breakdownMap.get(vType) || {
            count: 0,
            severityBreakdown: {
              LOW: 0,
              NORMAL: 0,
              MEDIUM: 0,
              HIGH: 0,
              CRITICAL: 0,
            },
          };

          item.count++;
          const sev = String(inc.severity || "NORMAL").toUpperCase();
          if (Object.prototype.hasOwnProperty.call(item.severityBreakdown, sev)) {
            (item.severityBreakdown as any)[sev]++;
          }
          breakdownMap.set(vType, item);
        }
      }
    }

    return Array.from(breakdownMap.entries()).map(([violationType, data]) => ({
      violationType,
      count: data.count,
      percentage:
        grandTotal > 0
          ? Number(((data.count / grandTotal) * 100).toFixed(2))
          : 0,
      severityBreakdown: data.severityBreakdown,
    }));
  }

  // ── 4. Camera Violation Rankings ───────────────────────────────────────────

  async getCameraRankings(
    filter: CameraStatsFilterDto,
    callOptions?: ReportingCallOptions,
  ): Promise<CameraStatDto[]> {
    const where: any = {
      cameraId: { not: null },
    };
    if (filter.siteId) {
      where.siteId = filter.siteId;
    } else if (filter.siteIds && filter.siteIds.length > 0) {
      where.siteId = { in: filter.siteIds };
    }
    if (filter.startDate || filter.endDate) {
      where.statDate = {};
      if (filter.startDate) {
        where.statDate.gte = new Date(filter.startDate);
      }
      if (filter.endDate) {
        where.statDate.lte = new Date(filter.endDate);
      }
    }

    const rows = await this.prisma.reportStatistic.findMany({
      where,
      take: 5000,
    });

    const cameraMap = new Map<
      string,
      {
        totalViolations: number;
        confirmedCount: number;
        falseAlarmCount: number;
        resolvedCount: number;
      }
    >();

    let totalCameraViolations = 0;

    for (const r of rows) {
      if (!r.cameraId) continue;
      const camId = r.cameraId;
      const item = cameraMap.get(camId) || {
        totalViolations: 0,
        confirmedCount: 0,
        falseAlarmCount: 0,
        resolvedCount: 0,
      };

      item.totalViolations += r.totalCount;
      totalCameraViolations += r.totalCount;
      item.confirmedCount += r.confirmedCount;
      // RPT-P1-01: Đọc trực tiếp falseAlarmCount đã được lưu chính xác từ schema ReportStatistic
      item.falseAlarmCount += r.falseAlarmCount ?? 0;
      item.resolvedCount += r.resolvedCount;
      cameraMap.set(camId, item);
    }

    const limit = filter.limit || 10;

    if (rows.length === 0 || cameraMap.size === 0 || totalCameraViolations === 0) {
      if (this.shouldPreferServerSideAnalytics(callOptions)) {
        const analytics = await this.resolveServerSideAnalytics(
          filter,
          callOptions,
        );
        if (analytics && Array.isArray(analytics.byCamera) && analytics.byCamera.length > 0) {
          return analytics.byCamera
            .map((c) => ({
              cameraId: c.cameraId,
              totalViolations: Number(c.totalViolations) || 0,
              confirmedCount: Number(c.confirmedCount) || 0,
              falseAlarmCount: Number(c.falseAlarmCount) || 0,
              resolvedCount: Number(c.resolvedCount) || 0,
            }))
            .sort((a, b) => b.totalViolations - a.totalViolations)
            .slice(0, limit);
        }
      }

      const realtimeIncidents = await this.resolveRealtimeIncidents(
        filter,
        callOptions,
      );
      if (realtimeIncidents && realtimeIncidents.length > 0) {
        return this.computeCameraRankingsFromIncidentList(
          realtimeIncidents,
          limit,
        );
      }
    }

    const cameraCoverage = buildRollupCoverage(rows, (r) => r.totalCount);
    const partialPlan = this.resolvePartialRealtimePlan(filter, cameraCoverage);

    if (partialPlan.shouldFetch && this.hasRealtimeCallCapability(callOptions)) {
      let realtimeIncidents: any[] | null = null;
      try {
        realtimeIncidents = await this.resolveRealtimeIncidents(
          partialPlan.realtimeFilter,
          callOptions,
        );
      } catch {
        realtimeIncidents = null;
      }

      if (realtimeIncidents && realtimeIncidents.length > 0) {
        const unrolledIncidents = this.filterUnrolledRealtimeIncidents(
          realtimeIncidents,
          filter,
          cameraCoverage,
        );
        for (const inc of unrolledIncidents) {
          const camId =
            typeof inc.cameraId === "string" ? inc.cameraId.trim() : "";
          if (!camId) continue;

          const item = cameraMap.get(camId) || {
            totalViolations: 0,
            confirmedCount: 0,
            falseAlarmCount: 0,
            resolvedCount: 0,
          };

          item.totalViolations++;
          const outcome = classifyIncidentOutcome(inc);
          if (outcome === "confirmed") {
            item.confirmedCount++;
          } else if (outcome === "dismissed") {
            item.falseAlarmCount++;
          } else if (outcome === "resolved") {
            item.resolvedCount++;
          }

          cameraMap.set(camId, item);
        }
      }
    }

    const result = Array.from(cameraMap.entries())
      .map(([cameraId, stats]) => ({
        cameraId,
        totalViolations: stats.totalViolations,
        confirmedCount: stats.confirmedCount,
        falseAlarmCount: stats.falseAlarmCount,
        resolvedCount: stats.resolvedCount,
      }))
      .sort((a, b) => b.totalViolations - a.totalViolations);

    return result.slice(0, limit);
  }

  // ── 5. AI Performance Statistics & Telemetry ───────────────────────────────

  async findCameraIdsBySiteId(siteId: string): Promise<string[]> {
    const rows = await this.prisma.reportStatistic.findMany({
      where: {
        siteId,
        cameraId: { not: null },
      },
      distinct: ["cameraId"],
      select: { cameraId: true },
    });
    return rows
      .map((r: any) => r.cameraId)
      .filter((id: any): id is string => typeof id === "string" && id.trim().length > 0);
  }

  async getAiPerformanceStats(
    filter: AiPerformanceFilterDto,
  ): Promise<AiPerformanceStatDto[]> {
    const where: any = {};
    if (Array.isArray(filter.cameraIds)) {
      if (filter.cameraIds.length === 0) {
        return [];
      }
      if (filter.cameraId) {
        where.cameraId = filter.cameraIds.includes(filter.cameraId)
          ? filter.cameraId
          : { in: [] };
      } else {
        where.cameraId = { in: filter.cameraIds };
      }
    } else if (filter.cameraId) {
      where.cameraId = filter.cameraId;
    }
    if (filter.modelVersionId) {
      where.modelVersionId = filter.modelVersionId;
    } else if (filter.modelId) {
      where.modelVersion = { modelId: filter.modelId };
    }
    if (filter.startDate || filter.endDate) {
      where.statDate = {};
      if (filter.startDate) {
        where.statDate.gte = new Date(filter.startDate);
      }
      if (filter.endDate) {
        where.statDate.lte = new Date(filter.endDate);
      }
    }

    const rows = await this.prisma.aiPerformanceStatistic.findMany({
      where,
      orderBy: { statDate: "desc" },
      take: 5000,
    });

    return rows.map(serializeAiPerformance);
  }

  async recordAiPerformanceMetric(
    dto: RecordAiPerformanceDto,
  ): Promise<AiPerformanceStatDto> {
    if (
      !Number.isFinite(dto.fps) ||
      !Number.isFinite(dto.latencyMs) ||
      (dto.p95LatencyMs !== undefined &&
        (!Number.isFinite(dto.p95LatencyMs) || dto.p95LatencyMs < 0)) ||
      (dto.e2eAlertLatencyMs !== undefined &&
        (!Number.isFinite(dto.e2eAlertLatencyMs) || dto.e2eAlertLatencyMs < 0)) ||
      (dto.e2eAlertCount !== undefined &&
        (!Number.isFinite(dto.e2eAlertCount) || dto.e2eAlertCount <= 0))
    ) {
      throw new AppError(
        "Dữ liệu hiệu năng không hợp lệ (phải là số thực hữu hạn)",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    const statDateString =
      dto.statDate || formatVietnamDate(new Date(), "YYYY-MM-DD");
    const normalizedDate = new Date(statDateString);
    const frameCount = BigInt(dto.frameCount || 1);
    const incomingP95 =
      dto.p95LatencyMs !== undefined ? Number(dto.p95LatencyMs.toFixed(2)) : null;
    const incomingE2e =
      dto.e2eAlertLatencyMs !== undefined
        ? Number(dto.e2eAlertLatencyMs.toFixed(2))
        : null;
    const incomingP95Frames = incomingP95 !== null ? frameCount : 0n;
    const incomingE2eCount =
      incomingE2e !== null
        ? Math.max(1, Math.trunc(dto.e2eAlertCount ?? 1))
        : 0;

    // SEC-34: Xác thực sự tồn tại của modelVersionId trong cơ sở dữ liệu nếu được cung cấp
    if (dto.modelVersionId && this.prisma.aiModelVersion) {
      const version = await this.prisma.aiModelVersion.findUnique({
        where: { id: dto.modelVersionId },
      });
      if (!version) {
        throw new AppError(
          "AI Model Version not found",
          404,
          ERROR_CODE.AI_MODEL_VERSION_NOT_FOUND,
        );
      }
    }

    const applyWeightedUpdate = async (existing: any) => {
      const prevTotalFrames = BigInt(existing.totalFrames ?? 0);
      const newTotalFrames = prevTotalFrames + frameCount;
      const prevAvgFps = Number(existing.avgFps);
      const prevAvgLatency = Number(existing.avgLatencyMs);

      const updatedAvgFps = Number(
        (
          (prevAvgFps * Number(prevTotalFrames) +
            dto.fps * Number(frameCount)) /
          Number(newTotalFrames)
        ).toFixed(2),
      );
      const updatedAvgLatency = Number(
        (
          (prevAvgLatency * Number(prevTotalFrames) +
            dto.latencyMs * Number(frameCount)) /
          Number(newTotalFrames)
        ).toFixed(2),
      );

      // P95 weighted strictly by p95SampleFrames (not unmeasured frames)
      const prevP95Frames = BigInt(
        existing.p95SampleFrames ??
          (existing.p95LatencyMs !== null && existing.p95LatencyMs !== undefined
            ? prevTotalFrames
            : 0n),
      );
      const nextP95Frames = prevP95Frames + incomingP95Frames;
      let updatedP95LatencyMs: number | null =
        existing.p95LatencyMs !== null && existing.p95LatencyMs !== undefined
          ? Number(existing.p95LatencyMs)
          : null;
      if (incomingP95 !== null) {
        updatedP95LatencyMs =
          updatedP95LatencyMs !== null && prevP95Frames > 0n
            ? Number(
                (
                  (updatedP95LatencyMs * Number(prevP95Frames) +
                    incomingP95 * Number(incomingP95Frames)) /
                  Number(nextP95Frames)
                ).toFixed(2),
              )
            : Number(incomingP95.toFixed(2));
      }

      // E2E alert latency weighted strictly by discrete e2eAlertCount (never totalFrames)
      const prevE2eCount = Number(
        existing.e2eAlertCount ??
          (existing.e2eAlertLatencyMs !== null &&
          existing.e2eAlertLatencyMs !== undefined
            ? 1
            : 0),
      );
      const nextE2eCount = prevE2eCount + incomingE2eCount;
      let updatedE2eAlertLatencyMs: number | null =
        existing.e2eAlertLatencyMs !== null &&
        existing.e2eAlertLatencyMs !== undefined
          ? Number(existing.e2eAlertLatencyMs)
          : null;
      if (incomingE2e !== null) {
        updatedE2eAlertLatencyMs =
          updatedE2eAlertLatencyMs !== null && prevE2eCount > 0
            ? Number(
                (
                  (updatedE2eAlertLatencyMs * prevE2eCount +
                    incomingE2e * incomingE2eCount) /
                  nextE2eCount
                ).toFixed(2),
              )
            : Number(incomingE2e.toFixed(2));
      }

      const updatedMaxLatency = Math.max(
        existing.maxLatencyMs,
        Math.round(dto.latencyMs),
        dto.p95LatencyMs !== undefined ? Math.round(dto.p95LatencyMs) : 0,
      );

      if (
        !Number.isFinite(updatedAvgFps) ||
        !Number.isFinite(updatedAvgLatency) ||
        (updatedP95LatencyMs !== null && !Number.isFinite(updatedP95LatencyMs)) ||
        (updatedE2eAlertLatencyMs !== null &&
          !Number.isFinite(updatedE2eAlertLatencyMs))
      ) {
        throw new AppError(
          "Dữ liệu hiệu năng tính toán không hợp lệ (vượt quá giới hạn)",
          400,
          ERROR_CODE.VALIDATION_ERROR,
        );
      }

      const updated = await this.prisma.aiPerformanceStatistic.update({
        where: { id: existing.id },
        data: {
          avgFps: updatedAvgFps,
          avgLatencyMs: updatedAvgLatency,
          maxLatencyMs: updatedMaxLatency,
          p95LatencyMs: updatedP95LatencyMs,
          p95SampleFrames: nextP95Frames,
          e2eAlertLatencyMs: updatedE2eAlertLatencyMs,
          e2eAlertCount: nextE2eCount,
          totalFrames: newTotalFrames,
          modelVersionId: dto.modelVersionId ?? existing.modelVersionId,
        },
      });
      return serializeAiPerformance(updated);
    };

    const initialAvgFps = Number(dto.fps.toFixed(2));
    const initialAvgLatency = Number(dto.latencyMs.toFixed(2));
    const incomingMaxLatency = Math.max(
      Math.round(dto.latencyMs),
      dto.p95LatencyMs !== undefined ? Math.round(dto.p95LatencyMs) : 0,
    );
    const modelVersionId = dto.modelVersionId ?? null;

    if (
      Math.abs(initialAvgFps) >= 1e4 ||
      Math.abs(initialAvgLatency) >= 1e8 ||
      (incomingP95 !== null && Math.abs(incomingP95) >= 1e8) ||
      (incomingE2e !== null && Math.abs(incomingE2e) >= 1e8)
    ) {
      throw new AppError(
        "Dữ liệu hiệu năng tính toán không hợp lệ (vượt quá giới hạn)",
        400,
        ERROR_CODE.VALIDATION_ERROR,
      );
    }

    // Issue #7 #2: Atomic PostgreSQL UPSERT tránh lost-update khi nhiều batch telemetry ghi đồng thời cùng (cameraId, statDate)
    if (typeof (this.prisma as any).$queryRaw === "function") {
      try {
        const rows = await this.prisma.$queryRaw<any[]>`
          INSERT INTO "ai_performance_statistics" (
            "camera_id",
            "model_version_id",
            "stat_date",
            "avg_fps",
            "avg_latency_ms",
            "max_latency_ms",
            "p95_latency_ms",
            "p95_sample_frames",
            "e2e_alert_latency_ms",
            "e2e_alert_count",
            "total_frames",
            "updated_at"
          ) VALUES (
            ${dto.cameraId}::uuid,
            ${modelVersionId}::uuid,
            ${normalizedDate}::date,
            ${initialAvgFps}::numeric(6,2),
            ${initialAvgLatency}::numeric(10,2),
            ${incomingMaxLatency}::integer,
            ${incomingP95}::numeric(10,2),
            ${incomingP95Frames}::bigint,
            ${incomingE2e}::numeric(10,2),
            ${incomingE2eCount}::integer,
            ${frameCount}::bigint,
            CURRENT_TIMESTAMP
          )
          ON CONFLICT ("camera_id", "stat_date") DO UPDATE SET
            "avg_fps" = ROUND(
              (
                "ai_performance_statistics"."avg_fps"::numeric * "ai_performance_statistics"."total_frames"::numeric +
                ${dto.fps}::numeric * ${frameCount}::numeric
              ) / ("ai_performance_statistics"."total_frames" + ${frameCount}::bigint)::numeric,
              2
            ),
            "avg_latency_ms" = ROUND(
              (
                "ai_performance_statistics"."avg_latency_ms"::numeric * "ai_performance_statistics"."total_frames"::numeric +
                ${dto.latencyMs}::numeric * ${frameCount}::numeric
              ) / ("ai_performance_statistics"."total_frames" + ${frameCount}::bigint)::numeric,
              2
            ),
            "max_latency_ms" = GREATEST("ai_performance_statistics"."max_latency_ms", ${incomingMaxLatency}::integer),
            "p95_latency_ms" = CASE
              WHEN ${incomingP95}::numeric IS NULL THEN "ai_performance_statistics"."p95_latency_ms"
              WHEN "ai_performance_statistics"."p95_latency_ms" IS NULL THEN ROUND(${incomingP95}::numeric, 2)
              ELSE ROUND(
                (
                  "ai_performance_statistics"."p95_latency_ms"::numeric * (
                    CASE
                      WHEN "ai_performance_statistics"."p95_sample_frames" > 0 THEN "ai_performance_statistics"."p95_sample_frames"
                      ELSE "ai_performance_statistics"."total_frames"
                    END
                  )::numeric +
                  ${incomingP95}::numeric * ${incomingP95Frames}::numeric
                ) / (
                  CASE
                    WHEN "ai_performance_statistics"."p95_sample_frames" > 0 THEN "ai_performance_statistics"."p95_sample_frames"
                    ELSE "ai_performance_statistics"."total_frames"
                  END + ${incomingP95Frames}::bigint
                )::numeric,
                2
              )
            END,
            "p95_sample_frames" = (
              CASE
                WHEN "ai_performance_statistics"."p95_sample_frames" > 0 THEN "ai_performance_statistics"."p95_sample_frames"
                WHEN "ai_performance_statistics"."p95_latency_ms" IS NOT NULL THEN "ai_performance_statistics"."total_frames"
                ELSE 0::bigint
              END
            ) + ${incomingP95Frames}::bigint,
            "e2e_alert_latency_ms" = CASE
              WHEN ${incomingE2e}::numeric IS NULL THEN "ai_performance_statistics"."e2e_alert_latency_ms"
              WHEN "ai_performance_statistics"."e2e_alert_latency_ms" IS NULL THEN ROUND(${incomingE2e}::numeric, 2)
              ELSE ROUND(
                (
                  "ai_performance_statistics"."e2e_alert_latency_ms"::numeric * (
                    CASE
                      WHEN "ai_performance_statistics"."e2e_alert_count" > 0 THEN "ai_performance_statistics"."e2e_alert_count"
                      ELSE 1
                    END
                  )::numeric +
                  ${incomingE2e}::numeric * ${incomingE2eCount}::numeric
                ) / (
                  CASE
                    WHEN "ai_performance_statistics"."e2e_alert_count" > 0 THEN "ai_performance_statistics"."e2e_alert_count"
                    ELSE 1
                  END + ${incomingE2eCount}::integer
                )::numeric,
                2
              )
            END,
            "e2e_alert_count" = (
              CASE
                WHEN "ai_performance_statistics"."e2e_alert_count" > 0 THEN "ai_performance_statistics"."e2e_alert_count"
                WHEN "ai_performance_statistics"."e2e_alert_latency_ms" IS NOT NULL THEN 1
                ELSE 0
              END
            ) + ${incomingE2eCount}::integer,
            "total_frames" = "ai_performance_statistics"."total_frames" + ${frameCount}::bigint,
            "model_version_id" = COALESCE(${modelVersionId}::uuid, "ai_performance_statistics"."model_version_id"),
            "updated_at" = CURRENT_TIMESTAMP
          RETURNING
            "id",
            "camera_id" AS "cameraId",
            "model_version_id" AS "modelVersionId",
            "stat_date" AS "statDate",
            "avg_fps" AS "avgFps",
            "avg_latency_ms" AS "avgLatencyMs",
            "max_latency_ms" AS "maxLatencyMs",
            "p95_latency_ms" AS "p95LatencyMs",
            "e2e_alert_latency_ms" AS "e2eAlertLatencyMs",
            "e2e_alert_count" AS "e2eAlertCount",
            "total_frames" AS "totalFrames",
            "created_at" AS "createdAt",
            "updated_at" AS "updatedAt"
        `;
        if (Array.isArray(rows) && rows[0]) {
          return serializeAiPerformance(rows[0]);
        }
      } catch (error: any) {
        if (error instanceof AppError) {
          throw error;
        }
        if (
          error?.code === "P2003" ||
          error?.meta?.code === "23503" ||
          error?.message?.includes("foreign key constraint") ||
          error?.message?.includes("ai_performance_statistics_model_version_id_fkey")
        ) {
          throw new AppError(
            "AI Model Version not found",
            404,
            ERROR_CODE.AI_MODEL_VERSION_NOT_FOUND,
          );
        }
        if (
          error?.meta?.code === "22003" ||
          error?.message?.includes("numeric field overflow")
        ) {
          throw new AppError(
            "Dữ liệu hiệu năng tính toán không hợp lệ (vượt quá giới hạn)",
            400,
            ERROR_CODE.VALIDATION_ERROR,
          );
        }
        throw error;
      }
    }

    // Fallback cho unit test dùng mockPrisma không có $queryRaw
    // Tìm bản ghi hiện tại cho camera trong ngày theo unique compound key
    const existing = await this.prisma.aiPerformanceStatistic.findUnique({
      where: {
        cameraId_statDate: {
          cameraId: dto.cameraId,
          statDate: normalizedDate,
        },
      },
    });

    if (existing) {
      return applyWeightedUpdate(existing);
    }

    try {
      const created = await this.prisma.aiPerformanceStatistic.create({
        data: {
          cameraId: dto.cameraId,
          modelVersionId,
          statDate: normalizedDate,
          avgFps: initialAvgFps,
          avgLatencyMs: initialAvgLatency,
          maxLatencyMs: incomingMaxLatency,
          p95LatencyMs: incomingP95,
          p95SampleFrames: incomingP95Frames,
          e2eAlertLatencyMs: incomingE2e,
          e2eAlertCount: incomingE2eCount,
          totalFrames: frameCount,
        },
      });

      return serializeAiPerformance(created);
    } catch (error: any) {
      // SEC-34: Bắt lỗi khóa ngoại nếu modelVersionId không tồn tại hoặc bị xóa đồng thời
      if (
        error?.code === "P2003" ||
        error?.message?.includes("foreign key constraint") ||
        error?.message?.includes("ai_performance_statistics_model_version_id_fkey")
      ) {
        throw new AppError(
          "AI Model Version not found",
          404,
          ERROR_CODE.AI_MODEL_VERSION_NOT_FOUND,
        );
      }

      // Xử lý race condition khi 2 request gửi đồng thời (P2002 Unique constraint violation)
      if (
        error?.code === "P2002" ||
        error?.message?.includes("Unique constraint") ||
        error?.message?.includes("ai_performance_statistics_camera_id_stat_date_key")
      ) {
        const concurrentExisting =
          await this.prisma.aiPerformanceStatistic.findUnique({
            where: {
              cameraId_statDate: {
                cameraId: dto.cameraId,
                statDate: normalizedDate,
              },
            },
          });
        if (concurrentExisting) {
          return applyWeightedUpdate(concurrentExisting);
        }
      }
      throw error;
    }
  }

  // ── 6. Daily Rollup Aggregation ────────────────────────────────────────────

  async findIncidentStatistic(
    siteId: string,
    statDate: Date,
  ) {
    return this.prisma.incidentStatistic.findUnique({
      where: {
        siteId_statDate: {
          siteId,
          statDate,
        },
      },
    });
  }

  async upsertIncidentStatistic(
    data: {
      siteId: string;
      statDate: Date;
      totalIncidents: number;
      openIncidents: number;
      resolvedIncidents: number;
      falseAlarms: number;
      trueViolations: number;
    },
    prismaClient?: any,
  ) {
    const db = prismaClient || this.prisma;
    return db.incidentStatistic.upsert({
      where: {
        siteId_statDate: {
          siteId: data.siteId,
          statDate: data.statDate,
        },
      },
      update: {
        totalIncidents: data.totalIncidents,
        openIncidents: data.openIncidents,
        resolvedIncidents: data.resolvedIncidents,
        falseAlarms: data.falseAlarms,
        trueViolations: data.trueViolations,
      },
      create: {
        siteId: data.siteId,
        statDate: data.statDate,
        totalIncidents: data.totalIncidents,
        openIncidents: data.openIncidents,
        resolvedIncidents: data.resolvedIncidents,
        falseAlarms: data.falseAlarms,
        trueViolations: data.trueViolations,
      },
    });
  }

  async upsertReportStatistic(
    data: {
      siteId: string;
      cameraId?: string | null;
      violationType: string;
      severity: string;
      statDate: Date;
      totalCount: number;
      confirmedCount?: number;
      resolvedCount?: number;
      falseAlarmCount?: number;
      increment?: boolean;
    },
    prismaClient?: any,
  ) {
    const db = prismaClient || this.prisma;
    const confirmedDelta = data.confirmedCount ?? 0;
    const resolvedDelta = data.resolvedCount ?? 0;
    const falseAlarmDelta = data.falseAlarmCount ?? 0;

    const applyUpdate = async (existing: any) => {
      const hasNegativeDelta =
        data.totalCount < 0 ||
        confirmedDelta < 0 ||
        resolvedDelta < 0 ||
        falseAlarmDelta < 0;

      if (data.increment && !hasNegativeDelta) {
        return db.reportStatistic.update({
          where: { id: existing.id },
          data: {
            totalCount: { increment: data.totalCount },
            confirmedCount: { increment: confirmedDelta },
            resolvedCount: { increment: resolvedDelta },
            falseAlarmCount: { increment: falseAlarmDelta },
          },
        });
      }

      const nextConfirmed = data.increment
        ? Math.max(0, (existing.confirmedCount ?? 0) + confirmedDelta)
        : Math.max(0, confirmedDelta);
      const nextTotal = data.increment
        ? Math.max(0, (existing.totalCount ?? 0) + data.totalCount)
        : Math.max(0, data.totalCount);
      const nextResolved = data.increment
        ? Math.max(0, (existing.resolvedCount ?? 0) + resolvedDelta)
        : Math.max(0, resolvedDelta);
      const nextFalseAlarm = data.increment
        ? Math.max(0, (existing.falseAlarmCount ?? 0) + falseAlarmDelta)
        : Math.max(0, falseAlarmDelta);

      return db.reportStatistic.update({
        where: { id: existing.id },
        data: {
          totalCount: nextTotal,
          confirmedCount: nextConfirmed,
          resolvedCount: nextResolved,
          falseAlarmCount: nextFalseAlarm,
        },
      });
    };

    const existing = await db.reportStatistic.findFirst({
      where: {
        siteId: data.siteId,
        cameraId: data.cameraId ?? null,
        violationType: data.violationType,
        severity: data.severity,
        statDate: data.statDate,
      },
    });

    if (existing) {
      return applyUpdate(existing);
    }

    try {
      return await db.reportStatistic.create({
        data: {
          siteId: data.siteId,
          cameraId: data.cameraId ?? null,
          violationType: data.violationType,
          severity: data.severity,
          statDate: data.statDate,
          totalCount: Math.max(0, data.totalCount),
          confirmedCount: Math.max(0, confirmedDelta),
          resolvedCount: Math.max(0, resolvedDelta),
          falseAlarmCount: Math.max(0, falseAlarmDelta),
        },
      });
    } catch (err: any) {
      if (err?.code === "P2002" || err?.message?.includes("Unique constraint")) {
        const concurrent = await db.reportStatistic.findFirst({
          where: {
            siteId: data.siteId,
            cameraId: data.cameraId ?? null,
            violationType: data.violationType,
            severity: data.severity,
            statDate: data.statDate,
          },
        });
        if (concurrent) {
          return applyUpdate(concurrent);
        }
      }
      throw err;
    }
  }

  // ── 7. Report Templates ────────────────────────────────────────────────────

  async findReportTemplates(
    query: ListPaginationQueryDto = {},
  ): Promise<PaginatedResultDto<ReportTemplateDto>> {
    const { skip, take, page, limit } = calculatePaginationSkip(
      query.page,
      query.limit,
    );

    const [list, total] = await Promise.all([
      this.prisma.reportTemplate.findMany({
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      this.prisma.reportTemplate.count(),
    ]);

    return {
      data: list.map((t) => ({
        id: t.id,
        name: t.name,
        code: t.code,
        description: t.description,
        filePath: t.filePath,
        fileName: t.fileName,
        fileType: t.fileType,
        version: t.version,
        status: t.status,
        createdBy: t.createdBy,
        createdAt: t.createdAt.toISOString(),
        updatedAt: t.updatedAt.toISOString(),
      })),
      meta: formatPaginationMeta(page, limit, total),
    };
  }

  async findReportTemplateById(id: string): Promise<ReportTemplateDto | null> {
    const t = await this.prisma.reportTemplate.findUnique({
      where: { id },
    });
    if (!t) return null;
    return {
      id: t.id,
      name: t.name,
      code: t.code,
      description: t.description,
      filePath: t.filePath,
      fileName: t.fileName,
      fileType: t.fileType,
      version: t.version,
      status: t.status,
      createdBy: t.createdBy,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async findReportTemplateByCode(
    code: string,
  ): Promise<ReportTemplateDto | null> {
    const t = await this.prisma.reportTemplate.findUnique({
      where: { code },
    });
    if (!t) return null;
    return {
      id: t.id,
      name: t.name,
      code: t.code,
      description: t.description,
      filePath: t.filePath,
      fileName: t.fileName,
      fileType: t.fileType,
      version: t.version,
      status: t.status,
      createdBy: t.createdBy,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async createReportTemplate(
    dto: CreateReportTemplateDto,
    createdBy?: string,
  ): Promise<ReportTemplateDto> {
    const t = await this.prisma.reportTemplate.create({
      data: {
        name: dto.name,
        code: dto.code,
        description: dto.description ?? null,
        filePath: dto.filePath ?? null,
        fileName: dto.fileName ?? null,
        fileType: dto.fileType || "PDF",
        version: dto.version || "1.0.0",
        createdBy: createdBy ?? null,
      },
    });
    return {
      id: t.id,
      name: t.name,
      code: t.code,
      description: t.description,
      filePath: t.filePath,
      fileName: t.fileName,
      fileType: t.fileType,
      version: t.version,
      status: t.status,
      createdBy: t.createdBy,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async updateReportTemplate(
    id: string,
    dto: UpdateReportTemplateDto,
  ): Promise<ReportTemplateDto> {
    const data: Record<string, any> = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.description !== undefined) data.description = dto.description;
    if (dto.fileType !== undefined) data.fileType = dto.fileType;
    if (dto.version !== undefined) data.version = dto.version;
    if (dto.status !== undefined) data.status = dto.status;

    const t = await this.prisma.reportTemplate.update({
      where: { id },
      data,
    });
    return {
      id: t.id,
      name: t.name,
      code: t.code,
      description: t.description,
      filePath: t.filePath,
      fileName: t.fileName,
      fileType: t.fileType,
      version: t.version,
      status: t.status,
      createdBy: t.createdBy,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async deleteReportTemplate(id: string): Promise<void> {
    try {
      await this.prisma.reportTemplate.delete({
        where: { id },
      });
    } catch (err: any) {
      // SEC-08: Chặn xóa mẫu báo cáo khi đã có lịch sử xuất báo cáo pháp lý (onDelete: Restrict)
      if (
        err?.code === "P2003" ||
        err?.message?.includes("foreign key constraint") ||
        err?.message?.includes("report_generations_template_id_fkey")
      ) {
        throw new AppError(
          "Không thể xóa mẫu báo cáo đã có lịch sử xuất báo cáo pháp lý. Vui lòng chuyển trạng thái sang INACTIVE",
          400,
          ERROR_CODE.VALIDATION_ERROR,
        );
      }
      throw err;
    }
  }

  // ── 8. Report Generations ──────────────────────────────────────────────────

  private serializeReportGeneration(gen: any): ReportGenerationDto {
    return {
      id: gen.id,
      templateId: gen.templateId,
      siteId: gen.siteId ?? null,
      reportType: gen.reportType,
      periodStart:
        gen.periodStart instanceof Date
          ? gen.periodStart.toISOString().slice(0, 10)
          : String(gen.periodStart).slice(0, 10),
      periodEnd:
        gen.periodEnd instanceof Date
          ? gen.periodEnd.toISOString().slice(0, 10)
          : String(gen.periodEnd).slice(0, 10),
      generatedBy: gen.generatedBy,
      status: gen.status,
      filePath: undefined, // SEC-12: Không để lộ đường dẫn tệp tin nội bộ ra API công khai
      fileName: gen.fileName,
      hasSnapshot: Boolean(gen.snapshotData),
      errorMessage: gen.errorMessage,
      generatedAt:
        gen.generatedAt instanceof Date
          ? gen.generatedAt.toISOString()
          : String(gen.generatedAt),
      createdAt:
        gen.createdAt instanceof Date
          ? gen.createdAt.toISOString()
          : String(gen.createdAt),
      template: gen.template
        ? {
            id: gen.template.id,
            name: gen.template.name,
            code: gen.template.code,
            fileType: gen.template.fileType,
            version: gen.template.version,
            status: gen.template.status,
            createdAt:
              gen.template.createdAt instanceof Date
                ? gen.template.createdAt.toISOString()
                : String(gen.template.createdAt),
            updatedAt:
              gen.template.updatedAt instanceof Date
                ? gen.template.updatedAt.toISOString()
                : String(gen.template.updatedAt),
          }
        : undefined,
    };
  }

  async createReportGeneration(
    dto: GenerateReportDto,
    generatedBy: string,
    fileType?: string,
    snapshotData?: AggregatedReportDataDto,
  ): Promise<ReportGenerationDto> {
    let resolvedFileType = fileType;
    if (!resolvedFileType) {
      const tmpl = await this.prisma.reportTemplate.findUnique({
        where: { id: dto.templateId },
        select: { fileType: true },
      });
      resolvedFileType = tmpl?.fileType;
    }

    // SEC-35: Xác định phần mở rộng tệp tin theo đúng định dạng template (EXCEL -> xlsx, CSV -> csv, JSON -> json, PDF -> pdf)
    const normalizedType = (resolvedFileType || "PDF").toUpperCase();
    const ext =
      normalizedType === "EXCEL"
        ? "xlsx"
        : normalizedType === "CSV"
          ? "csv"
          : normalizedType === "JSON"
            ? "json"
            : "pdf";

    const timestamp = Date.now();
    const safeSiteSeg = dto.siteId || "all-sites";
    const fileName = `report_${dto.reportType.toLowerCase()}_${timestamp}.${ext}`;
    const filePath = `reports/${safeSiteSeg}/${timestamp}.${ext}`;

    const gen = await this.prisma.reportGeneration.create({
      data: {
        templateId: dto.templateId,
        siteId: dto.siteId ?? null,
        reportType: dto.reportType,
        periodStart: new Date(dto.periodStart),
        periodEnd: new Date(dto.periodEnd),
        generatedBy,
        status: REPORT_STATUS.COMPLETED,
        fileName,
        filePath,
        ...(snapshotData ? { snapshotData: snapshotData as any } : {}),
      },
      include: {
        template: true,
      },
    });

    return this.serializeReportGeneration(gen);
  }

  async updateReportGenerationSnapshot(
    id: string,
    snapshotData: AggregatedReportDataDto,
  ): Promise<void> {
    await this.prisma.reportGeneration.update({
      where: { id },
      data: { snapshotData: snapshotData as any },
    });
  }

  async findReportGenerationSnapshotById(
    id: string,
  ): Promise<AggregatedReportDataDto | null> {
    const row = await (this.prisma.reportGeneration as any).findUnique({
      where: { id },
      select: { snapshotData: true },
    });
    if (!row?.snapshotData || typeof row.snapshotData !== "object") {
      return null;
    }
    return row.snapshotData as AggregatedReportDataDto;
  }

  async findReportGenerationById(
    id: string,
  ): Promise<ReportGenerationDto | null> {
    const gen = await this.prisma.reportGeneration.findUnique({
      where: { id },
      include: { template: true },
    });
    if (!gen) return null;
    return this.serializeReportGeneration(gen);
  }

  async findReportGenerations(
    query: ReportHistoryQueryDto,
  ): Promise<PaginatedResultDto<ReportGenerationDto>> {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const { skip, take, page: safePage, limit: safeLimit } =
      calculatePaginationSkip(page, limit);

    const where: any = {};
    if (query.siteId) {
      where.siteId = query.siteId;
    } else if (Array.isArray(query.siteIds) && query.siteIds.length > 0) {
      where.siteId = { in: query.siteIds };
    }
    if (query.reportType) {
      where.reportType = query.reportType;
    }
    if (query.status) {
      where.status = query.status;
    }

    const [total, items] = await Promise.all([
      this.prisma.reportGeneration.count({ where }),
      this.prisma.reportGeneration.findMany({
        where,
        skip,
        take,
        orderBy: { generatedAt: "desc" },
        select: {
          id: true,
          templateId: true,
          siteId: true,
          reportType: true,
          periodStart: true,
          periodEnd: true,
          generatedBy: true,
          status: true,
          fileName: true,
          errorMessage: true,
          generatedAt: true,
          createdAt: true,
          template: true,
        },
      }),
    ]);

    return {
      data: (items as any[]).map((gen) => this.serializeReportGeneration(gen)),
      meta: formatPaginationMeta(safePage, safeLimit, total),
    };
  }

  async findReportHistoryCounts(
    query: ReportHistoryCountsQueryDto,
  ): Promise<ReportHistoryCountsDto> {
    const where: any = {};
    if (query.siteId) {
      where.siteId = query.siteId;
    } else if (Array.isArray(query.siteIds) && query.siteIds.length > 0) {
      where.siteId = { in: query.siteIds };
    }

    const [typeGroups, statusGroups] = await Promise.all([
      (this.prisma.reportGeneration as any).groupBy({
        by: ["reportType"],
        where,
        _count: { _all: true },
      }),
      (this.prisma.reportGeneration as any).groupBy({
        by: ["status"],
        where,
        _count: { _all: true },
      }),
    ]);

    const byType = {
      [REPORT_TYPE.DAILY]: 0,
      [REPORT_TYPE.WEEKLY]: 0,
      [REPORT_TYPE.MONTHLY]: 0,
      [REPORT_TYPE.VIOLATION_SUMMARY]: 0,
      [REPORT_TYPE.AI_PERFORMANCE]: 0,
    };
    let total = 0;
    for (const g of typeGroups as any[]) {
      const count = Number(g?._count?._all ?? 0);
      total += count;
      if (g?.reportType && g.reportType in byType) {
        (byType as any)[g.reportType] = count;
      }
    }

    const byStatus = {
      [REPORT_STATUS.COMPLETED]: 0,
      [REPORT_STATUS.PROCESSING]: 0,
      [REPORT_STATUS.PENDING]: 0,
      [REPORT_STATUS.FAILED]: 0,
    };
    for (const g of statusGroups as any[]) {
      const count = Number(g?._count?._all ?? 0);
      if (g?.status && g.status in byStatus) {
        (byStatus as any)[g.status] = count;
      }
    }

    return { total, byType, byStatus };
  }

  // ── 9. AI Models & Versions ────────────────────────────────────────────────

  async findAiModels(
    query: ListPaginationQueryDto = {},
  ): Promise<PaginatedResultDto<AiModelDto>> {
    const { skip, take, page, limit } = calculatePaginationSkip(
      query.page,
      query.limit,
    );

    const [models, total] = await Promise.all([
      this.prisma.aiModel.findMany({
        include: {
          versions: {
            orderBy: { createdAt: "desc" },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      this.prisma.aiModel.count(),
    ]);

    return {
      data: models.map((m) => ({
        id: m.id,
        name: m.name,
        code: m.code,
        modelType: m.modelType,
        description: m.description,
        status: m.status,
        createdAt: m.createdAt.toISOString(),
        updatedAt: m.updatedAt.toISOString(),
        versions: m.versions.map((v) => ({
          id: v.id,
          modelId: v.modelId,
          version: v.version,
          modelPath: v.modelPath,
          framework: v.framework,
          inputSize: v.inputSize,
          status: v.status,
          metrics: v.metrics as any,
          capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
          deployedAt: v.deployedAt?.toISOString() ?? null,
          createdAt: v.createdAt.toISOString(),
        })),
      })),
      meta: formatPaginationMeta(page, limit, total),
    };
  }

  async findAiModelById(id: string): Promise<AiModelDto | null> {
    const m = await this.prisma.aiModel.findUnique({
      where: { id },
      include: {
        versions: {
          orderBy: { createdAt: "desc" },
        },
      },
    });
    if (!m) return null;

    return {
      id: m.id,
      name: m.name,
      code: m.code,
      modelType: m.modelType,
      description: m.description,
      status: m.status,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
      versions: m.versions.map((v) => ({
        id: v.id,
        modelId: v.modelId,
        version: v.version,
        modelPath: v.modelPath,
        framework: v.framework,
        inputSize: v.inputSize,
        status: v.status,
        metrics: v.metrics as any,
        capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
        deployedAt: v.deployedAt?.toISOString() ?? null,
        createdAt: v.createdAt.toISOString(),
      })),
    };
  }

  async findAiModelByCode(code: string): Promise<AiModelDto | null> {
    const m = await this.prisma.aiModel.findUnique({
      where: { code },
    });
    if (!m) return null;
    return {
      id: m.id,
      name: m.name,
      code: m.code,
      modelType: m.modelType,
      description: m.description,
      status: m.status,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    };
  }

  async createAiModel(dto: CreateAiModelDto): Promise<AiModelDto> {
    const m = await this.prisma.aiModel.create({
      data: {
        name: dto.name,
        code: dto.code,
        modelType: dto.modelType,
        description: dto.description ?? null,
      },
    });
    return {
      id: m.id,
      name: m.name,
      code: m.code,
      modelType: m.modelType,
      description: m.description,
      status: m.status,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
      versions: [],
    };
  }

  async findAiModelVersionById(
    versionId: string,
  ): Promise<AiModelVersionDto | null> {
    const v = await this.prisma.aiModelVersion.findUnique({
      where: { id: versionId },
    });
    if (!v) return null;
    return {
      id: v.id,
      modelId: v.modelId,
      version: v.version,
      modelPath: v.modelPath,
      framework: v.framework,
      inputSize: v.inputSize,
      status: v.status,
      metrics: v.metrics as any,
      capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
      deployedAt: v.deployedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    };
  }

  async findActiveDeployedModelVersion(filter?: {
    modelId?: string;
    modelType?: string;
  }): Promise<AiModelVersionDto | null> {
    const modelFilter: any = {
      status: AI_MODEL_STATUS.ACTIVE,
    };

    if (filter?.modelType) {
      modelFilter.modelType = filter.modelType;
    }

    const where: any = {
      status: "DEPLOYED",
      deployedAt: { not: null },
      modelPath: { not: null },
      model: modelFilter,
    };

    if (filter?.modelId) {
      where.modelId = filter.modelId;
    }

    const v = await this.prisma.aiModelVersion.findFirst({
      where,
      include: { model: true },
      orderBy: { deployedAt: "desc" },
    });
    if (!v) return null;
    const parentModel = (v as any).model;
    return {
      id: v.id,
      modelId: v.modelId,
      version: v.version,
      modelPath: v.modelPath,
      framework: v.framework,
      inputSize: v.inputSize,
      status: v.status,
      metrics: v.metrics as any,
      capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
      deployedAt: v.deployedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
      ...(parentModel
        ? {
            modelName: parentModel.name,
            modelCode: parentModel.code,
            modelType: parentModel.modelType,
            model: {
              id: parentModel.id,
              name: parentModel.name,
              code: parentModel.code,
              modelType: parentModel.modelType,
              status: parentModel.status,
            },
          }
        : {}),
    };
  }

  async findAiModelVersionByModelAndVersion(
    modelId: string,
    version: string,
  ): Promise<AiModelVersionDto | null> {
    const v = await this.prisma.aiModelVersion.findUnique({
      where: {
        modelId_version: { modelId, version },
      },
    });
    if (!v) return null;
    return {
      id: v.id,
      modelId: v.modelId,
      version: v.version,
      modelPath: v.modelPath,
      framework: v.framework,
      inputSize: v.inputSize,
      status: v.status,
      metrics: v.metrics as any,
      capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
      deployedAt: v.deployedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    };
  }

  async createAiModelVersion(
    modelId: string,
    dto: CreateAiModelVersionDto,
  ): Promise<AiModelVersionDto> {
    const v = await this.prisma.aiModelVersion.create({
      data: {
        modelId,
        version: dto.version,
        modelPath: dto.modelPath ?? null,
        framework: dto.framework || "PyTorch",
        inputSize: dto.inputSize || "640x640",
        metrics: dto.metrics ? (dto.metrics as any) : undefined,
        capabilities: (dto.capabilities ?? DEFAULT_MODEL_CAPABILITIES) as any,
        status: AI_MODEL_VERSION_STATUS.DEVELOPMENT,
      },
    });

    return {
      id: v.id,
      modelId: v.modelId,
      version: v.version,
      modelPath: v.modelPath,
      framework: v.framework,
      inputSize: v.inputSize,
      status: v.status,
      metrics: v.metrics as any,
      capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
      deployedAt: v.deployedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    };
  }

  async updateAiModelVersionCapabilities(
    versionId: string,
    capabilities: ModelCapabilityManifest,
  ): Promise<AiModelVersionDto> {
    const v = await this.prisma.aiModelVersion.update({
      where: { id: versionId },
      data: { capabilities: capabilities as any },
    });
    return {
      id: v.id,
      modelId: v.modelId,
      version: v.version,
      modelPath: v.modelPath,
      framework: v.framework,
      inputSize: v.inputSize,
      status: v.status,
      metrics: v.metrics as any,
      capabilities: ((v as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
      deployedAt: v.deployedAt?.toISOString() ?? null,
      createdAt: v.createdAt.toISOString(),
    };
  }

  async deployAiModelVersion(
    modelId: string,
    versionId: string,
  ): Promise<AiModelVersionDto> {
    return this.prisma.$transaction(async (tx) => {
      // GRP-P2-02: Khóa các bản ghi ai_models cùng modelType theo thứ tự cố định để chống race/deadlock khi deploy chéo model
      const lockedModels = await tx.$queryRaw<
        Array<{ id: string; status: string; modelType?: string }>
      >`
        SELECT id, status, model_type AS "modelType"
        FROM "ai_models"
        WHERE model_type = (SELECT model_type FROM "ai_models" WHERE id = ${modelId}::uuid)
        ORDER BY id ASC
        FOR UPDATE
      `;
      const parentModel =
        lockedModels?.find((m) => m.id === modelId) ?? lockedModels?.[0];
      if (!parentModel) {
        throw new AppError(
          "AI Model not found",
          404,
          ERROR_CODE.AI_MODEL_NOT_FOUND,
        );
      }
      if (parentModel.status !== AI_MODEL_STATUS.ACTIVE) {
        throw new AppError(
          `Không thể triển khai mô hình AI đang ở trạng thái ${parentModel.status}`,
          400,
          ERROR_CODE.VALIDATION_ERROR,
        );
      }

      const targetVersion = await tx.aiModelVersion.findFirst({
        where: { id: versionId, modelId },
      });
      if (!targetVersion) {
        throw new AppError(
          "AI Model Version not found for model",
          404,
          ERROR_CODE.AI_MODEL_VERSION_NOT_FOUND,
        );
      }

      if (
        typeof targetVersion.modelPath !== "string" ||
        targetVersion.modelPath.trim().length === 0
      ) {
        throw new AppError(
          "Không thể triển khai phiên bản mô hình AI chưa cấu hình đường dẫn trọng số (modelPath)",
          400,
          ERROR_CODE.VALIDATION_ERROR,
        );
      }

      // Đảm bảo chỉ có duy nhất 1 phiên bản DEPLOYED cho mỗi modelType
      await tx.aiModelVersion.updateMany({
        where: {
          status: AI_MODEL_VERSION_STATUS.DEPLOYED,
          id: { not: versionId },
          ...(parentModel.modelType
            ? { model: { modelType: parentModel.modelType } }
            : { modelId }),
        },
        data: {
          status: AI_MODEL_VERSION_STATUS.ARCHIVED,
        },
      });

      const updated = await tx.aiModelVersion.update({
        where: { id: versionId },
        data: {
          status: AI_MODEL_VERSION_STATUS.DEPLOYED,
          deployedAt: new Date(),
        },
      });

      return {
        id: updated.id,
        modelId: updated.modelId,
        version: updated.version,
        modelPath: updated.modelPath,
        framework: updated.framework,
        inputSize: updated.inputSize,
        status: updated.status,
        metrics: updated.metrics as any,
        capabilities: ((updated as any).capabilities as ModelCapabilityManifest | null) ?? DEFAULT_MODEL_CAPABILITIES,
        deployedAt: updated.deployedAt?.toISOString() ?? null,
        createdAt: updated.createdAt.toISOString(),
      };
    }, DEFAULT_REPORTING_TRANSACTION_OPTIONS);
  }

  async getAggregatedReportData(
    report: {
      id: string;
      siteId: string | null;
      reportType: string;
      periodStart: Date | string;
      periodEnd: Date | string;
      generatedBy: string;
      generatedAt: Date | string;
      template?: { code?: string; name?: string; fileType?: string } | null;
    },
    callOptions?: ReportingCallOptions,
  ): Promise<AggregatedReportDataDto> {
    const startDate =
      report.periodStart instanceof Date
        ? report.periodStart.toISOString().slice(0, 10)
        : String(report.periodStart).slice(0, 10);
    const endDate =
      report.periodEnd instanceof Date
        ? report.periodEnd.toISOString().slice(0, 10)
        : String(report.periodEnd).slice(0, 10);

    const filter: DashboardFilterDto = {
      ...(report.siteId ? { siteId: report.siteId } : {}),
      startDate,
      endDate,
    };

    // Chia sẻ 1 promise fetch realtime duy nhất trong cùng lần xuất báo cáo để tránh gọi trùng 4 lần HTTP sang incident-service
    let sharedRealtimePromise: Promise<any[] | null> | undefined;
    const sharedCallOptions: ReportingCallOptions = {
      ...callOptions,
      getRealtimeIncidents: () => {
        if (!sharedRealtimePromise) {
          sharedRealtimePromise =
            typeof callOptions?.getRealtimeIncidents === "function"
              ? callOptions.getRealtimeIncidents()
              : this.fetchRealtimeIncidentsFromIncidentService(
                  filter,
                  callOptions,
                );
        }
        return sharedRealtimePromise;
      },
    };

    const resolvedGroupBy =
      callOptions?.groupBy ||
      (report.reportType === "MONTHLY"
        ? STATISTIC_GROUP_BY.WEEK
        : STATISTIC_GROUP_BY.DAY);

    const [summary, violationsBreakdown, cameraRankings, trends, rawAiPerformance] =
      await Promise.all([
        this.getIncidentSummary(filter, sharedCallOptions),
        this.getViolationBreakdown(filter, sharedCallOptions),
        this.getCameraRankings({ ...filter, limit: 50 }, sharedCallOptions),
        this.getIncidentTrends(
          {
            ...filter,
            groupBy: resolvedGroupBy,
          },
          sharedCallOptions,
        ),
        this.getAiPerformanceStats({
          ...(callOptions?.siteCameraIds && callOptions.siteCameraIds.length > 0
            ? { cameraIds: callOptions.siteCameraIds }
            : {}),
          startDate,
          endDate,
        }).catch(() => []),
      ]);

    const catalogMap: Map<string, SafetyRuleCatalogItem> = await ruleCatalogClient
      .getCatalogMap()
      .catch(() => new Map<string, SafetyRuleCatalogItem>());

    const enrichedViolationsBreakdown = violationsBreakdown.map((row) => {
      const code = row.violationType.trim().toUpperCase();
      const meta = catalogMap.get(code);
      return {
        ...row,
        category: meta?.category ?? (code === "RESTRICTED_AREA" ? "ZONE" : "PPE"),
        displayNameVi:
          meta?.displayNameVi ??
          (code === "MULTI_VIOLATION" ? "Đa vi phạm" : code),
        displayNameEn:
          meta?.displayNameEn ??
          (code === "MULTI_VIOLATION" ? "Multi-violation" : code),
        colorHex: meta?.colorHex ?? "#64748b",
        icon: meta?.icon ?? "ShieldAlert",
        isArchived: meta?.isArchived ?? false,
      };
    });

    const summaryBreakdown = enrichedViolationsBreakdown.map((item) => ({
      category: item.category ?? "PPE",
      code: item.violationType,
      displayNameVi: item.displayNameVi ?? item.violationType,
      displayNameEn: item.displayNameEn ?? item.violationType,
      colorHex: item.colorHex ?? "#64748b",
      icon: item.icon ?? "ShieldAlert",
      count: item.count,
      confirmedCount: 0,
      resolvedCount: 0,
      falseAlarmCount: 0,
      percentage: item.percentage,
      isArchived: Boolean(item.isArchived),
    }));

    // SEC: Đảm bảo cách ly đa công trường (multi-tenant isolation) cho số liệu hiệu năng AI.
    // Ưu tiên danh sách camera thực tế của site (gồm cả camera 0 vi phạm), fallback về cameraRankings khi không có lookup.
    const siteCameraIds = new Set(
      callOptions?.siteCameraIds && callOptions.siteCameraIds.length > 0
        ? callOptions.siteCameraIds
        : (cameraRankings.map((c) => c.cameraId).filter(Boolean) as string[]),
    );
    const aiPerformance = filter.siteId
      ? rawAiPerformance.filter((stat) => siteCameraIds.has(stat.cameraId))
      : rawAiPerformance;

    return {
      reportId: report.id,
      reportType: report.reportType,
      templateCode: report.template?.code,
      templateName: report.template?.name,
      siteId: report.siteId ?? null,
      ...(callOptions?.siteName !== undefined ? { siteName: callOptions.siteName } : {}),
      periodStart: startDate,
      periodEnd: endDate,
      generatedBy: report.generatedBy,
      generatedAt:
        report.generatedAt instanceof Date
          ? report.generatedAt.toISOString()
          : String(report.generatedAt),
      summary: {
        ...summary,
        breakdown: summaryBreakdown,
      },
      violationsBreakdown: enrichedViolationsBreakdown,
      cameraRankings,
      ...(callOptions?.zoneRankings ? { zoneRankings: callOptions.zoneRankings } : {}),
      trends,
      aiPerformance,
    };
  }

  async findActiveModelDetails(
    cameraIds?: string[],
  ): Promise<ActiveModelSummaryDto | null> {
    try {
      const hasCameraScope = Array.isArray(cameraIds);
      const v = await (this.prisma as any).aiModelVersion.findFirst({
        where: {
          status: "DEPLOYED",
          deployedAt: { not: null },
          modelPath: { not: null },
          model: { status: AI_MODEL_STATUS.ACTIVE },
        },
        include: {
          model: true,
          performanceStatistics:
            hasCameraScope && cameraIds!.length === 0
              ? { where: { cameraId: { in: [] } }, take: 0 }
              : {
                  ...(hasCameraScope ? { where: { cameraId: { in: cameraIds } } } : {}),
                  orderBy: { statDate: "desc" },
                  take: 50,
                },
        },
        orderBy: { deployedAt: "desc" },
      });

      if (!v) {
        return null;
      }

      const stats = Array.isArray(v.performanceStatistics)
        ? v.performanceStatistics
        : [];
      let totalWeight = 0;
      let latencySum = 0;
      let fpsSum = 0;
      for (const row of stats) {
        const frames = Number(row?.totalFrames ?? 0);
        const weight = Number.isFinite(frames) && frames > 0 ? frames : 1;
        const lat = Number(row?.avgLatencyMs);
        const fps = Number(row?.avgFps);
        if (Number.isFinite(lat) && lat > 0 && Number.isFinite(fps) && fps > 0) {
          totalWeight += weight;
          latencySum += lat * weight;
          fpsSum += fps * weight;
        }
      }

      const metrics = (v.metrics as any) || {};
      const liveLatency =
        totalWeight > 0 ? Number((latencySum / totalWeight).toFixed(1)) : null;
      const liveFps =
        totalWeight > 0 ? Number((fpsSum / totalWeight).toFixed(1)) : null;
      const declaredLatency =
        typeof metrics.latencyMs === "number" && Number.isFinite(metrics.latencyMs)
          ? metrics.latencyMs
          : null;
      const declaredFps =
        typeof metrics.fps === "number" && Number.isFinite(metrics.fps)
          ? metrics.fps
          : null;

      return {
        name: v.model?.name || v.model?.code || v.version || "",
        version: v.version || "",
        latencyMs: liveLatency ?? declaredLatency,
        fps: liveFps ?? declaredFps,
      };
    } catch {
      return null;
    }
  }

  async checkDatabaseHealth(): Promise<boolean> {
    try {
      await (reportingPrisma as any).$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}

export const reportingRepository = new ReportingRepository();
