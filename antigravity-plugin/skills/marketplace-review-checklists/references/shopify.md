# Shopify App Store Pre-Submission Checklist

1. **Requirement 2.1.1 — Zero 4xx/5xx or ErrorBoundaries on Core Controls:**
   - Every mutation MUST go through React Router `<Form>` / `<fetcher.Form>` / `useSubmit` or `window.fetch` so App Bridge v4 attaches `Authorization: Bearer <id_token>`. Native `<form method="post">` sends zero auth in cross-origin iframes (3rd-party cookies blocked) -> instant **HTTP 400** -> `"Unexpected Server Error"`.
   - Test both **brand-new empty shop state** (0 rows in DB) AND **populated shop state** across every route (`NavMenu` client-side clicks without `?id_token=` in URL).
   - Invalid form input must return inline Polaris `<Banner tone="critical">` / field errors (`200`/`422` handled in component `useActionData`), never throwing an unhandled `Response(400)` into `ErrorBoundary`.
2. **Synchronize Data Accurately:**
   - All GraphQL queries/mutations must target a current supported Admin API version (`2025-*` / `2026-*`) and check `userErrors`.
   - Webhooks (`fulfillments/create`, `refunds/create`, `products/update`, `app_subscriptions/update`, `app/uninstalled`) must verify `X-Shopify-Hmac-Sha256` (`401` on tamper) and handle duplicate deliveries idempotently (`upsert` / `X-Shopify-Webhook-Id` dedup — never crash with Prisma `P2002`).
   - `prisma/schema.prisma` and `prisma/schema.postgresql.prisma` must match 100%, and `prisma db push --schema=prisma/schema.postgresql.prisma` must be applied to Cloud SQL **before** or **during** Cloud Run container rollout.
3. **TOML, App Proxy, Billing & Cloud Run:**
   - If `[app_proxy]` is declared in `shopify.app.toml`, `write_app_proxy` MUST be in `[access_scopes].scopes`.
   - Mandatory GDPR compliance topics (`customers/data_request`, `customers/redact`, `shop/redact`) must be declared in `shopify.app.toml`.
   - Expose `/api/health` (never rely externally on `*.run.app/healthz`, which Google Front End blocks with 404).
   - Public `/privacy`, `/terms`, and `/support` routes must return `200` without requiring Shopify auth.
