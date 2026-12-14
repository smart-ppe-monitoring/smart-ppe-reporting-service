import { openapiRegistry } from "../../config/openapi/openapi.registry";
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
  createReportTemplateSchema,
  updateReportTemplateSchema,
  generateReportSchema,
  reportHistoryQuerySchema,
  reportHistoryCountsQuerySchema,
  reportContentQuerySchema,
  createAiModelSchema,
  createAiModelVersionSchema,
  uuidParamSchema,
  modelVersionParamSchema,
  activeModelVersionQuerySchema,
  listPaginationQuerySchema,
  versionIdParamSchema,
} from "./reporting.validation";
import { z } from "zod";

export function registerReportingOpenApi(): void {
  // ── Register Components / Schemas ──────────────────────────────────────────
  openapiRegistry.register(
    "RecordAiPerformanceRequest",
    recordAiPerformanceSchema,
  );
  openapiRegistry.register("AggregateDailyRequest", aggregateDailySchema);
  openapiRegistry.register(
    "CreateReportTemplateRequest",
    createReportTemplateSchema,
  );
  openapiRegistry.register(
    "UpdateReportTemplateRequest",
    updateReportTemplateSchema,
  );
  openapiRegistry.register("GenerateReportRequest", generateReportSchema);
  openapiRegistry.register("CreateAiModelRequest", createAiModelSchema);
  openapiRegistry.register(
    "CreateAiModelVersionRequest",
    createAiModelVersionSchema,
  );

  // ── Statistics & Dashboard Endpoints ───────────────────────────────────────

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/dashboard-kpi",
    tags: ["Reporting & Statistics"],
    summary: "Lấy số liệu KPI tổng hợp cho Dashboard (BFF endpoint)",
    security: [{ BearerAuth: [] }],
    request: { query: dashboardKpiFilterSchema },
    responses: {
      200: {
        description: "Lấy số liệu Dashboard KPI thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.object({
                totalIncidents: z.number().openapi({ example: 12 }),
                pendingReview: z.number().openapi({ example: 6 }),
                complianceRate: z.number().openapi({ example: 92.5 }),
                cameraStatus: z.object({
                  total: z.number().openapi({ example: 6 }),
                  online: z.number().openapi({ example: 0 }),
                  offline: z.number().openapi({ example: 6 }),
                }),
                activeModel: z.object({
                  name: z.string().openapi({ example: "YOLO11m-PPE" }),
                  version: z.string().openapi({ example: "1.0.0" }),
                  latencyMs: z.number().openapi({ example: 18 }),
                  fps: z.number().openapi({ example: 28 }),
                }),
              }),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/summary",
    tags: ["Reporting & Statistics"],
    summary: "Lấy số liệu Dashboard KPIs tổng quan (Incidents, Violations, False Alarms, MTTR, SLA Breakdown)",
    security: [{ BearerAuth: [] }],
    request: { query: dashboardFilterSchema },
    responses: {
      200: {
        description: "Lấy số liệu KPI tổng quan thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.object({
                totalIncidents: z.number().openapi({ example: 48 }),
                openIncidents: z.number().openapi({ example: 5 }),
                resolvedIncidents: z.number().openapi({ example: 43 }),
                trueViolations: z.number().openapi({ example: 42 }),
                falseAlarms: z.number().openapi({ example: 6 }),
                falseAlarmRate: z.number().openapi({ example: 12.5 }),
                complianceRate: z.number().openapi({ example: 91.2 }),
                meanTimeToResolveHours: z.number().openapi({ example: 2.5 }),
                periodStart: z.string().optional().openapi({ example: "2026-10-01" }),
                periodEnd: z.string().optional().openapi({ example: "2026-10-10" }),
                severityBreakdown: z.object({
                  CRITICAL: z.object({
                    count: z.number().openapi({ example: 2 }),
                    resolved: z.number().openapi({ example: 2 }),
                    targetSlaMinutes: z.number().openapi({ example: 15 }),
                    actualMttrMinutes: z.number().openapi({ example: 9 }),
                  }),
                  HIGH: z.object({
                    count: z.number().openapi({ example: 5 }),
                    resolved: z.number().openapi({ example: 0 }),
                    targetSlaMinutes: z.number().openapi({ example: 30 }),
                    actualMttrMinutes: z.number().openapi({ example: 18 }),
                  }),
                  MEDIUM: z.object({
                    count: z.number().openapi({ example: 0 }),
                    resolved: z.number().openapi({ example: 0 }),
                    targetSlaMinutes: z.number().openapi({ example: 60 }),
                    actualMttrMinutes: z.number().openapi({ example: 36 }),
                  }),
                  LOW: z.object({
                    count: z.number().openapi({ example: 0 }),
                    resolved: z.number().openapi({ example: 0 }),
                    targetSlaMinutes: z.number().openapi({ example: 120 }),
                    actualMttrMinutes: z.number().openapi({ example: 72 }),
                  }),
                }),
              }),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/hourly-risk",
    tags: ["Reporting & Statistics"],
    summary: "Thống kê rủi ro vi phạm PPE theo 24 giờ và chia sẵn 3 ca trực (hỗ trợ 1 ngày hoặc khoảng nhiều ngày tối đa 90 ngày)",
    security: [{ BearerAuth: [] }],
    request: { query: hourlyRiskFilterSchema },
    responses: {
      200: {
        description: "Lấy dữ liệu rủi ro theo giờ và ca trực thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.object({
                date: z.string().openapi({ example: "2026-11-10" }),
                startDate: z.string().optional().openapi({ example: "2026-11-04" }),
                endDate: z.string().optional().openapi({ example: "2026-11-10" }),
                siteId: z.string().uuid().optional(),
                hourly: z.array(
                  z.object({
                    hour: z.number().openapi({ example: 8 }),
                    label: z.string().openapi({ example: "08:00" }),
                    shift: z.enum(["MORNING", "AFTERNOON", "NIGHT"]).openapi({ example: "MORNING" }),
                    count: z.number().openapi({ example: 4 }),
                    riskLevel: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).openapi({ example: "HIGH" }),
                    severityBreakdown: z.object({
                      CRITICAL: z.number().openapi({ example: 1 }),
                      HIGH: z.number().openapi({ example: 2 }),
                      MEDIUM: z.number().openapi({ example: 1 }),
                      LOW: z.number().openapi({ example: 0 }),
                    }),
                  }),
                ),
                shifts: z.object({
                  morning: z.object({
                    name: z.string().openapi({ example: "Ca Sáng" }),
                    timeRange: z.string().openapi({ example: "06:00 - 14:00" }),
                    totalIncidents: z.number().openapi({ example: 10 }),
                    criticalCount: z.number().openapi({ example: 2 }),
                    highCount: z.number().openapi({ example: 5 }),
                    mediumCount: z.number().openapi({ example: 2 }),
                    lowCount: z.number().openapi({ example: 1 }),
                    riskLevel: z.string().openapi({ example: "HIGH" }),
                  }),
                  afternoon: z.object({
                    name: z.string().openapi({ example: "Ca Chiều" }),
                    timeRange: z.string().openapi({ example: "14:00 - 22:00" }),
                    totalIncidents: z.number().openapi({ example: 4 }),
                    criticalCount: z.number().openapi({ example: 0 }),
                    highCount: z.number().openapi({ example: 1 }),
                    mediumCount: z.number().openapi({ example: 2 }),
                    lowCount: z.number().openapi({ example: 1 }),
                    riskLevel: z.string().openapi({ example: "MEDIUM" }),
                  }),
                  night: z.object({
                    name: z.string().openapi({ example: "Ca Đêm" }),
                    timeRange: z.string().openapi({ example: "22:00 - 06:00" }),
                    totalIncidents: z.number().openapi({ example: 1 }),
                    criticalCount: z.number().openapi({ example: 0 }),
                    highCount: z.number().openapi({ example: 0 }),
                    mediumCount: z.number().openapi({ example: 0 }),
                    lowCount: z.number().openapi({ example: 1 }),
                    riskLevel: z.string().openapi({ example: "LOW" }),
                  }),
                }),
                summary: z.object({
                  totalIncidents: z.number().openapi({ example: 15 }),
                  peakHour: z.number().openapi({ example: 9 }),
                  peakShift: z.enum(["MORNING", "AFTERNOON", "NIGHT"]).openapi({ example: "MORNING" }),
                  riskLevel: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).openapi({ example: "HIGH" }),
                }),
              }),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/trends",
    tags: ["Reporting & Statistics"],
    summary: "Thống kê xu hướng sự cố chuỗi thời gian (theo Ngày, Tuần, Tháng)",
    security: [{ BearerAuth: [] }],
    request: { query: trendsFilterSchema },
    responses: {
      200: {
        description: "Lấy chuỗi dữ liệu xu hướng thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.array(
                z.object({
                  date: z.string().openapi({ example: "2026-10-08" }),
                  totalIncidents: z.number().openapi({ example: 12 }),
                  trueViolations: z.number().openapi({ example: 10 }),
                  falseAlarms: z.number().openapi({ example: 2 }),
                  resolvedCount: z.number().openapi({ example: 10 }),
                }),
              ),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/by-violation",
    tags: ["Reporting & Statistics"],
    summary: "Phân bổ sự cố theo loại vi phạm PPE và cấp độ nghiêm trọng",
    security: [{ BearerAuth: [] }],
    request: { query: dashboardFilterSchema },
    responses: {
      200: {
        description: "Lấy phân bổ vi phạm thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.array(
                z.object({
                  violationType: z.string().openapi({ example: "NO_HELMET" }),
                  count: z.number().openapi({ example: 25 }),
                  percentage: z.number().openapi({ example: 52.08 }),
                  severityBreakdown: z.object({
                    LOW: z.number(),
                    NORMAL: z.number(),
                    MEDIUM: z.number(),
                    HIGH: z.number(),
                    CRITICAL: z.number(),
                  }),
                }),
              ),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/by-camera",
    tags: ["Reporting & Statistics"],
    summary: "Xếp hạng camera có nhiều vi phạm nhất trên công trường",
    security: [{ BearerAuth: [] }],
    request: { query: cameraStatsFilterSchema },
    responses: {
      200: {
        description: "Lấy danh sách xếp hạng camera thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.array(
                z.object({
                  cameraId: z.string().uuid(),
                  totalViolations: z.number().openapi({ example: 30 }),
                  confirmedCount: z.number().openapi({ example: 27 }),
                  falseAlarmCount: z.number().openapi({ example: 3 }),
                  resolvedCount: z.number().openapi({ example: 26 }),
                }),
              ),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/ai-performance",
    tags: ["Reporting & Statistics"],
    summary:
      "Lấy dữ liệu hiệu năng hệ thống AI (FPS, độ trễ TB/P95/tối đa, độ trễ cảnh báo E2E, tổng số frame)",
    security: [{ BearerAuth: [] }],
    request: { query: aiPerformanceFilterSchema },
    responses: {
      200: {
        description: "Lấy hiệu năng AI thành công",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              data: z.array(
                z.object({
                  id: z.string().uuid(),
                  cameraId: z.string().uuid(),
                  modelVersionId: z.string().uuid().nullable(),
                  statDate: z.string().openapi({ example: "2026-10-10" }),
                  avgFps: z.number().openapi({ example: 28.5 }),
                  avgLatencyMs: z.number().openapi({ example: 35.2 }),
                  maxLatencyMs: z.number().openapi({ example: 68 }),
                  p95LatencyMs: z.number().nullable().openapi({ example: 54.8 }),
                  e2eAlertLatencyMs: z
                    .number()
                    .nullable()
                    .openapi({ example: 420.5 }),
                  totalFrames: z.string().openapi({ example: "1250000" }),
                }),
              ),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/statistics/record-ai-performance",
    tags: ["Reporting & Statistics"],
    summary:
      "Ghi nhận telemetry hiệu năng suy luận AI (User JWT với quyền PPE_MODEL_MANAGE)",
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        content: {
          "application/json": { schema: recordAiPerformanceSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Ghi nhận telemetry AI thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/statistics/internal/record-ai-performance",
    tags: ["Reporting & Statistics"],
    summary:
      "Endpoint nội bộ M2M nhận telemetry hiệu năng định kỳ từ smart-ppe-ai-service",
    description:
      "Bảo vệ bởi requireInternalServiceToken (header x-internal-service-token hoặc Bearer INTERNAL_SERVICE_TOKEN). Không yêu cầu User JWT.",
    request: {
      headers: z.object({
        "x-internal-service-token": z
          .string()
          .optional()
          .openapi({ example: "internal-service-token" }),
      }),
      body: {
        content: {
          "application/json": { schema: recordAiPerformanceSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Ghi nhận telemetry AI nội bộ thành công",
      },
      401: {
        description: "Thiếu token xác thực nội bộ",
      },
      403: {
        description: "Token xác thực nội bộ không hợp lệ",
      },
      404: {
        description: "Không tìm thấy phiên bản mô hình AI",
      },
      503: {
        description: "Chưa cấu hình INTERNAL_SERVICE_TOKEN trên server",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/statistics/aggregate-daily",
    tags: ["Reporting & Statistics"],
    summary: "Kích hoạt chốt và tính toán dữ liệu thống kê ngày (Daily Rollup)",
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        content: {
          "application/json": { schema: aggregateDailySchema },
        },
      },
    },
    responses: {
      200: {
        description: "Tổng hợp dữ liệu thống kê ngày thành công",
      },
    },
  });

  // ── Reports & Templates Endpoints ──────────────────────────────────────────

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/templates",
    tags: ["Reports"],
    summary: "Danh sách mẫu báo cáo định kỳ",
    security: [{ BearerAuth: [] }],
    responses: {
      200: {
        description: "Lấy danh sách mẫu báo cáo thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/reports/templates",
    tags: ["Reports"],
    summary: "Tạo mẫu báo cáo định kỳ mới",
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        content: {
          "application/json": { schema: createReportTemplateSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Tạo mẫu báo cáo thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/templates/{id}",
    tags: ["Reports"],
    summary: "Chi tiết mẫu báo cáo định kỳ",
    security: [{ BearerAuth: [] }],
    request: { params: uuidParamSchema },
    responses: {
      200: {
        description: "Lấy chi tiết mẫu báo cáo thành công",
      },
      404: { description: "Không tìm thấy mẫu báo cáo" },
    },
  });

  openapiRegistry.registerPath({
    method: "delete",
    path: "/reports/templates/{id}",
    tags: ["Reports"],
    summary: "Xóa mẫu báo cáo định kỳ",
    security: [{ BearerAuth: [] }],
    request: { params: uuidParamSchema },
    responses: {
      200: {
        description: "Xóa mẫu báo cáo thành công",
      },
      404: { description: "Không tìm thấy mẫu báo cáo" },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/reports/generate",
    tags: ["Reports"],
    summary: "Yêu cầu sinh báo cáo định kỳ (Daily/Weekly/Monthly)",
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        content: {
          "application/json": { schema: generateReportSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Sinh báo cáo thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/history",
    tags: ["Reports"],
    summary: "Lịch sử các lần sinh báo cáo",
    security: [{ BearerAuth: [] }],
    request: { query: reportHistoryQuerySchema },
    responses: {
      200: {
        description: "Lấy lịch sử báo cáo thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/{id}/download",
    tags: ["Reports"],
    summary: "Lấy thông tin tải báo cáo đã xuất (hỗ trợ Viewer theo Site Tenancy)",
    description:
      "Trả về metadata và đường dẫn tải nội dung báo cáo. Yêu cầu quyền PPE_REPORTING_READ hoặc PPE_REPORTING_EXPORT và tuân thủ phạm vi công trường (siteIds).",
    security: [{ BearerAuth: [] }],
    request: { params: uuidParamSchema },
    responses: {
      200: {
        description: "Thông tin tải báo cáo thành công",
      },
      403: {
        description: "Không có quyền đọc/tải báo cáo thuộc công trường này",
      },
      404: { description: "Không tìm thấy báo cáo" },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/{id}/content",
    tags: ["Reports"],
    summary:
      "Tải trực tiếp nội dung tệp tin báo cáo đã xuất (PDF/Excel/CSV/JSON)",
    description:
      "Kết xuất và trả về tệp báo cáo đầy đủ số liệu (PDF, Excel, CSV UTF-8 BOM, JSON). Yêu cầu quyền PPE_REPORTING_READ hoặc PPE_REPORTING_EXPORT và tuân thủ phạm vi công trường (siteIds).",
    security: [{ BearerAuth: [] }],
    request: {
      params: uuidParamSchema,
      query: reportContentQuerySchema,
    },
    responses: {
      200: {
        description: "Tải tệp tin báo cáo thành công",
      },
      403: {
        description: "Không có quyền đọc/tải báo cáo thuộc công trường này",
      },
      404: { description: "Không tìm thấy báo cáo" },
    },
  });

  // ── AI Models Governance Endpoints ─────────────────────────────────────────

  openapiRegistry.registerPath({
    method: "get",
    path: "/ai-models",
    tags: ["AI Models"],
    summary: "Danh sách các mô hình AI và các phiên bản đã đăng ký",
    security: [{ BearerAuth: [] }],
    request: { query: listPaginationQuerySchema },
    responses: {
      200: {
        description: "Lấy danh sách mô hình AI thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/ai-models/active-version",
    tags: ["AI Models"],
    summary: "Lấy thông tin phiên bản mô hình AI đang hoạt động (ACTIVE/DEPLOYED)",
    security: [{ BearerAuth: [] }],
    request: { query: activeModelVersionQuerySchema },
    responses: {
      200: {
        description: "Lấy phiên bản mô hình AI active thành công",
      },
      404: { description: "Không tìm thấy phiên bản mô hình AI đang active" },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/ai-models/versions/{versionId}",
    tags: ["AI Models"],
    summary: "Chi tiết phiên bản mô hình AI theo versionId",
    security: [{ BearerAuth: [] }],
    request: { params: versionIdParamSchema },
    responses: {
      200: {
        description: "Lấy chi tiết phiên bản mô hình AI thành công",
      },
      404: { description: "Không tìm thấy phiên bản mô hình" },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/ai-models/{id}",
    tags: ["AI Models"],
    summary: "Chi tiết mô hình AI theo ID",
    security: [{ BearerAuth: [] }],
    request: { params: uuidParamSchema },
    responses: {
      200: {
        description: "Lấy thông tin mô hình AI thành công",
      },
      404: { description: "Không tìm thấy mô hình AI" },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/ai-models",
    tags: ["AI Models"],
    summary: "Đăng ký mô hình AI mới (YOLO, Tracker,...)",
    security: [{ BearerAuth: [] }],
    request: {
      body: {
        content: {
          "application/json": { schema: createAiModelSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Đăng ký mô hình AI thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "post",
    path: "/ai-models/{id}/versions",
    tags: ["AI Models"],
    summary: "Đăng ký phiên bản mới cho mô hình AI (kèm metrics và weights)",
    security: [{ BearerAuth: [] }],
    request: {
      params: uuidParamSchema,
      body: {
        content: {
          "application/json": { schema: createAiModelVersionSchema },
        },
      },
    },
    responses: {
      201: {
        description: "Đăng ký phiên bản mô hình thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "patch",
    path: "/ai-models/{id}/versions/{versionId}/deploy",
    tags: ["AI Models"],
    summary:
      "Triển khai (DEPLOYED) phiên bản mô hình AI và đồng bộ sự kiện sang AI Runtime Service",
    security: [{ BearerAuth: [] }],
    request: { params: modelVersionParamSchema },
    responses: {
      200: {
        description:
          "Triển khai phiên bản mô hình thành công kèm trạng thái đồng bộ AI Runtime (aiRuntimeSync)",
        content: {
          "application/json": {
            schema: z.object({
              success: z.boolean().openapi({ example: true }),
              message: z.string().openapi({
                example: "AI Model version deployed successfully",
              }),
              data: z.object({
                id: z.string().uuid(),
                modelId: z.string().uuid(),
                version: z.string().openapi({ example: "2.0.0" }),
                modelPath: z.string().nullable(),
                framework: z.string().openapi({ example: "PyTorch" }),
                inputSize: z.string().openapi({ example: "640x640" }),
                status: z.string().openapi({ example: "DEPLOYED" }),
                deployedAt: z.string().nullable(),
                createdAt: z.string(),
                aiRuntimeSync: z.object({
                  status: z
                    .enum(["SYNCED", "EVENT_PUBLISHED", "FAILED", "SKIPPED"])
                    .openapi({ example: "SYNCED" }),
                  channel: z
                    .enum(["HTTP_AND_REDIS", "HTTP", "REDIS", "NONE"])
                    .openapi({ example: "HTTP" }),
                  synced: z.boolean().openapi({ example: true }),
                  eventName: z
                    .string()
                    .openapi({ example: "ppe.ai_model.deployed" }),
                  targetUrl: z
                    .string()
                    .optional()
                    .openapi({ example: "http://localhost:8000/api/live/sync" }),
                  httpStatus: z.number().nullable().optional(),
                  redisPublished: z.boolean().optional(),
                  syncedAt: z.string(),
                  message: z.string(),
                }),
              }),
            }),
          },
        },
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/by-site",
    tags: ["Reporting & Statistics"],
    summary: "Lấy tổng hợp thống kê sự cố phân tách theo từng công trường trong 1 yêu cầu",
    security: [{ BearerAuth: [] }],
    request: { query: siteBreakdownFilterSchema },
    responses: {
      200: {
        description: "Danh sách thống kê theo từng công trường",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/by-zone",
    tags: ["Reporting & Statistics"],
    summary: "Lấy tổng hợp vi phạm phân tách theo từng khu vực làm việc",
    security: [{ BearerAuth: [] }],
    request: { query: zoneBreakdownFilterSchema },
    responses: {
      200: {
        description: "Danh sách thống kê theo từng khu vực",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "patch",
    path: "/reports/templates/{id}",
    tags: ["Report Templates"],
    summary: "Cập nhật hoặc bật/tắt trạng thái ACTIVE/INACTIVE của mẫu báo cáo (Chỉ ADMIN)",
    security: [{ BearerAuth: [] }],
    request: {
      params: uuidParamSchema,
      body: {
        content: {
          "application/json": {
            schema: updateReportTemplateSchema,
          },
        },
      },
    },
    responses: {
      200: {
        description: "Cập nhật mẫu báo cáo thành công",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/history/counts",
    tags: ["Reports & Exports"],
    summary: "Lấy tổng số lượng hồ sơ báo cáo theo loại và trạng thái trong 1 truy vấn",
    security: [{ BearerAuth: [] }],
    request: { query: reportHistoryCountsQuerySchema },
    responses: {
      200: {
        description: "Số lượng hồ sơ báo cáo theo danh mục",
      },
    },
  });

  openapiRegistry.registerPath({
    method: "get",
    path: "/reports/{id}/snapshot",
    tags: ["Reports & Exports"],
    summary: "Lấy dữ liệu snapshot JSON bất biến của báo cáo cho chế độ xem trực quan",
    security: [{ BearerAuth: [] }],
    request: {
      params: uuidParamSchema,
      query: reportContentQuerySchema,
    },
    responses: {
      200: {
        description: "Snapshot số liệu bất biến của báo cáo",
      },
    },
  });

  // ── Diagnostics & Health Endpoints ─────────────────────────────────────────

  openapiRegistry.registerPath({
    method: "get",
    path: "/statistics/health",
    tags: ["Health & Diagnostics"],
    summary: "Kiểm tra trạng thái sẵn sàng của dịch vụ báo cáo & phân tích",
    responses: {
      200: {
        description: "Dịch vụ hoạt động bình thường",
        content: {
          "application/json": {
            schema: z.object({
              status: z.string().openapi({ example: "ok" }),
              service: z.string().openapi({ example: "reporting-service" }),
              checks: z.object({
                database: z.string().openapi({ example: "up" }),
              }),
              timestamp: z.string().datetime(),
              uptime: z.number(),
            }),
          },
        },
      },
    },
  });
}
