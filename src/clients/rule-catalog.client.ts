import {
  DEFAULT_SEED_RULE_CATALOG,
  RULE_CATALOG_REDIS_CHANNELS,
  SafetyRuleCatalogItem,
} from "../common/constants/rule-catalog.constant";
import { GATEWAY_HEADERS } from "../common/constants/gateway.constant";
import { envConfig } from "../config/env.config";
import { fetchInternalService } from "../common/helpers/http-client.helper";

const CACHE_TTL_MS = 5 * 60_000;

export class RuleCatalogClient {
  private cache: { items: SafetyRuleCatalogItem[]; expiresAt: number } | null = null;
  private subscriber: any = null;

  public clearCache(): void {
    this.cache = null;
  }

  public initSubscriber(subscriber: any): void {
    this.subscriber = subscriber;
    if (!subscriber || typeof subscriber.subscribe !== "function") return;
    try {
      const p = subscriber.subscribe(RULE_CATALOG_REDIS_CHANNELS.CATALOG_UPDATED);
      if (p && typeof p.catch === "function") p.catch(() => {});
      if (typeof subscriber.on === "function") {
        subscriber.on("message", (channel: string) => {
          if (channel === RULE_CATALOG_REDIS_CHANNELS.CATALOG_UPDATED) {
            this.clearCache();
          }
        });
      }
    } catch {
      // Optional Redis Pub/Sub
    }
  }

  public async closeSubscriber(): Promise<void> {
    if (!this.subscriber) return;
    try {
      if (typeof this.subscriber.quit === "function") {
        await this.subscriber.quit();
      }
    } catch {
      // Ignore close error
    }
    this.subscriber = null;
  }

  async getCatalogMap(forceRefresh = false): Promise<Map<string, SafetyRuleCatalogItem>> {
    const items = await this.getCatalog(forceRefresh);
    return new Map(items.map((item) => [item.code.toUpperCase(), item]));
  }

  async getCatalog(forceRefresh = false): Promise<SafetyRuleCatalogItem[]> {
    if (!forceRefresh && this.cache && Date.now() < this.cache.expiresAt) {
      return this.cache.items;
    }

    const token = envConfig.internalService?.token?.trim();
    const baseUrl = (envConfig.site?.serviceUrl || "").replace(/\/+$/, "");

    if (baseUrl && token) {
      try {
        const res = await fetchInternalService<any>(
          `${baseUrl}/api/v1/safety-rules/internal/catalog?includeArchived=true`,
          {
            headers: {
              [GATEWAY_HEADERS.INTERNAL_SERVICE_TOKEN]: token,
            },
            timeoutMs: 3000,
          },
        );
        const rows = Array.isArray(res?.data)
          ? res.data
          : Array.isArray(res?.data?.data)
            ? res.data.data
            : null;
        const validRows = rows?.filter(
          (item: any) =>
            item &&
            typeof item.code === "string" &&
            typeof item.displayNameVi === "string",
        );
        if (res?.ok && validRows && validRows.length > 0) {
          this.cache = {
            items: validRows as SafetyRuleCatalogItem[],
            expiresAt: Date.now() + CACHE_TTL_MS,
          };
          return this.cache.items;
        }
      } catch {
        // Graceful fallback below
      }
    }

    if (this.cache?.items?.length) {
      return this.cache.items;
    }

    const fallback = DEFAULT_SEED_RULE_CATALOG.map((item) => ({ ...item }));
    this.cache = {
      items: fallback,
      expiresAt: Date.now() + 30_000,
    };
    return fallback;
  }

  resolveDisplayName(
    code: string,
    catalogMap: Map<string, SafetyRuleCatalogItem>,
    locale: "vi" | "en" = "vi",
  ): string {
    const upper = code.trim().toUpperCase();
    if (upper === "MULTI_VIOLATION") {
      return locale === "vi" ? "Đa vi phạm" : "Multi-violation";
    }
    const meta = catalogMap.get(upper);
    if (meta) {
      return locale === "vi" ? meta.displayNameVi : meta.displayNameEn;
    }
    return upper;
  }
}

export const ruleCatalogClient = new RuleCatalogClient();
