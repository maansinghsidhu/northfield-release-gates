# Atlassian Marketplace (Forge) Pre-Submission Checklist

1. **Manifest & Permissions (`manifest.yml`):**
   - `app.id` must be a valid `ari:cloud:ecosystem::app/...` ARN.
   - Least-privilege `permissions.scopes` and explicit `permissions.external.fetch.backend` / `client` egress declarations (`forge lint` returns 0 errors and 0 warnings).
2. **Custom UI & Resolver Reliability:**
   - All `@forge/bridge` `invoke()` calls must handle loading, empty-state, and resolver error responses gracefully inside UI banners — never leaving an infinite spinner or uncaught promise rejection.
   - Forge Storage keys must handle missing/first-install values without `TypeError` crashes.
3. **Marketplace Legal & Trust Docs:**
   - `PRIVACY.md`, `SECURITY.md`, `TERMS.md`, and `SUPPORT` contact (`maanindersinghsidhu@gmail.com` / `Northfield Software LTD`) must exist and match public GitHub Pages URLs.
