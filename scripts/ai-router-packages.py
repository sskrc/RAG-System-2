#!/usr/bin/env python3
"""The screen packages of AI-Router's repository (ui-kit, chat-ui, ai-types), as
package.json names them: from the files of ai-router-assets.manifest.json, the one
table (ai-router-switch-2026-11-02.md).

The web app depends on each by `file:` (its tarball, which scripts/assets-dist.py puts
under vendor/ai-router-packages/), and the root package.json's `pnpm.overrides` points
the packages' own dependencies on each other (chat-ui names ui-kit and ai-types by
version) at the same tarballs. A version raised in the manifest (assets-dist.py pin)
moves both by

  scripts/ai-router-packages.py write      write them into the two package.json
  scripts/ai-router-packages.py check      exit 1 when they are not what the manifest says

then `pnpm install` (the lock file follows).
"""
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "ai-router-assets.manifest.json"
APP = ROOT / "apps" / "frontend-web" / "package.json"
TOP = ROOT / "package.json"
SCOPE = "@rag-system/"


def packages():
    """{package name: tarball path from the root}, from the manifest's files."""
    table = {}
    for entry in json.loads(MANIFEST.read_text())["files"]:
        found = re.fullmatch(r"rag-system-(.+)-\d+\.\d+\.\d+\.tgz", entry["asset"])
        if found:
            table[SCOPE + found.group(1)] = entry["path"]
    return table


def wanted():
    table = packages()
    app = json.loads(APP.read_text())
    top = json.loads(TOP.read_text())
    app_deps = {name: "file:" + os.path.relpath(ROOT / path, APP.parent) for name, path in table.items() if name in app["dependencies"]}
    overrides = {name: "file:" + path for name, path in table.items()}
    return app, top, app_deps, overrides


def main():
    mode = sys.argv[1] if len(sys.argv) == 2 else ""
    if mode not in ("write", "check"):
        raise SystemExit(__doc__)
    app, top, app_deps, overrides = wanted()
    # The app must take every package it names from the table, and no other `@rag-system/` one.
    stray = [name for name in app["dependencies"] if name.startswith(SCOPE) and name not in app_deps]
    if stray:
        raise SystemExit(f"{APP.relative_to(ROOT)} names {stray}, which the manifest has no tarball for")
    stale = {n: v for n, v in app_deps.items() if app["dependencies"].get(n) != v}
    stale_overrides = {n: v for n, v in overrides.items() if top["pnpm"]["overrides"].get(n) != v}
    extra = [n for n in top["pnpm"]["overrides"] if n.startswith(SCOPE) and n not in overrides]
    if mode == "check":
        if stale or stale_overrides or extra:
            print(f"out of step with {MANIFEST.name}: {sorted(stale)} {sorted(stale_overrides)} {extra}; run scripts/ai-router-packages.py write", file=sys.stderr)
            raise SystemExit(1)
        print("OK")
        return
    app["dependencies"].update(app_deps)
    top["pnpm"]["overrides"].update(overrides)
    for name in extra:
        del top["pnpm"]["overrides"][name]
    APP.write_text(json.dumps(app, indent=2, ensure_ascii=False) + "\n")
    TOP.write_text(json.dumps(top, indent=2, ensure_ascii=False) + "\n")
    print("written")


if __name__ == "__main__":
    main()
