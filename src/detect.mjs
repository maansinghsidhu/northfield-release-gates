import fs from "node:fs";
import path from "node:path";

const SKIP_SCAN_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  "dist",
  ".react-router",
  ".release-gate",
  ".projectmem",
  ".superpowers",
  "coverage",
  ".firebase",
  ".wrangler",
  "docs",
  "tests",
  "test",
  "e2e",
  "src",
  "app",
  "public",
  "static",
  "prisma",
  "scripts",
  "extensions",
  "functions",
  "store",
  "tools",
  "brand",
  "logs",
  "research",
  "graphify-out",
]);

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function detectSurfacesForDir(dir) {
  const surfaces = [];
  if (!fs.existsSync(dir)) return surfaces;

  // 1. Shopify
  if (fs.existsSync(path.join(dir, "shopify.app.toml"))) {
    surfaces.push("shopify");
  }

  // 2. Atlassian Forge
  const forgeManifest = path.join(dir, "manifest.yml");
  if (fs.existsSync(forgeManifest)) {
    const txt = fs.readFileSync(forgeManifest, "utf8");
    if (/\bmodules\s*:/m.test(txt) && /\bapp\s*:/m.test(txt)) {
      surfaces.push("atlassian-forge");
    }
  }

  // 3. Apify Actor
  if (fs.existsSync(path.join(dir, ".actor", "actor.json")) || fs.existsSync(path.join(dir, "actor.json"))) {
    surfaces.push("apify");
  }

  // 4. Zendesk App
  const zdManifest = path.join(dir, "manifest.json");
  if (fs.existsSync(path.join(dir, "zcli.apps.config.json"))) {
    surfaces.push("zendesk");
  } else if (fs.existsSync(zdManifest)) {
    const m = readJsonSafe(zdManifest);
    if (m && m.defaultLocale && m.location) {
      surfaces.push("zendesk");
    }
  }

  // 5. Wix App
  const pkg = readJsonSafe(path.join(dir, "package.json"));
  const allDeps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  if (
    fs.existsSync(path.join(dir, "wix.config.json")) ||
    Object.keys(allDeps).some((d) => d.startsWith("@wix/"))
  ) {
    surfaces.push("wix");
  }

  // 6. monday.com App
  if (
    fs.existsSync(path.join(dir, ".monday")) ||
    "monday-sdk-js" in allDeps ||
    "@mondaydotcomorg/api" in allDeps ||
    "@mondaycom/apps-sdk" in allDeps
  ) {
    surfaces.push("monday");
  }

  // 7. Cloudflare Worker
  if (
    fs.existsSync(path.join(dir, "wrangler.toml")) ||
    fs.existsSync(path.join(dir, "wrangler.jsonc")) ||
    fs.existsSync(path.join(dir, "wrangler.json"))
  ) {
    surfaces.push("cloudflare-worker");
  }

  // 8. Firebase / Capacitor Web
  if (
    fs.existsSync(path.join(dir, "firebase.json")) ||
    fs.existsSync(path.join(dir, "capacitor.config.ts")) ||
    fs.existsSync(path.join(dir, "capacitor.config.json"))
  ) {
    surfaces.push("web-firebase");
  }

  // 9. Android Native / Gradle
  if (
    fs.existsSync(path.join(dir, "app", "build.gradle.kts")) ||
    fs.existsSync(path.join(dir, "app", "build.gradle")) ||
    fs.existsSync(path.join(dir, "android", "app", "build.gradle")) ||
    fs.existsSync(path.join(dir, "android", "app", "build.gradle.kts"))
  ) {
    surfaces.push("android");
  }

  // 10. Fallback Node Web App (only if no platform-specific surface matched)
  if (
    surfaces.length === 0 &&
    pkg &&
    ("vite" in allDeps || "next" in allDeps || "react-router" in allDeps || "@remix-run/node" in allDeps)
  ) {
    surfaces.push("node-web");
  }

  return surfaces;
}

export function detectProject(rootDir, { targetSubdir } = {}) {
  const absRoot = path.resolve(rootDir);

  if (targetSubdir) {
    const subAbs = path.resolve(absRoot, targetSubdir);
    const surfaces = detectSurfacesForDir(subAbs);
    return {
      rootDir: absRoot,
      targets: surfaces.length
        ? [{ dir: subAbs, relDir: path.relative(absRoot, subAbs).split(path.sep).join("/") || ".", surfaces }]
        : [],
    };
  }

  const rootSurfaces = detectSurfacesForDir(absRoot);
  // Check whether root itself is an app (vs an umbrella workspace like MONDAY, zendesk, apify, App Factory)
  const rootIsUmbrellaOnly =
    rootSurfaces.length === 0 ||
    (rootSurfaces.length === 1 &&
      rootSurfaces[0] === "monday" &&
      fs.existsSync(path.join(absRoot, ".monday")) &&
      !fs.existsSync(path.join(absRoot, "package.json")));

  if (!rootIsUmbrellaOnly && rootSurfaces.length > 0) {
    // Still check if this is a workspace monorepo (`workspaces` in package.json with `packages/*`)
    const rootPkg = readJsonSafe(path.join(absRoot, "package.json"));
    if (!rootPkg?.workspaces) {
      return {
        rootDir: absRoot,
        targets: [{ dir: absRoot, relDir: ".", surfaces: rootSurfaces }],
      };
    }
  }

  // Scan depth 1 and depth 2 for nested app targets
  const targets = [];
  const level1 = fs.existsSync(absRoot) ? fs.readdirSync(absRoot, { withFileTypes: true }) : [];
  for (const entry of level1) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP_SCAN_DIRS.has(entry.name)) continue;
    const d1 = path.join(absRoot, entry.name);
    const s1 = detectSurfacesForDir(d1);
    if (s1.length > 0) {
      targets.push({ dir: d1, relDir: entry.name, surfaces: s1 });
      continue;
    }
    // Depth 2 (e.g. packages/*, apps/*)
    const level2 = fs.readdirSync(d1, { withFileTypes: true });
    for (const sub of level2) {
      if (!sub.isDirectory() || sub.name.startsWith(".") || SKIP_SCAN_DIRS.has(sub.name)) continue;
      const d2 = path.join(d1, sub.name);
      const s2 = detectSurfacesForDir(d2);
      if (s2.length > 0) {
        targets.push({ dir: d2, relDir: `${entry.name}/${sub.name}`, surfaces: s2 });
      }
    }
  }

  if (targets.length === 0 && rootSurfaces.length > 0) {
    targets.push({ dir: absRoot, relDir: ".", surfaces: rootSurfaces });
  }

  targets.sort((a, b) => a.relDir.localeCompare(b.relDir));
  return { rootDir: absRoot, targets };
}
