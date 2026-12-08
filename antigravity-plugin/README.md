# Northfield Global Release Gate Plugin (`release-gate`)

Global Antigravity plugin enforcing zero-4xx/5xx, zero-ErrorBoundary, iframe-accurate E2E verification and marketplace compliance across all Northfield Software LTD products.

## Components
- **`hooks.json` + `scripts/release_gate_hook.py`:** `PreToolUse` and `Stop` enforcer validating `.release-gate/verdict.json` (`PASS` + live SHA-256 `treeFingerprint` match + `liveProbe` before `shopify app deploy`).
- **`rules/AGENTS.md`:** Always-on global release constitution & multi-model quota routing rules.
- **`skills/release-readiness-gate`:** `nf-gate` CLI execution & custom `.release-gate/scenarios.mjs` runbook.
- **`skills/marketplace-review-checklists`:** Reviewer rejection checklists for Shopify, Atlassian Forge, Monday/Wix/Zendesk, Apify, Web/Firebase/Workers, and Google Play.
