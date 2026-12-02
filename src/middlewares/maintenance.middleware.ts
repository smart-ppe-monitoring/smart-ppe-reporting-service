import { Request, Response, NextFunction } from "express";
import { AppError } from "../common/errors/app-error";
import { ERROR_CODE } from "../common/errors/error-code";
import { ROLES } from "../common/constants/role.constant";
import { PERMISSIONS } from "../common/constants/permission.constant";
import { getSharedRateLimitRedisClient } from "./rate-limit.middleware";

export interface MaintenanceGuardOptions {
  isMaintenanceMode?: boolean | (() => boolean | Promise<boolean>);
  exemptPaths?: (string | RegExp)[];
}

const DEFAULT_EXEMPT_PATHS: (string | RegExp)[] = [
  "/health",
  "/health/live",
  /^\/api\/v1\/(reports|statistics|ai-models)\/health/,
  /^\/(reports|statistics|ai-models)\/health/,
  /^\/openapi\.json/,
  /^\/api\/v1\/reports\/openapi\.json/,
];

/**
 * Maintenance Guard Middleware (post-auth):
 * Chặn các yêu cầu truy cập khi hệ thống đang ở trạng thái bảo trì (HTTP 503 SERVICE_UNAVAILABLE)
 * Miễn trừ cho các endpoint health check và người dùng có vai trò ADMIN hoặc quyền MAINTENANCE_BYPASS / MAINTENANCE_MANAGE.
 */
export function maintenanceGuard(options?: MaintenanceGuardOptions) {
  const exemptPaths = options?.exemptPaths ?? DEFAULT_EXEMPT_PATHS;

  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      let isMaintenance = false;

      if (typeof options?.isMaintenanceMode === "function") {
        isMaintenance = await options.isMaintenanceMode();
      } else if (typeof options?.isMaintenanceMode === "boolean") {
        isMaintenance = options.isMaintenanceMode;
      } else if (
        process.env.MAINTENANCE_MODE === "true" ||
        process.env.MAINTENANCE_ENABLED === "true"
      ) {
        isMaintenance = true;
      } else {
        const redis = getSharedRateLimitRedisClient();
        if (redis) {
          try {
            const raw = await redis.get("system:maintenance");
            if (raw) {
              const parsed = JSON.parse(raw);
              if (parsed?.enabled === true || parsed?.status === "MAINTENANCE") {
                isMaintenance = true;
              }
            }
          } catch {
            // Lỗi đọc Redis không chặn luồng thông thường
          }
        }
      }

      if (!isMaintenance) {
        return next();
      }

      const path = req.originalUrl || req.url || req.path || "";
      const isExempt = exemptPaths.some((pattern) => {
        if (typeof pattern === "string") {
          return path.startsWith(pattern) || path === pattern;
        }
        return pattern.test(path);
      });

      if (isExempt) {
        return next();
      }

      const isAdmin =
        req.user?.role === ROLES.ADMIN ||
        req.user?.role === "ADMIN" ||
        req.user?.permissions?.includes(PERMISSIONS.MAINTENANCE_BYPASS) ||
        req.user?.permissions?.includes(PERMISSIONS.MAINTENANCE_MANAGE);

      if (isAdmin) {
        return next();
      }

      next(
        new AppError(
          "Hệ thống đang được bảo trì để nâng cấp dịch vụ. Vui lòng quay lại sau.",
          503,
          ERROR_CODE.SYSTEM_MAINTENANCE,
        ),
      );
    } catch (err) {
      next(err);
    }
  };
}
