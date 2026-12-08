#!/usr/bin/env python3
"""Northfield Global Release & Marketplace Readiness Gate Hook for Antigravity.

Events:
  pre_tool  PreToolUse on run_command + file-write tools:
            - Denies production marketplace/cloud release CLIs unless a fresh (<2h),
              treeFingerprint-matched `.release-gate/verdict.json` (with audit+build
              and crawl PASS) exists for the target repository and surface.
            - Requires `liveProbe.status == "PASS"` before `shopify app deploy|release`
              when `shopify.app.toml` points to a remote HTTPS `application_url`
              (while allowing `gcloud run deploy` once local `audit+build+crawl` PASSes).
            - Denies writing/updating `APP_STORE_SUBMISSION.md` / `MARKETPLACE_SUBMISSION.md`
              without a passing, fresh `treeFingerprint`-matched verdict.
            - Returns `{"decision": "allow"}` in all other `pre_tool` cases (required by
              Antigravity's PreToolUse contract).
  stop      Stop hook:
            - Zero friction on normal coding, debugging, or Q&A turns (`{}`).
            - Only returns `{"decision": "continue", ...}` once per turn (`!continuationActive`)
              when `lastUserInput` asks about submission/release/marketplace readiness AND
              the active workspace is a recognized app project lacking a valid `PASS` verdict.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path

MAX_VERDICT_AGE_MS = 7_200_000  # 2 hours

IGNORED_DIRS = {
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
}

IGNORED_SUFFIXES = (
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
)

IGNORED_FILENAMES = {".DS_Store", "Thumbs.db"}

SUBMISSION_DOC_RE = re.compile(
    r"(^|[\\/])(APP_STORE_SUBMISSION|MARKETPLACE_SUBMISSION|SUBMISSION_READY|RELEASE_READINESS)\.md$",
    re.IGNORECASE,
)

READINESS_PROMPT_RE = re.compile(
    r"\b(submit\s+to|submission|app\s+store|marketplace\s+review|ready\s+for\s+review|ready\s+to\s+submit|ready\s+to\s+publish)\b",
    re.IGNORECASE,
)

CD_DIR_RE = re.compile(
    r"""(?:^|[;&|(\n])\s*(?:cd\s+(?:/d\s+)?|Set-Location\s+(?:-(?:Literal)?Path\s+)?|Push-Location\s+(?:-(?:Literal)?Path\s+)?)(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))""",
    re.IGNORECASE,
)

SAFE_SEGMENT_FLAGS_RE = re.compile(r"(?:^|\s)(--help|-h|--version)\b")
SEGMENT_SPLIT_RE = re.compile(r"\s*(?:&&|\|\||;|\r?\n)\s*")


def should_ignore_file(name: str) -> bool:
    if name in IGNORED_FILENAMES:
        return True
    low = name.lower()
    return any(low.endswith(sfx) for sfx in IGNORED_SUFFIXES)


def compute_tree_fingerprint(target_dir: Path) -> str:
    """Exact byte-for-byte parity with northfield-release-gates/src/fingerprint.mjs."""
    abs_root = target_dir.resolve()
    collected: list[tuple[str, Path]] = []

    def walk(curr: Path, rel_prefix: str) -> None:
        try:
            entries = list(os.scandir(curr))
        except OSError:
            return
        for entry in entries:
            if entry.is_symlink():
                continue
            rel_posix = f"{rel_prefix}/{entry.name}" if rel_prefix else entry.name
            full_path = Path(entry.path)
            if entry.is_dir(follow_symlinks=False):
                if entry.name in IGNORED_DIRS:
                    continue
                walk(full_path, rel_posix)
            elif entry.is_file(follow_symlinks=False):
                if should_ignore_file(entry.name):
                    continue
                collected.append((rel_posix, full_path))

    walk(abs_root, "")
    collected.sort(key=lambda item: item[0])

    outer = hashlib.sha256()
    for rel_posix, full_path in collected:
        try:
            raw = full_path.read_bytes()
        except OSError:
            continue
        file_hex = hashlib.sha256(raw).hexdigest()
        outer.update(rel_posix.encode("utf-8"))
        outer.update(b"\x00")
        outer.update(file_hex.encode("utf-8"))
        outer.update(b"\n")
    return outer.hexdigest()


def is_app_project_dir(d: Path) -> bool:
    markers = (
        "shopify.app.toml",
        "manifest.yml",
        "firebase.json",
        "wix.config.json",
        "zcli.apps.config.json",
        "wrangler.toml",
        "wrangler.jsonc",
        "wrangler.json",
        ".actor/actor.json",
        "actor.json",
        "app/build.gradle.kts",
        "app/build.gradle",
        "android/app/build.gradle.kts",
        "android/app/build.gradle",
    )
    if any((d / m).exists() for m in markers):
        return True
    zd_manifest = d / "manifest.json"
    if zd_manifest.exists():
        try:
            m = json.loads(zd_manifest.read_text(encoding="utf-8"))
            if isinstance(m, dict) and m.get("defaultLocale") and m.get("location"):
                return True
        except Exception:
            pass
    return False


def find_repo_root(start: Path) -> Path:
    curr = start.resolve()
    for candidate in [curr, *curr.parents]:
        if is_app_project_dir(candidate) or (candidate / ".release-gate").is_dir():
            return candidate
        if (candidate / ".git").exists():
            return candidate
    return curr


def resolve_command_dir_before(cmd: str, deploy_offset: int, default_cwd: str) -> Path:
    curr = Path(default_cwd).resolve() if default_cwd else Path.cwd().resolve()
    prefix = (cmd or "")[: max(0, deploy_offset)]
    for m in CD_DIR_RE.finditer(prefix):
        raw_target = m.group(1) or m.group(2) or m.group(3) or ""
        if not raw_target:
            continue
        p = Path(raw_target)
        candidate = p.resolve() if p.is_absolute() else (curr / p).resolve()
        if candidate.exists():
            curr = candidate
    return find_repo_root(curr)


def classify_segment(seg: str) -> tuple[str | None, bool]:
    if not seg or SAFE_SEGMENT_FLAGS_RE.search(seg):
        return None, False

    if re.search(r"\bshopify\s+app\s+(deploy|release)\b", seg, re.IGNORECASE):
        return "shopify", True

    if re.search(r"\bgcloud\s+run\s+deploy\b", seg, re.IGNORECASE):
        return "*", False

    if re.search(r"\bforge\s+deploy\b", seg, re.IGNORECASE) and re.search(
        r"(-e|--environment)\s+production\b", seg, re.IGNORECASE
    ):
        return "atlassian-forge", False

    if re.search(r"\bwix\s+(publish|release|app\s+release)\b", seg, re.IGNORECASE):
        return "wix", False

    if re.search(r"\bmapps\s+code:push\b", seg, re.IGNORECASE):
        return "monday", False

    if re.search(r"\bzcli\s+apps:(create|update|package)\b", seg, re.IGNORECASE):
        return "zendesk", False

    if re.search(r"\bapify\s+push\b", seg, re.IGNORECASE):
        return "apify", False

    if re.search(r"\bfirebase\s+deploy\b", seg, re.IGNORECASE):
        if re.search(r"hosting:channel|hosting:preview|--project\s+demo-", seg, re.IGNORECASE):
            return None, False
        return "web-firebase", False

    if re.search(r"\b(wrangler(?:\s+pages)?|cf)\s+deploy\b", seg, re.IGNORECASE):
        if "--dry-run" in seg:
            return None, False
        return "cloudflare-worker", False

    if re.search(r"\bgradlew(\.bat)?\b.*\b(bundleRelease|publishReleaseBundle|publish)\b", seg, re.IGNORECASE):
        return "android", False

    if re.search(r"\bgh\s+release\s+create\b", seg, re.IGNORECASE):
        return "*", False

    return None, False


def find_gated_deployments(cmd: str) -> list[tuple[str, bool, int]]:
    """Returns list of (required_surface, require_live_probe, char_offset_in_cmd)."""
    if not cmd:
        return []
    hits: list[tuple[str, bool, int]] = []
    pos = 0
    for part in SEGMENT_SPLIT_RE.split(cmd):
        idx = cmd.find(part, pos)
        if idx < 0:
            idx = pos
        surf, probe = classify_segment(part)
        if surf:
            hits.append((surf, probe, idx))
        pos = idx + len(part)
    return hits


def shopify_has_remote_app_url(repo_dir: Path) -> bool:
    toml_path = repo_dir / "shopify.app.toml"
    if not toml_path.exists():
        return False
    try:
        txt = toml_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    m = re.search(r'^\s*application_url\s*=\s*"([^"]+)"', txt, re.MULTILINE)
    if not m:
        return False
    url = m.group(1).strip().lower()
    return url.startswith("https://") and "example.com" not in url and "localhost" not in url


def check_verdict(repo_dir: Path, required_surface: str | None, require_live_probe: bool) -> tuple[bool, str]:
    verdict_path = repo_dir / ".release-gate" / "verdict.json"
    if not verdict_path.exists():
        return (
            False,
            f"Missing {verdict_path}. Run `nf-gate full --dir \"{repo_dir}\"` and fix all errors before deploying or claiming submission readiness.",
        )

    try:
        verdict = json.loads(verdict_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"Unreadable {verdict_path} ({exc}). Re-run `nf-gate full`."

    if required_surface and required_surface != "*":
        surfaces = verdict.get("surfaces") or {}
        surf_status = surfaces.get(required_surface)
        if surf_status != "PASS":
            return (
                False,
                f"Surface '{required_surface}' in {verdict_path} is '{surf_status or 'MISSING'}' (expected 'PASS'). Run `nf-gate full --dir \"{repo_dir}\"`.",
            )
    else:
        if verdict.get("status") != "PASS":
            return (
                False,
                f"Overall verdict in {verdict_path} is '{verdict.get('status')}' (expected 'PASS'). Fix all reported errors and re-run `nf-gate full`.",
            )

    gates = verdict.get("gates") or {}
    if gates.get("audit") != "PASS" or gates.get("build") != "PASS":
        return (
            False,
            f"Partial verdict in {verdict_path} (audit={gates.get('audit')}, build={gates.get('build')}). Audit-only or --skip-build runs cannot authorize production deploys; run `nf-gate full`.",
        )

    crawl_surfaces = {"shopify", "web-firebase", "monday", "wix", "zendesk", "atlassian-forge", "node-web"}
    surfaces_map = verdict.get("surfaces") or {}
    needs_crawl = (
        required_surface in crawl_surfaces
        if (required_surface and required_surface != "*")
        else any(st == "PASS" and s in crawl_surfaces for s, st in surfaces_map.items())
    )
    if needs_crawl and gates.get("crawl") != "PASS":
        return (
            False,
            f"Runtime Playwright crawl gate in {verdict_path} is '{gates.get('crawl')}' (expected 'PASS'). Run `nf-gate full`.",
        )

    now_ms = int(time.time() * 1000)
    epoch_ms = int(verdict.get("epochMs") or 0)
    if epoch_ms <= 0 or (now_ms - epoch_ms) > MAX_VERDICT_AGE_MS:
        return False, f"Verdict in {verdict_path} is expired (>2h old). Re-run `nf-gate full`."

    live_fp = compute_tree_fingerprint(repo_dir)
    if live_fp != verdict.get("treeFingerprint"):
        return (
            False,
            f"Source files in {repo_dir} changed since verdict was recorded (treeFingerprint mismatch / stale stamp). Re-run `nf-gate full`.",
        )

    if require_live_probe and shopify_has_remote_app_url(repo_dir):
        lp = verdict.get("liveProbe") or {}
        if lp.get("status") != "PASS":
            return (
                False,
                "Missing passing `liveProbe` for remote `application_url` in shopify.app.toml. Deploy container first if needed, then run `nf-gate probe --url <https://...> --dir \""
                + str(repo_dir)
                + "\"` before running `shopify app deploy`.",
            )

    return True, "PASS"


def deny_or_emergency(reason: str) -> dict:
    decision = "force_ask" if os.environ.get("NF_GATE_EMERGENCY_ASK") == "1" else "deny"
    return {
        "decision": decision,
        "reason": f"BLOCKED BY NORTHFIELD GLOBAL RELEASE GATE: {reason}",
    }


def handle_pre_tool(payload: dict) -> dict:
    tool = payload.get("toolCall") or {}
    name = str(tool.get("name") or "")
    args = tool.get("args") or {}
    default_cwd = str(payload.get("cwd") or "")

    if name == "run_command":
        cmd = str(args.get("CommandLine") or "")
        for req_surface, req_probe, offset in find_gated_deployments(cmd):
            repo_dir = resolve_command_dir_before(cmd, offset, default_cwd)
            ok, reason = check_verdict(repo_dir, req_surface, req_probe)
            if not ok:
                return deny_or_emergency(reason)
        return {"decision": "allow"}

    if name in {"write_file", "edit_file", "replace_file_content", "multi_replace_file_content"}:
        target_file = str(args.get("Path") or args.get("TargetFile") or "")
        if target_file and SUBMISSION_DOC_RE.search(target_file):
            tp = Path(target_file)
            if not tp.is_absolute():
                base_cwd = Path(default_cwd).resolve() if default_cwd else Path.cwd().resolve()
                tp = (base_cwd / tp).resolve()
            repo_dir = find_repo_root(tp.parent)
            ok, reason = check_verdict(repo_dir, "*", False)
            if not ok:
                return deny_or_emergency(
                    f"Cannot author or update submission readiness document ({tp.name}) before verification passes. {reason}"
                )
        return {"decision": "allow"}

    return {"decision": "allow"}


def handle_stop(payload: dict) -> dict:
    if payload.get("continuationActive"):
        return {}
    if str(payload.get("terminationReason") or "") != "NO_TOOL_CALL":
        return {}

    user_input = str(payload.get("lastUserInput") or "")
    if not READINESS_PROMPT_RE.search(user_input):
        return {}

    cwd = Path(str(payload.get("cwd") or "."))
    repo_dir = find_repo_root(cwd)
    if not is_app_project_dir(repo_dir):
        return {}

    ok, reason = check_verdict(repo_dir, "*", False)
    if not ok:
        return {
            "decision": "continue",
            "reason": f"[Northfield Release Gate] You were asked about submission/release readiness, but this project has not passed verification yet ({reason}). Run `nf-gate full` and report real runtime evidence before concluding.",
        }
    return {}


def main() -> None:
    event = (sys.argv[1] if len(sys.argv) > 1 else "").strip().lower()
    fallback = {"decision": "allow"} if event == "pre_tool" else {}
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.stdout.write(json.dumps(fallback) + "\n")
        return

    try:
        if event == "pre_tool":
            out = handle_pre_tool(payload)
        elif event == "stop":
            out = handle_stop(payload)
        else:
            out = fallback
    except Exception:
        out = fallback

    sys.stdout.write(json.dumps(out) + "\n")


if __name__ == "__main__":
    main()
