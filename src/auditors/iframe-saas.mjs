import fs from "node:fs";
import path from "node:path";
import { walkSourceFiles } from "./common.mjs";

export function auditIframeSaas(targetDir, surface) {
  const findings = [];

  if (surface === "zendesk") {
    const manifestPath = path.join(targetDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
      findings.push({
        severity: "ERROR",
        surface: "zendesk",
        ruleId: "ZENDESK_MANIFEST_MISSING",
        file: "manifest.json",
        message: "Missing Zendesk manifest.json.",
      });
    } else {
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        if (!m.name || !m.version || !m.defaultLocale || !m.location) {
          findings.push({
            severity: "ERROR",
            surface: "zendesk",
            ruleId: "ZENDESK_MANIFEST_INVALID",
            file: "manifest.json",
            message: "Zendesk manifest.json must define name, version, defaultLocale, and location.",
          });
        }
      } catch (err) {
        findings.push({
          severity: "ERROR",
          surface: "zendesk",
          ruleId: "ZENDESK_MANIFEST_INVALID",
          file: "manifest.json",
          message: `Invalid JSON in manifest.json: ${err.message}`,
        });
      }
    }
  }

  // Check for native <form method="post"> without JS interception in iframe apps (Monday / Wix / Zendesk)
  const files = walkSourceFiles(targetDir, { includeTests: false }).filter((f) => /\.(tsx|jsx)$/.test(f.rel));
  for (const f of files) {
    const txt = fs.readFileSync(f.full, "utf8");
    const tags = txt.match(/<form\b[^>]*>/g) || [];
    for (const tag of tags) {
      if (/\bmethod\s*=\s*["']?post["']?/i.test(tag) && !/\bonSubmit\s*=/.test(tag)) {
        findings.push({
          severity: "ERROR",
          surface,
          ruleId: "IFRAME_UNINTERCEPTED_FORM_POST",
          file: f.rel,
          message: `Native <form method="post"> without onSubmit handler inside ${surface} iframe app loses session token auth when 3rd-party cookies are blocked.`,
        });
      }
    }
  }

  return findings;
}
