## Northfield Global Release & Marketplace Readiness Gate (MANDATORY)

Every app, extension, actor, worker, or mobile build MUST pass **`nf-gate`** before you deploy to production, write `APP_STORE_SUBMISSION.md`, or claim it is "ready for review/submission":

1. **Zero-Token CLI First (`nf-gate`):**
   - Run `nf-gate full --dir "<repo>"` (and `nf-gate probe --url "<https://...>" --dir "<repo>"` after container deploy, before `shopify app deploy`).
   - A `PreToolUse` hook mechanically blocks production deploy CLIs (`shopify app deploy`, `forge deploy -e production`, `wix publish`, `mapps code:push`, `zcli apps:*`, `apify push`, `firebase deploy`, `wrangler/cf deploy`, `gradlew bundleRelease`, `gh release create`) and submission docs unless `.release-gate/verdict.json` is `PASS` and matches the exact current source-tree SHA-256 fingerprint.
   - Ensure every git repository has `.github/workflows/release-gate.yml` (`nf-gate init --dir "<repo>"`) and `.release-gate/` in `.gitignore`.

2. **Embedded Iframe, Action & Data-Sync Golden Rules:**
   - **Never use native HTML `<form method="post">`** in embedded iframe apps (Shopify, Monday, Wix, Zendesk). Third-party cookies are blocked in cross-origin iframes and App Bridge / host SDKs only inject `Authorization: Bearer <jwt>` into `window.fetch` / XHR — native `<form>` posts send zero auth and fail with **HTTP 400**. Always use React Router `<Form>` / `<fetcher.Form>` / `useSubmit` or `fetch()`.
   - **Every route & interactive control must pass live Playwright crawling** with `0` HTTP `>= 400`, `0` ErrorBoundaries (`"<App> encountered an error"`, `"Unexpected Server Error"`), and `0` uncaught `pageerror` in both empty-account and seeded states.
   - **Dual-DB & Webhook Idempotency:** Keep `prisma/schema.prisma` and `prisma/schema.postgresql.prisma` 100% identical in models/fields; webhooks must return `401` on invalid HMAC and handle duplicate webhook IDs idempotently (`200`, never Prisma `P2002` `500`).
   - **Cloud Run Health Paths:** Never rely externally on `/healthz` (`*.run.app` GFE blocks `/*z` with 404); always expose `/api/health`.

3. **Multi-Model Quota-Preserving QA Routing:**
   - **Never burn Carbon/Opus or fan out multi-agent waves onto Claude** (the Claude quota pool drains in minutes under parallel loops).
   - Always run `nf-gate full` (`0` LLM tokens) first and read `.release-gate/report.md` directly instead of scanning whole codebases.
   - Route mechanical schema/manifest/workflow/metadata fixes to `Model="flash_lite"` (Gemini 4 Hydrogen, ~20× cheaper) and standard UI/E2E/test fixes to `Model="flash"` (Gemini 4 Neon), reserving at most 1 surgical `Claude Sonnet (Low)` or primary session for non-obvious architectural root causes.
