import { z } from "zod";
import {
  REPORT_TYPE,
  REPORT_STATUS,
  REPORT_FILE_TYPE,
  REPORT_TEMPLATE_STATUS,
  AI_MODEL_TYPE,
  AI_TELEMETRY_LIMITS,
  STATISTIC_GROUP_BY,
} from "../../common/constants/reporting.constant";
import { formatVietnamDate } from "../../common/helpers/date.helper";

const dateRegex = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const semverRegex = /^v?\d+\.\d+\.\d+$/;
const codeRegex = /^[A-Za-z0-9_.-]+$/;
const safeTemplateFilePathRegex = /^(?!.*\.\.)(?!.*:\/\/)[A-Za-z0-9._\/-]+$/;
const MAX_DATE_RANGE_DAYS = 90;

export function isValidCalendarDate(val: string): boolean {
  if (!dateRegex.test(val)) return false;
  const [y, m, d] = val.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function isDateRangeWithinDays(
  startDate?: string,
  endDate?: string,
  maxDays = MAX_DATE_RANGE_DAYS,
): boolean {
  if (!startDate && !endDate) return true;
  if (!startDate) return true;
  const effectiveEnd = endDate || formatVietnamDate(new Date(), "YYYY-MM-DD");
  const start = new Date(startDate).getTime();
  const end = new Date(effectiveEnd).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  const diffDays = (end - start) / (1000 * 3600 * 24);
  return diffDays <= maxDays;
}

// ── 1. Statistics & KPI Filter Schemas ────────────────────────────────────────

export const dashboardKpiFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const hourlyRiskFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    date: z
      .string()
      .regex(dateRegex, "date phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "date phải là ngày hợp lệ trên lịch")
      .optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
  })
  .refine(
    (data) => !(data.date && (data.startDate || data.endDate)),
    {
      message: "Không được truyền đồng thời date và startDate/endDate",
      path: ["date"],
    },
  )
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const dashboardFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const siteBreakdownFilterSchema = dashboardFilterSchema;

export const trendsFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
    groupBy: z
      .enum([
        STATISTIC_GROUP_BY.DAY,
        STATISTIC_GROUP_BY.WEEK,
        STATISTIC_GROUP_BY.MONTH,
      ])
      .default(STATISTIC_GROUP_BY.DAY),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const cameraStatsFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const zoneBreakdownFilterSchema = cameraStatsFilterSchema;

