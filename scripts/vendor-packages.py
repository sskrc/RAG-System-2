#!/usr/bin/env python3
"""The screen packages this repository takes from the other products' Releases, as
the package.json files name them: from the `files` rows of the manifests at the root
whose asset is a package's tarball (`sskrc-<name>-<version>.tgz`), the one table
(ai-assets-s2-rn12-2026-11-13.md):

  ai-router-assets.manifest.json   @sskrc/ai-router-types            sskrc/ai-router
  ai-chat-assets.manifest.json     @sskrc/chat-ui, chat-types, chat-sdk   sskrc/ai-chat
  ui-kit-assets.manifest.json      @sskrc/ui-kit                     sskrc/ui-kit

The web app names the ones it uses by their version (`"@sskrc/ui-kit": "0.3.0"`),
which is also how the packages name each other (chat-ui says ui-kit 0.3.0 and
chat-types 0.1.0). The package.json at the root has a `pnpm.overrides` that points
every name of the table at the tarball scripts/assets-dist.py puts under vendor/, so
a name is one tarball wherever it is asked for. A version raised in a manifest (its
row's `path` and `asset`, then `assets-dist.py pin`) moves both by

  scripts/vendor-packages.py write      write them into the package.json files
  scripts/vendor-packages.py check      exit 1 when they are not what the manifests say

then `corepack pnpm install` (the lock follows, with the tarball's sha512). AI-Router's
and the chat's copies of this tool do the same for their workspaces.

`check` also opens the tarballs that are in place under vendor/ (after
`assets-dist.py ensure`): a package's own package.json names the others of the
table by a version (chat-ui says ui-kit 0.3.0), and the override gives it the
table's tarball whatever it says, so a chat-ui built on another kit than the
table's would be installed without a word. The version a package names of another
is the table's, or `check` says which. A tarball that is not in place is not read
(the tests of this tool run where nothing was fetched); nothing can be written
for it, a manifest's row is what has to move.
"""
import json
import re
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCOPE = "@sskrc/"
TARBALL = re.compile(r"sskrc-(.+)-(\d+\.\d+\.\d+)\.tgz")
SECTIONS = ("dependencies", "devDependencies", "peerDependencies")


def table(root):
    """{package name: (version, tarball path from the root)}, from the manifests' files."""
    found = {}
    for manifest in sorted(root.glob("*.manifest.json")):
        for entry in json.loads(manifest.read_text()).get("files", []):
            match = TARBALL.fullmatch(entry.get("asset", ""))
            if not match:
                continue
            name = SCOPE + match.group(1)
            if name in found:
                raise SystemExit(f"{name} has a tarball in two manifests ({found[name][1]} and {entry['path']})")
            found[name] = (match.group(2), entry["path"])
    return found


def between_packages(root, packages):
    """What the packages in place under vendor/ say of each other that the table does not."""
    wrong = []
    for name, (version, path) in packages.items():
        tarball = root / path
        if not tarball.is_file():
            continue
        with tarfile.open(tarball) as tar:
            own = json.load(tar.extractfile("package/package.json"))
        if (own.get("name"), own.get("version")) != (name, version):
            wrong.append(f"{path} is {own.get('name')} {own.get('version')}, not {name} {version}")
        for section in SECTIONS:
            for other, spec in own.get(section, {}).items():
                if other in packages and spec != packages[other][0]:
                    wrong.append(f"{path} {section} {other}: {spec!r}, and the manifests have {packages[other][0]!r}")
                elif other.startswith(SCOPE) and other not in packages:
                    wrong.append(f"{path} {section} {other}: no manifest has its tarball")
    return wrong


def settle(root, write):
    """What is out of step with the manifests, one line each; with `write`, put right."""
    packages = table(root)
    if not packages:
        raise SystemExit("no manifest at the root has a package's tarball")
    wrong = []
    top_path = root / "package.json"
    top = json.loads(top_path.read_text())
    overrides = top.setdefault("pnpm", {}).setdefault("overrides", {})
    for name, (_, path) in packages.items():
        if overrides.get(name) != "file:" + path:
            wrong.append(f"package.json pnpm.overrides {name}: {overrides.get(name)!r}, not 'file:{path}'")
            overrides[name] = "file:" + path
    # An override into vendor/, or of the scope, that no manifest has a tarball for.
    for name in [n for n, v in overrides.items() if n not in packages and (n.startswith(SCOPE) or (isinstance(v, str) and v.startswith("file:vendor/")))]:
        wrong.append(f"package.json pnpm.overrides {name}: no manifest has its tarball")
        del overrides[name]
    changed = {}
    for path in sorted(root.glob("apps/*/package.json")):
        app = json.loads(path.read_text())
        where = path.relative_to(root)
        for section in SECTIONS:
            for name, spec in list(app.get(section, {}).items()):
                if name in packages and spec != packages[name][0]:
                    wrong.append(f"{where} {section} {name}: {spec!r}, not {packages[name][0]!r}")
                    app[section][name] = packages[name][0]
                    changed[path] = app
                elif name.startswith(SCOPE) and name not in packages:
                    # Not written away: which package was meant is the app's to say.
                    wrong.append(f"{where} {section} {name}: no manifest has its tarball (take it out, or add its row)")
    wrong += between_packages(root, packages)
    if write:
        top_path.write_text(json.dumps(top, indent=2, ensure_ascii=False) + "\n")
        for path, app in changed.items():
            path.write_text(json.dumps(app, indent=2, ensure_ascii=False) + "\n")
    return wrong


def main():
    mode = sys.argv[1] if len(sys.argv) == 2 else ""
    if mode not in ("write", "check"):
        raise SystemExit(__doc__)
    wrong = settle(ROOT, mode == "write")
    if mode == "check":
        if wrong:
            print("\n".join(wrong), file=sys.stderr)
            print("run scripts/vendor-packages.py write", file=sys.stderr)
            raise SystemExit(1)
        print("OK")
        return
    print("\n".join(wrong) or "nothing to write")


if __name__ == "__main__":
    main()
