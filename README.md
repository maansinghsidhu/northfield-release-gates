# Northfield Release Gates (`nf-gate`)

Central verification CLI and reusable GitHub Actions (`workflow_call`) for **Northfield Software LTD** across Shopify Embedded Apps, Atlassian Forge, monday.com, Wix, Zendesk, Apify Actors, Cloudflare Workers, Firebase/Capacitor Web Apps, and Android/Google Play.

## What `nf-gate` Enforces

1. **Static & Marketplace Contract Audit (`nf-gate audit`):**
   - **Shopify:** Bans native `<form method="post">` inside embedded routes (which bypass App Bridge `window.fetch` Bearer JWT injection and trigger HTTP 400 in cross-origin Admin iframes), checks `[app_proxy]` -> `write_app_proxy` scope parity, mandatory GDPR compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`), dual-Prisma `schema.prisma` vs `schema.postgresql.prisma` model/field AST parity, and Cloud Run `/*z` `/healthz` 404 traps.
   - **Atlassian Forge / Monday / Wix / Zendesk / Apify / Firebase / Android:** Manifest & schema validation, legal policy checks, open Firestore wildcard rule bans, placeholder package ID bans, and hardcoded secret scans.
2. **Build, Typecheck & Unit Tests:** Runs `typecheck`, `test`, `build`, and real PostgreSQL 16 schema deployment in CI.
3. **Playwright Iframe-Accurate Route, Action & Webhook Sync Crawler (`nf-gate crawl`):**
   - Boots the **production build** with an outbound Admin GraphQL contract mock, blocks cookies, injects `Authorization: Bearer <jwt>` strictly on `window.fetch` / `XMLHttpRequest` (matching App Bridge v4), crawls routes and submits controls/forms, and fails on **any** HTTP `>= 400`, ErrorBoundary crash string (`"encountered an error"`, `"Unexpected Server Error"`), uncaught `pageerror`, or non-idempotent/unauthenticated webhook handler.
4. **Live HTTPS Production Probe (`nf-gate probe --url <https://...>`):**
   - Verifies live `/api/health`, `/privacy`, `/terms`, `/support`, `/app`, and tampered-HMAC `401` rejection before marketplace version submission.
5. **Cryptographic Tree Verdict (`.release-gate/verdict.json`):**
   - Binds `PASS` to the exact SHA-256 `treeFingerprint` of all source files so editing a single byte invalidates stale stamps.