export const aiPerformanceFilterSchema = z
  .object({
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
    cameraId: z.string().uuid("cameraId phải đúng định dạng UUID").optional(),
    modelId: z.string().uuid("modelId phải đúng định dạng UUID").optional(),
    modelVersionId: z
      .string()
      .uuid("modelVersionId phải đúng định dạng UUID")
      .optional(),
    startDate: z
      .string()
      .regex(dateRegex, "startDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "startDate phải là ngày hợp lệ trên lịch")
      .optional(),
    endDate: z
      .string()
      .regex(dateRegex, "endDate phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "endDate phải là ngày hợp lệ trên lịch")
      .optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return data.startDate <= data.endDate;
      }
      return true;
    },
    {
      message: "endDate phải lớn hơn hoặc bằng startDate",
      path: ["endDate"],
    },
  )
  .refine(
    (data) => isDateRangeWithinDays(data.startDate, data.endDate),
    {
      message: "Khoảng thời gian thống kê không được vượt quá 90 ngày",
      path: ["endDate"],
    },
  );

export const recordAiPerformanceSchema = z.object({
  cameraId: z.string().uuid("cameraId phải đúng định dạng UUID"),
  modelVersionId: z.string().uuid("modelVersionId phải đúng định dạng UUID").optional(),
  statDate: z
    .string()
    .regex(dateRegex, "statDate phải theo định dạng YYYY-MM-DD").refine(
    isValidCalendarDate,
    "statDate phải là ngày hợp lệ trên lịch",
  )
    .optional(),
  fps: z.coerce
    .number()
    .positive("FPS phải là số dương")
    .max(AI_TELEMETRY_LIMITS.MAX_FPS, "FPS không được vượt quá 240"),
  latencyMs: z.coerce
    .number()
    .positive("Độ trễ (latencyMs) phải là số dương")
    .max(AI_TELEMETRY_LIMITS.MAX_LATENCY_MS, "Độ trễ không được vượt quá 10.000ms"),
  p95LatencyMs: z.coerce
    .number()
    .finite("p95LatencyMs phải là số hữu hạn")
    .min(0, "p95LatencyMs không được âm")
    .max(
      AI_TELEMETRY_LIMITS.MAX_P95_LATENCY_MS,
      "p95LatencyMs không được vượt quá 60.000ms",
    )
    .optional(),
  e2eAlertLatencyMs: z.coerce
    .number()
    .finite("e2eAlertLatencyMs phải là số hữu hạn")
    .min(0, "e2eAlertLatencyMs không được âm")
    .max(
      AI_TELEMETRY_LIMITS.MAX_E2E_ALERT_LATENCY_MS,
      "e2eAlertLatencyMs không được vượt quá 60.000ms",
    )
    .optional(),
  e2eAlertCount: z.coerce
    .number()
    .int("e2eAlertCount phải là số nguyên")
    .positive("e2eAlertCount phải là số nguyên dương")
    .max(100_000, "e2eAlertCount không được vượt quá 100.000 mỗi lần gửi")
    .optional(),
  frameCount: z.coerce
    .number()
    .int()
    .positive("frameCount phải là số nguyên dương")
    .max(
      AI_TELEMETRY_LIMITS.MAX_FRAME_COUNT,
      "frameCount không được vượt quá 1.000.000 mỗi lần gửi",
    )
    .default(1),
});

export const aggregateDailySchema = z.object({
  siteId: z.string().uuid("siteId phải đúng định dạng UUID"),
  statDate: z.string().regex(dateRegex, "statDate phải theo định dạng YYYY-MM-DD").refine(
    isValidCalendarDate,
    "statDate phải là ngày hợp lệ trên lịch",
  ),
});

export const internalAggregateDailySchema = z.object({
  siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
  statDate: z
    .string()
    .regex(dateRegex, "statDate phải theo định dạng YYYY-MM-DD")
    .refine(isValidCalendarDate, "statDate phải là ngày hợp lệ trên lịch")
    .optional(),
});

// ── 2. Report Templates & Generations Schemas ─────────────────────────────────

export const createReportTemplateSchema = z.object({
  name: z.string().trim().min(2, "Tên mẫu báo cáo phải có ít nhất 2 ký tự").max(150),
  code: z
    .string()
    .trim()
    .min(2, "Mã mẫu báo cáo phải có ít nhất 2 ký tự")
    .max(50)
    .regex(codeRegex, "Mã mẫu chỉ được chứa chữ cái, chữ số, dấu chấm, gạch ngang hoặc gạch dưới"),
  description: z.string().trim().max(500).optional(),
  filePath: z
    .string()
    .trim()
    .max(255)
    .regex(safeTemplateFilePathRegex, "Đường dẫn mẫu không hợp lệ")
    .optional(),
  fileName: z.string().trim().max(255).optional(),
  fileType: z
    .enum([
      REPORT_FILE_TYPE.PDF,
      REPORT_FILE_TYPE.EXCEL,
      REPORT_FILE_TYPE.CSV,
      REPORT_FILE_TYPE.JSON,
    ])
    .default(REPORT_FILE_TYPE.PDF),
  version: z
    .string()
    .regex(semverRegex, "Phiên bản phải theo chuẩn SemVer (ví dụ: 1.0.0)")
    .default("1.0.0"),
});

export const updateReportTemplateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, "Tên mẫu báo cáo phải có ít nhất 2 ký tự")
      .max(150)
      .optional(),
    description: z.string().trim().max(500).nullable().optional(),
    fileType: z
      .enum([
        REPORT_FILE_TYPE.PDF,
        REPORT_FILE_TYPE.EXCEL,
        REPORT_FILE_TYPE.CSV,
        REPORT_FILE_TYPE.JSON,
      ])
      .optional(),
    version: z
      .string()
      .regex(semverRegex, "Phiên bản phải theo chuẩn SemVer (ví dụ: 1.0.0)")
      .optional(),
    status: z
      .enum([
        REPORT_TEMPLATE_STATUS.ACTIVE,
        REPORT_TEMPLATE_STATUS.INACTIVE,
      ])
      .optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.fileType !== undefined ||
      data.version !== undefined ||
      data.status !== undefined,
    {
      message: "Cần cung cấp ít nhất một trường để cập nhật mẫu báo cáo",
    },
  );

