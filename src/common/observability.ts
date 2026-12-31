import { createStructuredLogger } from "./helpers/structured-logger.helper";
import { createServiceMetrics } from "./helpers/metrics.helper";

export const SERVICE_NAME = "reporting-service";

export const serviceLogger = createStructuredLogger(SERVICE_NAME);
export const serviceMetrics = createServiceMetrics(SERVICE_NAME);
