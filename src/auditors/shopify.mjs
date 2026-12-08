import fs from "node:fs";
import path from "node:path";
import { walkSourceFiles } from "./common.mjs";

function parsePrismaModels(schemaText) {
  const models = new Map();
  const blockRe = /\bmodel\s+(\w+)\s*\{([^}]*)\}/g;
  let match;
  while ((match = blockRe.exec(schemaText)) !== null) {
    const modelName = match[1];
    const body = match[2];
    const fields = new Map();
    for (const rawLine of body.split(/\r?\n/)) {
      const line = rawLine.replace(/\/\/.*$/, "").trim();
      if (!line || line.startsWith("@@")) continue;
      const parts = line.split(/\s+/);
      if (parts.length >= 2) {
        fields.set(parts[0], parts[1]);
      }
    }
    models.set(modelName, fields);
  }
  return models;
}

export function auditShopify(targetDir) {
  const findings = [];
  const tomlPath = path.join(targetDir, "shopify.app.toml");
  if (!fs.existsSync(tomlPath)) {
    findings.push({
      severity: "ERROR",
      surface: "shopify",
      ruleId: "SHOPIFY_TOML_MISSING",
      file: "shopify.app.toml",
      message: "Missing shopify.app.toml at project root.",
    });
    return findings;
  }

  const toml = fs.readFileSync(tomlPath, "utf8");

  // 1. [app_proxy] requires write_app_proxy scope (Shopify API 2026-10+ deploy rejection)
  const hasAppProxy = /^\s*\[app_proxy\]/m.test(toml);
  const scopesMatch = toml.match(/^\s*scopes\s*=\s*"([^"]*)"/m);
  const scopes = (scopesMatch?.[1] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (hasAppProxy && !scopes.includes("write_app_proxy")) {
    findings.push({
      severity: "ERROR",
      surface: "shopify",
      ruleId: "SHOPIFY_PROXY_SCOPE_MISSING",
      file: "shopify.app.toml",
      message: "[app_proxy] is configured without 'write_app_proxy' in [access_scopes].scopes (rejected by Shopify Partner API).",
    });
  }

  // 2. Mandatory GDPR compliance webhooks
  const requiredCompliance = ["customers/data_request", "customers/redact", "shop/redact"];
  const missingCompliance = requiredCompliance.filter((topic) => !toml.includes(topic));
  if (missingCompliance.length > 0) {
    findings.push({
      severity: "ERROR",
      surface: "shopify",
      ruleId: "SHOPIFY_GDPR_WEBHOOKS_MISSING",
      file: "shopify.app.toml",
      message: `Missing mandatory GDPR compliance webhook subscriptions in shopify.app.toml: ${missingCompliance.join(", ")}.`,
    });
  }

  // 3. Native lowercase <form method="post"> inside embedded app routes/components (bypasses App Bridge fetch Bearer token -> HTTP 400!)
  const appDir = path.join(targetDir, "app");
  if (fs.existsSync(appDir)) {
    const jsxFiles = walkSourceFiles(appDir, { includeTests: false }).filter((f) => /\.(tsx|jsx)$/.test(f.rel));
    for (const jf of jsxFiles) {
      const txt = fs.readFileSync(jf.full, "utf8");
      const matches = txt.match(/<form\b[^>]*>/g) || [];
      if (matches.some((tag) => /\bmethod\s*=\s*["']?post["']?/i.test(tag))) {
        findings.push({
          severity: "ERROR",
          surface: "shopify",
          ruleId: "SHOPIFY_NATIVE_FORM_POST",
          file: `app/${jf.rel}`,
          message:
            "Native HTML <form method='post'> in embedded Shopify code bypasses App Bridge window.fetch Bearer JWT injection and causes HTTP 400 in cross-origin Admin iframes. Use React Router <Form>, <fetcher.Form>, or useSubmit.",
        });
      }
    }
  }

  // 4. App Bridge v4 script check in app/root.{tsx,jsx} or app/routes/app.{tsx,jsx}
  const rootCandidates = [
    path.join(targetDir, "app", "root.tsx"),
    path.join(targetDir, "app", "root.jsx"),
    path.join(targetDir, "app", "routes", "app.tsx"),
    path.join(targetDir, "app", "routes", "app.jsx"),
  ];
  const rootTxt = rootCandidates
    .filter((p) => fs.existsSync(p))
    .map((p) => fs.readFileSync(p, "utf8"))
    .join("\n");
  if (
    rootTxt &&
    !rootTxt.includes("shopifycloud/app-bridge.js") &&
    !rootTxt.includes("@shopify/shopify-app-react-router/react")
  ) {
    findings.push({
      severity: "ERROR",
      surface: "shopify",
      ruleId: "SHOPIFY_APP_BRIDGE_MISSING",
      file: "app/root.tsx",
      message: "Missing App Bridge v4 CDN script (shopifycloud/app-bridge.js) or @shopify/shopify-app-react-router/react <AppProvider>.",
    });
  }

  // 5. Dual Prisma Schema Drift (schema.prisma vs schema.postgresql.prisma — models, fields, AND field types)
  const sqliteSchema = path.join(targetDir, "prisma", "schema.prisma");
  const pgSchema = path.join(targetDir, "prisma", "schema.postgresql.prisma");
  if (fs.existsSync(sqliteSchema) && fs.existsSync(pgSchema)) {
    const mSqlite = parsePrismaModels(fs.readFileSync(sqliteSchema, "utf8"));
    const mPg = parsePrismaModels(fs.readFileSync(pgSchema, "utf8"));
    for (const [modelName, fields] of mSqlite.entries()) {
      if (!mPg.has(modelName)) {
        findings.push({
          severity: "ERROR",
          surface: "shopify",
          ruleId: "SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT",
          file: "prisma/schema.postgresql.prisma",
          message: `Model '${modelName}' exists in schema.prisma but is missing in schema.postgresql.prisma.`,
        });
        continue;
      }
      const pgFields = mPg.get(modelName);
      for (const [fName, fType] of fields.entries()) {
        if (!pgFields.has(fName)) {
          findings.push({
            severity: "ERROR",
            surface: "shopify",
            ruleId: "SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT",
            file: "prisma/schema.postgresql.prisma",
            message: `Field '${modelName}.${fName}' (${fType}) exists in schema.prisma but is missing in schema.postgresql.prisma.`,
          });
        } else if (pgFields.get(fName) !== fType) {
          findings.push({
            severity: "ERROR",
            surface: "shopify",
            ruleId: "SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT",
            file: "prisma/schema.postgresql.prisma",
            message: `Field '${modelName}.${fName}' type mismatch: '${fType}' in schema.prisma vs '${pgFields.get(fName)}' in schema.postgresql.prisma.`,
          });
        }
      }
    }
    for (const [modelName, pgFields] of mPg.entries()) {
      if (!mSqlite.has(modelName)) {
        findings.push({
          severity: "ERROR",
          surface: "shopify",
          ruleId: "SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT",
          file: "prisma/schema.prisma",
          message: `Model '${modelName}' exists in schema.postgresql.prisma but is missing in schema.prisma.`,
        });
        continue;
      }
      const sqFields = mSqlite.get(modelName);
      for (const fName of pgFields.keys()) {
        if (!sqFields.has(fName)) {
          findings.push({
            severity: "ERROR",
            surface: "shopify",
            ruleId: "SHOPIFY_PRISMA_DUAL_SCHEMA_DRIFT",
            file: "prisma/schema.prisma",
            message: `Field '${modelName}.${fName}' exists in schema.postgresql.prisma but is missing in schema.prisma.`,
          });
        }
      }
    }
  }

  // 6. Cloud Run external /healthz GFE 404 trap
  const isCloudRun = /\.run\.app\b/.test(toml);
  if (isCloudRun) {
    const hasApiHealthRoute =
      fs.existsSync(path.join(targetDir, "app", "routes", "api.health.tsx")) ||
      fs.existsSync(path.join(targetDir, "app", "routes", "api.health.ts")) ||
      fs.existsSync(path.join(targetDir, "app", "routes", "health.tsx")) ||
      fs.existsSync(path.join(targetDir, "app", "routes", "health.ts"));

    // Scan repo config/docker/toml for external `*.run.app/healthz` URLs
    const allFiles = [
      ...walkSourceFiles(targetDir, { includeTests: false }),
      ...(fs.existsSync(path.join(targetDir, "Dockerfile"))
        ? [{ rel: "Dockerfile", full: path.join(targetDir, "Dockerfile") }]
        : []),
    ];
    const hasExternalHealthzRef = allFiles.some((f) => {
      try {
        return /https?:\/\/[^\s"']*\.run\.app\/healthz\b/.test(fs.readFileSync(f.full, "utf8"));
      } catch {
        return false;
      }
    });

    if (hasExternalHealthzRef || (!hasApiHealthRoute && fs.existsSync(path.join(targetDir, "app", "routes", "healthz.tsx")))) {
      findings.push({
        severity: hasExternalHealthzRef ? "ERROR" : "WARN",
        surface: "shopify",
        ruleId: "SHOPIFY_CLOUDRUN_HEALTHZ_TRAP",
        file: hasExternalHealthzRef ? "Dockerfile" : "app/routes/healthz.tsx",
        message:
          "Google Cloud Run GFE blocks external /*z paths like /healthz with a 404 before reaching your container. Expose /api/health for external probes.",
      });
    }
  }

  return findings;
}