export const generateReportSchema = z
  .object({
    templateId: z.string().uuid("templateId phải đúng định dạng UUID"),
    siteId: z.string().uuid("siteId phải đúng định dạng UUID").nullable().optional(),
    reportType: z.enum([
      REPORT_TYPE.DAILY,
      REPORT_TYPE.WEEKLY,
      REPORT_TYPE.MONTHLY,
      REPORT_TYPE.VIOLATION_SUMMARY,
      REPORT_TYPE.AI_PERFORMANCE,
    ]),
    periodStart: z
      .string()
      .regex(dateRegex, "periodStart phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "periodStart phải là ngày hợp lệ trên lịch"),
    periodEnd: z
      .string()
      .regex(dateRegex, "periodEnd phải theo định dạng YYYY-MM-DD")
      .refine(isValidCalendarDate, "periodEnd phải là ngày hợp lệ trên lịch"),
  })
  .refine((data) => data.periodStart <= data.periodEnd, {
    message: "periodEnd phải lớn hơn hoặc bằng periodStart",
    path: ["periodEnd"],
  })
  .refine(
    (data) => isDateRangeWithinDays(data.periodStart, data.periodEnd),
    {
      message: "Khoảng thời gian báo cáo không được vượt quá 90 ngày",
      path: ["periodEnd"],
    },
  );

export const reportHistoryCountsQuerySchema = z.object({
  siteId: z.string().uuid("siteId phải đúng định dạng UUID").optional(),
});

export const reportHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  siteId: z.string().uuid().optional(),
  reportType: z
    .enum([
      REPORT_TYPE.DAILY,
      REPORT_TYPE.WEEKLY,
      REPORT_TYPE.MONTHLY,
      REPORT_TYPE.VIOLATION_SUMMARY,
      REPORT_TYPE.AI_PERFORMANCE,
    ])
    .optional(),
  status: z
    .enum([
      REPORT_STATUS.PENDING,
      REPORT_STATUS.PROCESSING,
      REPORT_STATUS.COMPLETED,
      REPORT_STATUS.FAILED,
    ])
    .optional(),
});

// ── 3. AI Models & Governance Schemas ─────────────────────────────────────────

export const createAiModelSchema = z.object({
  name: z.string().trim().min(2, "Tên mô hình phải có ít nhất 2 ký tự").max(150),
  code: z
    .string()
    .trim()
    .min(2, "Mã mô hình phải có ít nhất 2 ký tự")
    .max(50)
    .regex(codeRegex, "Mã mô hình chỉ được chứa chữ cái, chữ số, dấu chấm, gạch ngang hoặc gạch dưới"),
  modelType: z
    .enum([
      AI_MODEL_TYPE.OBJECT_DETECTION,
      AI_MODEL_TYPE.TRACKING,
      AI_MODEL_TYPE.CLASSIFICATION,
    ])
    .default(AI_MODEL_TYPE.OBJECT_DETECTION),
  description: z.string().trim().max(1000).optional(),
});

export const modelPathRegex =
  /^models\/(?!.*\.\.)[a-zA-Z0-9._\/-]+\.(pt|onnx)$/i;

