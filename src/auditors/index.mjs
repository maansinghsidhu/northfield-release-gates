import { auditApify } from "./apify.mjs";
import { auditAtlassianForge } from "./atlassian-forge.mjs";
import { auditCommon } from "./common.mjs";
import { auditIframeSaas } from "./iframe-saas.mjs";
import { auditShopify } from "./shopify.mjs";
import { auditWebMobile } from "./web-mobile.mjs";

export async function runStaticAudit(target) {
  const { dir, surfaces = [] } = target;
  const findings = [...auditCommon(dir)];
  const commonFailed = findings.some((f) => f.severity === "ERROR");
  const surfaceResults = {};

  for (const surface of surfaces) {
    let sFindings = [];
    if (surface === "shopify") sFindings = auditShopify(dir);
    else if (surface === "atlassian-forge") sFindings = auditAtlassianForge(dir);
    else if (surface === "monday" || surface === "wix" || surface === "zendesk") sFindings = auditIframeSaas(dir, surface);
    else if (surface === "apify") sFindings = auditApify(dir);
    else if (surface === "web-firebase" || surface === "android" || surface === "cloudflare-worker" || surface === "node-web") {
      sFindings = auditWebMobile(dir, surface);
    }

    findings.push(...sFindings);
    const hasErr = commonFailed || sFindings.some((f) => f.severity === "ERROR");
    surfaceResults[surface] = hasErr ? "FAIL" : "PASS";
  }

  const ok = !findings.some((f) => f.severity === "ERROR");
  return { ok, surfaceResults, findings };
}
