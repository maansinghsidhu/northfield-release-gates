# monday.com, Wix & Zendesk Marketplace Pre-Submission Checklist

1. **monday.com Apps (`StageGate`):**
   - Never rely on cookies inside board/item views; obtain short-lived session JWTs via `monday.get("sessionToken")` and pass `Authorization: Bearer <token>` on every API request.
   - Webhook endpoints MUST immediately echo `{ "challenge": req.body.challenge }` with HTTP 200 when `challenge` is present.
2. **Wix App Market (`BookingsFlow`):**
   - Verify Wix instance / OAuth tokens server-side on every backend endpoint; never trust unverified query params.
   - Dashboard pages, modals, and site widgets must render usable empty states on newly installed sites with zero bookings/items.
3. **Zendesk Marketplace (`VaultFlow`):**
   - `zcli apps:validate` must pass with 0 errors.
   - External API keys/tokens in `manifest.json` `parameters` must use `"secure": true` and `client.request({ secure: true })` (`{{setting.apiToken}}`) so credentials are never readable in browser DevTools.