export const modelCapabilitySchema = z.object({
  modelFamily: z.string().trim().min(1).max(64).default("YOLO11"),
  task: z.string().trim().min(1).max(64).default("OBJECT_DETECTION"),
  supportedClasses: z
    .array(z.string().trim().min(1).max(64))
    .min(1, "supportedClasses phải có ít nhất 1 lớp đối tượng")
    .max(200),
  supportedRuleCodes: z
    .array(z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,63}$/))
    .max(200)
    .default([]),
});

export const updateAiModelVersionCapabilitiesSchema = z.object({
  capabilities: modelCapabilitySchema,
});

export const createAiModelVersionSchema = z.object({
  version: z
    .string()
    .trim()
    .regex(semverRegex, "Phiên bản phải theo chuẩn SemVer (ví dụ: 1.0.0)")
    .transform((v) => v.replace(/^v/i, "")),
  modelPath: z
    .string()
    .trim()
    .max(500)
    .regex(
      modelPathRegex,
      "modelPath phải nằm trong thư mục cục bộ models/... và kết thúc bằng .pt hoặc .onnx",
    )
    .optional(),
  framework: z.string().trim().max(50).default("PyTorch"),
  inputSize: z
    .string()
    .trim()
    .regex(/^\d+x\d+$/i, "Kích thước đầu vào phải theo định dạng WxH (ví dụ: 640x640)")
    .default("640x640"),
  capabilities: modelCapabilitySchema.optional(),
  metrics: z
    .record(
      z.string().max(64),
      z.union([z.number().finite(), z.string().max(128), z.boolean(), z.null()]),
    )
    .refine((obj) => Object.keys(obj).length <= 25, {
      message: "metrics chỉ được chứa tối đa 25 thuộc tính",
    })
    .optional(),
});

export const activeModelVersionQuerySchema = z.object({
  modelId: z.string().uuid("modelId phải đúng định dạng UUID").optional(),
  modelType: z
    .enum([
      AI_MODEL_TYPE.OBJECT_DETECTION,
      AI_MODEL_TYPE.TRACKING,
      AI_MODEL_TYPE.CLASSIFICATION,
    ])
    .optional(),
});

export const reportContentQuerySchema = z.object({
  groupBy: z
    .enum([
      STATISTIC_GROUP_BY.DAY,
      STATISTIC_GROUP_BY.WEEK,
      STATISTIC_GROUP_BY.MONTH,
    ])
    .optional(),
});

export const uuidParamSchema = z.object({
  id: z.string().uuid("Tham số id phải đúng định dạng UUID"),
});

export const modelVersionParamSchema = z.object({
  id: z.string().uuid("Tham số id mô hình phải đúng định dạng UUID"),
  versionId: z.string().uuid("Tham số versionId phải đúng định dạng UUID"),
});

export const versionIdParamSchema = z.object({
  versionId: z.string().uuid("Tham số versionId phải đúng định dạng UUID"),
});

export const ingestStatisticEventSchema = z.object({
  eventType: z.string().trim().min(1, "eventType là bắt buộc").max(100),
  payload: z
    .object({
      eventId: z.string().trim().max(128).optional(),
      siteId: z.string().uuid("payload.siteId phải đúng định dạng UUID").optional(),
      site: z.object({ id: z.string().uuid() }).passthrough().optional(),
      cameraId: z.string().uuid().nullable().optional(),
      camera: z.object({ id: z.string().uuid() }).passthrough().nullable().optional(),
      violationType: z.string().trim().max(50).optional(),
      severity: z.string().trim().max(30).optional(),
      statDate: z.string().trim().max(64).optional(),
      detectedAt: z.string().trim().max(64).optional(),
      timestamp: z.string().trim().max(64).optional(),
      previousStatus: z.string().trim().max(50).optional(),
      oldStatus: z.string().trim().max(50).optional(),
      newStatus: z.string().trim().max(50).optional(),
    })
    .passthrough(),
});

const emptyStringToUndefined = (val: unknown) =>
  typeof val === "string" && val.trim() === "" ? undefined : val;

export const listPaginationQuerySchema = z.object({
  page: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(10000).default(1),
  ),
  limit: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).max(100).default(20),
  ),
});
