export async function runLiveProbe(baseUrl, { surface = "shopify", webhookPath = "/webhooks/compliance" } = {}) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const checks = [];

  async function probeGet(pathname, { allowStatuses = [200], requireHeader = null } = {}) {
    const fullUrl = `${cleanBase}${pathname}`;
    try {
      const res = await fetch(fullUrl, { redirect: "manual" });
      let ok = allowStatuses.includes(res.status);
      let detail = `HTTP ${res.status}`;
      if (ok && requireHeader) {
        const hv = res.headers.get(requireHeader.name) || "";
        if (!requireHeader.pattern.test(hv)) {
          ok = false;
          detail = `Missing/invalid ${requireHeader.name} header (got '${hv}')`;
        }
      }
      checks.push({ url: pathname, status: res.status, ok, detail });
    } catch (err) {
      checks.push({ url: pathname, status: 0, ok: false, detail: err.message });
    }
  }

  // 1. Health endpoint (prefer /api/health to avoid Cloud Run GFE /*z 404 trap, fall back to /)
  await probeGet("/api/health", { allowStatuses: [200] });
  if (!checks[0].ok) {
    checks.pop();
    await probeGet("/", { allowStatuses: [200, 302, 307] });
  }

  if (surface === "shopify") {
    for (const legal of ["/privacy", "/terms", "/support"]) {
      await probeGet(legal, { allowStatuses: [200] });
    }

    // Embedded /app endpoint must never 5xx and should either challenge auth (200/302/400/401/410) or set frame-ancestors
    await probeGet("/app", { allowStatuses: [200, 302, 400, 401] });

    // Live webhook must reject tampered HMAC with 401/403/400 (never 200 or 500!)
    try {
      const whRes = await fetch(`${cleanBase}${webhookPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Topic": "customers/data_request",
          "X-Shopify-Shop-Domain": "probe-check.myshopify.com",
          "X-Shopify-Hmac-Sha256": "invalid_probe_hmac==",
        },
        body: JSON.stringify({ probe: true }),
      });
      const whOk = whRes.status === 401 || whRes.status === 403 || whRes.status === 400;
      checks.push({
        url: `POST ${webhookPath} (tampered HMAC)`,
        status: whRes.status,
        ok: whOk,
        detail: whOk ? `Rejected tampered HMAC (${whRes.status})` : `Expected 401 on tampered HMAC, got ${whRes.status}`,
      });
    } catch (err) {
      checks.push({ url: `POST ${webhookPath}`, status: 0, ok: false, detail: err.message });
    }
  }

  const ok = checks.every((c) => c.ok);
  return { ok, url: cleanBase, checks };
}
