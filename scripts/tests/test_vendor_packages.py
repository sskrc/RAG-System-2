"""scripts/vendor-packages.py: the web app's versions of the packages taken from
the other products' Releases, and the root's `pnpm.overrides`, are what the
manifests say (ai-assets-s2-rn12-2026-11-13.md).

    python3 -m unittest discover -s scripts/tests
"""
import importlib.util
import io
import json
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "vendor-packages.py"
SPEC = importlib.util.spec_from_file_location("vendor_packages", SCRIPT)
vendor_packages = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(vendor_packages)


def tree(root, files, overrides, app):
    """A root with one manifest of `files` (asset names), the root's overrides and one app's dependencies."""
    root = Path(root)
    (root / "x-assets.manifest.json").write_text(json.dumps({"version": 2, "files": [{"path": f"vendor/x/{name}", "asset": name} for name in files]}))
    (root / "package.json").write_text(json.dumps({"pnpm": {"overrides": overrides}}))
    (root / "apps" / "web").mkdir(parents=True)
    (root / "apps" / "web" / "package.json").write_text(json.dumps({"dependencies": app}))
    return root


def package(root, asset, own):
    """The tarball `asset` in place under vendor/x, with `own` for its package.json."""
    data = json.dumps(own).encode()
    (Path(root) / "vendor" / "x").mkdir(parents=True, exist_ok=True)
    with tarfile.open(Path(root) / "vendor" / "x" / asset, "w:gz") as tar:
        info = tarfile.TarInfo("package/package.json")
        info.size = len(data)
        tar.addfile(info, io.BytesIO(data))


