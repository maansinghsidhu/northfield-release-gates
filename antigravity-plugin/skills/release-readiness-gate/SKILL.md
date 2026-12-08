---
name: release-readiness-gate
description: Mandatory pre-submission and pre-deploy verification workflow using `nf-gate` across Shopify, Atlassian Forge, monday.com, Wix, Zendesk, Apify, Firebase/Cloudflare, and Google Play. Use before deploying to production, writing submission docs, or auditing an app for broken buttons, HTTP 400/500 errors, ErrorBoundaries, or data-sync bugs.
---

# Release Readiness Gate (`nf-gate`)

Never trust `tsc && vitest && build` alone. Use `nf-gate` to execute static marketplace contract checks, production builds, iframe-accurate Playwright route/button/form mutation crawls, webhook HMAC idempotency checks, and live HTTPS probes at **0 LLM tokens** before spending model context.

## Standard Verification Sequence

1. **Install / Wire Reusable GitHub CI (if `.github/workflows/release-gate.yml` is missing):**
   ```powershell
   nf-gate init --dir "<repo-path>"
   ```
2. **Run Full Local Gate (`audit` -> `build` -> `crawl`):**
   ```powershell
   nf-gate full --dir "<repo-path>"
   ```
   - For monorepos or nested apps: `nf-gate full --dir "<repo-path>" --target "<subdir>"`
   - For hybrid Firebase + Android repos when testing web only: `nf-gate full --dir "<repo-path>" --surface web-firebase`
3. **Inspect `.release-gate/report.md` (Do NOT re-scan the whole repo):**
   - Read `<repo-path>/.release-gate/report.md` directly.
   - Fix every `[ERROR]` at its root cause (follow `systematic-debugging`), add a regression test or `.release-gate/scenarios.mjs` assertion, and re-run `nf-gate full` until `status: "PASS"`.
4. **Deploy Container & Run Live Production Probe (Required before `shopify app deploy`):**
   ```powershell
   # After container deploy (e.g. gcloud run deploy):
   nf-gate probe --url "https://<live-domain>" --dir "<repo-path>"
   ```
   Once `liveProbe.status == "PASS"` is recorded in `.release-gate/verdict.json` for the exact current `treeFingerprint`, `release_gate_hook.py` unlocks `shopify app deploy` and `APP_STORE_SUBMISSION.md`.

## Writing Repo-Specific Mutation & Sync Scenarios (`.release-gate/scenarios.mjs`)

For core business workflows (e.g. creating a packaging box, mapping a SKU, calculating tariffs/void-space, exporting PDF/CSV, syncing settings), add `<repo>/.release-gate/scenarios.mjs`:

```javascript
export default async function runScenarios({ page, baseUrl, entryUrl }) {
  // Navigate via client-side UI (no ?id_token= in sub-route URL!)
  await page.click('a[href="/app/packaging"]');
  await page.waitForLoadState("networkidle");
  // Submit real mutation and verify persistence after reload
}
```

## Multi-Model Quota Discipline During QA

- Run `nf-gate` CLI first (`0` tokens).
- Use `Model="flash_lite"` (Hydrogen) subagents for manifest/schema/TOML/legal/workflow fixes.
- Use `Model="flash"` (Neon) for standard route/action/test fixes.
- Keep Claude usage minimal (at most 1 surgical low-effort turn when needed—Claude's pool drains in minutes).
