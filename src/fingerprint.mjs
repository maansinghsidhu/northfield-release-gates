import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const IGNORED_DIRS = new Set([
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
  ".gradle",
  ".idea",
  ".vscode",
  ".next",
  ".nuxt",
  ".turbo",
  "graphify-out",
  "__pycache__",
  ".pytest_cache",
]);

const IGNORED_SUFFIXES = [
  ".sqlite",
  ".sqlite-journal",
  ".sqlite-wal",
  ".sqlite-shm",
  ".db",
  ".db-journal",
  ".db-wal",
  ".db-shm",
  ".log",
  ".tsbuildinfo",
];

const IGNORED_FILENAMES = new Set([".DS_Store", "Thumbs.db"]);

export function shouldIgnoreFile(name) {
  if (IGNORED_FILENAMES.has(name)) return true;
  const lower = name.toLowerCase();
  return IGNORED_SUFFIXES.some((sfx) => lower.endsWith(sfx));
}

export function computeTreeFingerprint(targetDir) {
  const absRoot = path.resolve(targetDir);
  const files = [];

  function walk(currDir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(currDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const fullPath = path.join(currDir, entry.name);
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(fullPath, relPosix);
      } else if (entry.isFile()) {
        if (shouldIgnoreFile(entry.name)) continue;
        files.push({ relPosix, fullPath });
      }
    }
  }

  walk(absRoot, "");
  files.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));

  const outer = createHash("sha256");
  for (const f of files) {
    const bytes = fs.readFileSync(f.fullPath);
    const fileHex = createHash("sha256").update(bytes).digest("hex");
    outer.update(f.relPosix, "utf8");
    outer.update("\0", "utf8");
    outer.update(fileHex, "utf8");
    outer.update("\n", "utf8");
  }

  return {
    hash: outer.digest("hex"),
    fileCount: files.length,
  };
}