class PackagesFollowTheManifest(unittest.TestCase):
    def test_the_package_files_are_what_the_manifests_say(self):
        done = subprocess.run([sys.executable, "-I", str(SCRIPT), "check"], capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout.strip()), (0, "OK"), done.stderr)

    def test_the_table_is_the_four_packages_of_the_two_products(self):
        table = vendor_packages.table(vendor_packages.ROOT)
        self.assertEqual(sorted(table), ["@sskrc/ai-router-types", "@sskrc/chat-sdk", "@sskrc/chat-types", "@sskrc/chat-ui"])
        for name, (version, path) in table.items():
            self.assertTrue(path.endswith(f"/sskrc-{name.removeprefix('@sskrc/')}-{version}.tgz"), (name, path))

    def test_a_tree_in_step_has_nothing_to_say(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = tree(tmp, ["sskrc-chat-types-0.2.0.tgz", "notes.txt"], {"@sskrc/chat-types": "file:vendor/x/sskrc-chat-types-0.2.0.tgz", "a>b": "^1"}, {"@sskrc/chat-types": "0.2.0", "react": "^19"})
            self.assertEqual(vendor_packages.settle(root, False), [])

    def test_a_version_or_an_override_out_of_step_is_said_and_written(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = tree(tmp, ["sskrc-chat-types-0.2.0.tgz", "sskrc-chat-ui-0.2.0.tgz"], {"@sskrc/chat-types": "file:vendor/x/sskrc-chat-types-0.1.0.tgz", "a>b": "^1"}, {"@sskrc/chat-types": "0.1.0"})
            wrong = vendor_packages.settle(root, False)
            self.assertEqual(len(wrong), 3, wrong)  # chat-types' override, chat-ui's missing override, the app's version
            self.assertEqual(json.loads((root / "package.json").read_text())["pnpm"]["overrides"]["@sskrc/chat-types"], "file:vendor/x/sskrc-chat-types-0.1.0.tgz", "a check writes nothing")
            vendor_packages.settle(root, True)
            self.assertEqual(json.loads((root / "package.json").read_text())["pnpm"]["overrides"], {
                "@sskrc/chat-types": "file:vendor/x/sskrc-chat-types-0.2.0.tgz", "a>b": "^1", "@sskrc/chat-ui": "file:vendor/x/sskrc-chat-ui-0.2.0.tgz",
            })
            self.assertEqual(json.loads((root / "apps/web/package.json").read_text())["dependencies"], {"@sskrc/chat-types": "0.2.0"})
            self.assertEqual(vendor_packages.settle(root, False), [])

    def test_a_package_no_manifest_has_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            # An override left from a tarball that is gone, and an app that still names a package of the scope.
            root = tree(tmp, ["sskrc-chat-types-0.2.0.tgz"], {"@sskrc/chat-types": "file:vendor/x/sskrc-chat-types-0.2.0.tgz", "@sskrc/gone": "file:vendor/x/sskrc-gone-0.1.0.tgz", "left": "file:vendor/old/left-1.0.0.tgz"}, {"@sskrc/chat-types": "0.2.0", "@sskrc/other": "1.0.0"})
            wrong = vendor_packages.settle(root, True)
            self.assertEqual(len(wrong), 3, wrong)
            self.assertEqual(json.loads((root / "package.json").read_text())["pnpm"]["overrides"], {"@sskrc/chat-types": "file:vendor/x/sskrc-chat-types-0.2.0.tgz"})
            # The app's own line is the app's to take out: it is said again.
            self.assertEqual(len(vendor_packages.settle(root, False)), 1)

    def test_a_tarball_of_another_naming_is_no_package_of_the_table(self):
        with tempfile.TemporaryDirectory() as tmp:
            # The names the Releases had before the scope (`rag-system-…`) are not read: with only those, the table is empty
            # (and an empty table, or one product's alone, is no error: a product's rows can all go).
            root = tree(tmp, ["rag-system-chat-types-0.2.0.tgz"], {}, {})
            self.assertEqual(vendor_packages.table(root), {})
            self.assertEqual(vendor_packages.settle(root, False), [])

    def test_the_packages_in_place_name_each_other_by_the_tables_versions(self):
        types, chat = "sskrc-chat-types-0.2.0.tgz", "sskrc-chat-ui-0.2.0.tgz"
        overrides = {"@sskrc/chat-types": f"file:vendor/x/{types}", "@sskrc/chat-ui": f"file:vendor/x/{chat}"}
        with tempfile.TemporaryDirectory() as tmp:
            root = tree(tmp, [types, chat], overrides, {"@sskrc/chat-ui": "0.2.0"})
            # Nothing in place: nothing to read.
            self.assertEqual(vendor_packages.settle(root, False), [])
            package(root, types, {"name": "@sskrc/chat-types", "version": "0.2.0", "peerDependencies": {"react": "^19"}})
            package(root, chat, {"name": "@sskrc/chat-ui", "version": "0.2.0", "dependencies": {"@sskrc/chat-types": "0.2.0", "abcjs": "6.7.2"}})
            self.assertEqual(vendor_packages.settle(root, False), [])
            # The chat was built on another chat-types than the table's: the override would install the table's all the same.
            package(root, chat, {"name": "@sskrc/chat-ui", "version": "0.2.0", "dependencies": {"@sskrc/chat-types": "0.3.0"}})
            wrong = vendor_packages.settle(root, False)
            self.assertEqual(len(wrong), 1, wrong)
            self.assertIn("@sskrc/chat-types: '0.3.0', and the manifests have '0.2.0'", wrong[0])
            # It names a package of the scope no manifest has; and a tarball that is not the package its name says.
            package(root, chat, {"name": "@sskrc/chat-ui", "version": "0.2.0", "dependencies": {"@sskrc/gone": "0.1.0"}})
            self.assertEqual(len(vendor_packages.settle(root, False)), 1)
            package(root, chat, {"name": "@sskrc/chat-ui", "version": "0.3.0"})
            self.assertEqual(len(vendor_packages.settle(root, False)), 1)

    def test_the_tarballs_in_place_here_agree(self):
        # Where the assets were fetched (assets-dist.py ensure), the real ones are read: where they
        # were not (a checkout alone), there is nothing in place and this says nothing.
        self.assertEqual(vendor_packages.between_packages(vendor_packages.ROOT, vendor_packages.table(vendor_packages.ROOT)), [])

    def test_a_package_in_two_manifests_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = tree(tmp, ["sskrc-chat-types-0.2.0.tgz"], {}, {})
            (root / "y-assets.manifest.json").write_text(json.dumps({"version": 2, "files": [{"path": "vendor/y/sskrc-chat-types-0.3.0.tgz", "asset": "sskrc-chat-types-0.3.0.tgz"}]}))
            with self.assertRaises(SystemExit):
                vendor_packages.settle(root, False)


if __name__ == "__main__":
    unittest.main()
