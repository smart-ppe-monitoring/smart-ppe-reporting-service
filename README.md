# smart-ppe-reporting-service

Dynamic compliance statistics, scheduled/on-demand report generation (CSV, Excel, PDF), AI telemetry rollup, and AI Model Registry (`:8894` · `ppe_reporting_db`) for **Smart PPE Monitoring**.

> Part of [`smart-ppe-monitoring`](https://github.com/smart-ppe-monitoring). See [`smart-ppe-infra`](https://github.com/smart-ppe-monitoring/smart-ppe-infra) ([Vietnamese overview](https://github.com/smart-ppe-monitoring/smart-ppe-infra/blob/develop/README.vi.md)) and [ADR-003: Data-Driven Safety Rule Catalog & 3-Tier Inheritance](https://github.com/smart-ppe-monitoring/smart-ppe-infra/blob/develop/docs/adr/003-data-driven-safety-rule-catalog-and-inheritance.md).

## Ownership & Responsibilities

- **Port / Database:** `:8894` · PostgreSQL 16 (`ppe_reporting_db`, Prisma ORM, native UUIDv7 PKs)
- **Dynamic Analytics:** Aggregates compliance metrics dynamically by `(ruleCategory, violationType, zoneId, modelVersionId)` returning `breakdown[]` series enriched with catalog metadata.
- **Export Engines:** Generates downloadable CSV, Excel, and PDF compliance reports with owner/admin anti-IDOR download authorization.
- **AI Model Governance:** Manages `AiModelVersion` lifecycle and `capabilities` (`supportedClasses[]`, `supportedRuleCodes[]`) synced with Site Service and AI Worker.
- **AI Telemetry:** Weighted P95/E2E latency rollup endpoints and internal daily aggregation hooks secured with `INTERNAL_SERVICE_TOKEN`.

## Local Setup & Verification

```bash
pnpm install
cp .env.example .env
pnpm run prisma:generate
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm dev
```

```bash
pnpm exec tsc --noEmit
pnpm run build
pnpm test
```
