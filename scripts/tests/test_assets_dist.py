"""scripts/assets-dist.py: which bundles a node takes, and an unpack that
leaves a bundle whose marker has its sha256 (architecture-review-assets-dist-2026-10-18.md).

    python3 -m unittest discover -s scripts/tests
"""
import hashlib
import importlib.util
import io
import json
import re
import tarfile
import tempfile
import time
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("assets_dist", Path(__file__).resolve().parents[1] / "assets-dist.py")
assets_dist = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(assets_dist)

ROOT = Path(__file__).resolve().parents[2]


def bundle_archive(directory, files):
    """A gzip tar of `files` ({name: bytes}) and its sha256, in `directory`."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    data = buffer.getvalue()
    sha = hashlib.sha256(data).hexdigest()
    (Path(directory) / f"{sha}.tar.gz").write_bytes(data)
    return sha


class Selection(unittest.TestCase):
    def test_a_selector_admits_the_entries_that_have_its_value_and_those_without_the_key(self):
        entries = [
            {"name": "x86-cpu", "machine": "x86_64", "backend": "cpu"},
            {"name": "x86-cuda", "machine": "x86_64", "backend": "cuda"},
            {"name": "arm-cpu", "machine": "aarch64", "backend": "cpu"},
            {"name": "source"},
        ]
        selection = assets_dist.parse_selection(["machine=x86_64", "backend=cpu"])
        self.assertEqual({entry["name"] for entry in assets_dist.selected(entries, selection)}, {"x86-cpu", "source"})
        self.assertEqual(len(assets_dist.selected(entries, assets_dist.parse_selection([]))), 4)

    def test_every_bundle_of_the_manifests_has_a_place_and_a_digest(self):
        manifests = sorted(ROOT.glob("*.manifest.json"))
        self.assertTrue(manifests)
        for path in manifests:
            manifest = json.loads(path.read_text())
            self.assertEqual(manifest["version"], 2)
            for bundle in manifest["bundles"]:
                self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$", bundle["name"])
                self.assertTrue(bundle["dir"] and not bundle["dir"].startswith("/"), bundle)


class OtherRepository(unittest.TestCase):
    """A bundle another project releases (its own `repo` and `release_tag`)."""

    def setUp(self):
        self.calls = []
        self.real_download = assets_dist.download_release_asset

    def tearDown(self):
        assets_dist.download_release_asset = self.real_download

    def fake_download(self, payload):
        def download(repo, tag, name, out):
            self.calls.append((repo, tag, name))
            Path(out).write_bytes(payload)
        assets_dist.download_release_asset = download

    def test_it_is_fetched_from_its_own_release(self):
        payload = b"bundle"
        self.fake_download(payload)
        data = {"repo": "me/app", "release_tag": "assets-1", "bundles": []}
        bundle = {"name": "x.tar.gz", "dir": "pre/x", "repo": "other/lib", "release_tag": "v2",
                  "sha256": hashlib.sha256(payload).hexdigest()}
        plain = {"name": "y.tar.gz", "dir": "pre/y", "sha256": hashlib.sha256(payload).hexdigest()}
        with tempfile.TemporaryDirectory() as cache:
            assets_dist.fetch_bundle(data, bundle, cache)
        with tempfile.TemporaryDirectory() as cache:
            assets_dist.fetch_bundle(data, plain, cache)
        self.assertEqual(self.calls, [("other/lib", "v2", "x.tar.gz"), ("me/app", "assets-1", "y.tar.gz")])

    def test_pin_points_it_at_a_release_with_the_assets_digest(self):
        payload = b"release two"
        self.fake_download(payload)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.json"
            path.write_text(json.dumps({"version": 2, "repo": "me/app", "release_tag": "assets-1", "bundles": [
                {"name": "x.tar.gz", "dir": "pre/x", "repo": "other/lib", "release_tag": "v1", "size": 1, "sha256": "0" * 64, "parts": []},
            ]}))
            assets_dist.cmd_pin(type("Args", (), {"manifest": str(path), "name": "x.tar.gz", "tag": "v2"})())
            bundle = json.loads(path.read_text())["bundles"][0]
        self.assertEqual(self.calls, [("other/lib", "v2", "x.tar.gz")])
        self.assertEqual((bundle["release_tag"], bundle["size"], bundle["sha256"]),
                         ("v2", len(payload), hashlib.sha256(payload).hexdigest()))

    def test_pin_leaves_the_manifests_own_bundles_to_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.json"
            path.write_text(json.dumps({"version": 2, "repo": "me/app", "release_tag": "assets-1", "bundles": [
                {"name": "y.tar.gz", "dir": "pre/y", "sha256": "0" * 64},
            ]}))
            with self.assertRaises(SystemExit):
                assets_dist.cmd_pin(type("Args", (), {"manifest": str(path), "name": "y.tar.gz", "tag": "v2"})())

    def test_a_file_that_is_an_asset_of_a_release_is_fetched_from_it_whole(self):
        payload = b"package tarball"
        self.fake_download(payload)
        data = {"repo": "other/lib", "release_tag": "v2", "bundles": []}
        entry = {"path": "vendor/p/a.tgz", "asset": "a.tgz", "sha256": hashlib.sha256(payload).hexdigest()}
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            source = assets_dist.fetch_file(data, entry, cache)
            self.assertTrue(assets_dist.place_file(entry, source, root))
            self.assertEqual((Path(root) / entry["path"]).read_bytes(), payload)
        self.assertEqual(self.calls, [("other/lib", "v2", "a.tgz")])

    def test_a_released_file_with_another_digest_is_refused(self):
        self.fake_download(b"changed")
        data = {"repo": "other/lib", "release_tag": "v2", "bundles": []}
        entry = {"path": "vendor/p/a.tgz", "asset": "a.tgz", "sha256": hashlib.sha256(b"pinned").hexdigest()}
        with tempfile.TemporaryDirectory() as cache:
            with self.assertRaises(SystemExit):
                assets_dist.fetch_file(data, entry, cache)

    def test_pin_moves_a_released_file_and_pack_leaves_it_alone(self):
        payload = b"release two"
        self.fake_download(payload)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.json"
            path.write_text(json.dumps({"version": 2, "repo": "other/lib", "release_tag": "v1", "bundles": [], "files": [
                {"path": "vendor/p/a.tgz", "asset": "a.tgz", "size": 1, "sha256": "0" * 64},
            ]}))
            assets_dist.cmd_pin(type("Args", (), {"manifest": str(path), "name": "a.tgz", "tag": "v2"})())
            entry = json.loads(path.read_text())["files"][0]
            self.assertEqual((entry["release_tag"], entry["size"], entry["sha256"]),
                             ("v2", len(payload), hashlib.sha256(payload).hexdigest()))
            assets_dist.cmd_pack(type("Args", (), {"manifest": str(path), "tag": "x"})())
            self.assertEqual(json.loads(path.read_text())["files"][0]["sha256"], hashlib.sha256(payload).hexdigest())

    def test_pin_finds_a_row_by_the_name_of_the_new_version_and_renames_it(self):
        # The name of a crates' tarball and of a package's tarball carries the version:
        # `pin ai-chat-crates-v0.3.0.tar.gz --tag v0.3.0` moves the row of v0.2.0 (the
        # row's name, the file's path, the manifest's tag), as the others pinned by hand.
        payload = b"release three"
        self.fake_download(payload)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "m.json"
            row = {"repo": "o/lib", "release_tag": "v0.2.0", "size": 1, "sha256": "0" * 64}
            path.write_text(json.dumps({"version": 2, "repo": "o/lib", "release_tag": "v0.2.0", "bundles": [
                {"name": "lib-crates-v0.2.0.tar.gz", "dir": "vendor/lib-crates", "parts": [], **row},
            ], "files": [
                {"path": "vendor/p/lib-ui-0.2.0.tgz", "asset": "lib-ui-0.2.0.tgz", "size": 1, "sha256": "0" * 64, "release_tag": "v0.2.0"},
            ]}))
            for name in ("lib-crates-v0.3.0.tar.gz", "lib-ui-0.3.0.tgz"):
                assets_dist.cmd_pin(type("Args", (), {"manifest": str(path), "name": name, "tag": "v0.3.0"})())
            data = json.loads(path.read_text())
        self.assertEqual(self.calls, [("o/lib", "v0.3.0", "lib-crates-v0.3.0.tar.gz"), ("o/lib", "v0.3.0", "lib-ui-0.3.0.tgz")])
        self.assertEqual((data["bundles"][0]["name"], data["bundles"][0]["dir"]), ("lib-crates-v0.3.0.tar.gz", "vendor/lib-crates"))
        self.assertEqual((data["files"][0]["asset"], data["files"][0]["path"], data["files"][0]["release_tag"]),
                         ("lib-ui-0.3.0.tgz", "vendor/p/lib-ui-0.3.0.tgz", "v0.3.0"))
        self.assertEqual(data["release_tag"], "v0.3.0")

    # The other products' Releases this repository builds on, a manifest each
    # (ai-assets-s2-rn12-2026-11-13.md): the repository, where its crates are
    # unpacked, where its package tarballs are put, and the packages.
    PRODUCTS = {
        "ai-router-assets.manifest.json": ("sskrc/ai-router", ["vendor/ai-router-crates"], "vendor/ai-router-packages", ["sskrc-ai-router-types"]),
    }

    def test_the_other_products_assets_are_releases_of_their_repositories(self):
        for name, (repo, crate_dirs, package_dir, packages) in self.PRODUCTS.items():
            manifest = json.loads((ROOT / name).read_text())
            self.assertEqual(manifest["repo"], repo, name)
            self.assertRegex(manifest["release_tag"], r"^v\d+\.\d+\.\d+$", name)
            # What the Cargo path dependencies and pnpm's overrides name is where the manifest puts it.
            self.assertEqual([b["dir"] for b in manifest["bundles"]], crate_dirs, name)
            for bundle in manifest["bundles"]:
                # A crates' tarball is named by its tag, and is its own repository's to release: `pin` moves it.
                self.assertEqual((bundle["repo"], bundle["release_tag"]), (repo, manifest["release_tag"]), bundle)
                self.assertEqual(bundle["name"], f"{Path(bundle['dir']).name}-{bundle['release_tag']}.tar.gz", bundle)
                self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$")
            found = []
            for entry in manifest["files"]:
                self.assertEqual(entry["path"], f"{package_dir}/{entry['asset']}", entry)
                self.assertEqual(entry.get("release_tag", manifest["release_tag"]), manifest["release_tag"], entry)
                self.assertRegex(entry["sha256"], r"^[0-9a-f]{64}$")
                package = re.fullmatch(r"(sskrc-[a-z-]+)-\d+\.\d+\.\d+\.tgz", entry["asset"])
                self.assertIsNotNone(package, entry)
                found.append(package.group(1))
            self.assertEqual(sorted(found), packages, name)

    def test_the_manifests_at_the_root_are_these(self):
        # Every manifest at the root is taken by the setup (setup/lib/assets.sh) and read
        # by scripts/vendor-packages.py: one added or taken out is said here too.
        self.assertEqual(sorted(path.name for path in ROOT.glob("*.manifest.json")), sorted([*self.PRODUCTS, "web-assets.manifest.json", "fm-audio-assets.manifest.json"]))

    def test_the_backend_reads_each_crate_from_the_one_place_its_manifest_unpacks_it(self):
        # One ai-contract in the build: AI-Router's, which the chat's crates (chat/, back in
        # this repository) read too. A second path to a crate of the same name (a copy left in another tarball)
        # would be another crate to cargo, whose types do not fit the first's.
        backend = ROOT / "apps" / "backend-rs"
        paths = {}
        for manifest in (backend / "Cargo.toml", backend / "core" / "Cargo.toml"):
            for name, path in re.findall(r'^(ai-[a-z-]+) = \{ path = "([^"]+)"', manifest.read_text(), re.M):
                paths.setdefault(name, set()).add((manifest.parent / path).resolve().relative_to(ROOT).as_posix())
        self.assertEqual(paths, {
            "ai-contract": {"vendor/ai-router-crates/ai-router/apps/backend-rs/contract"},
            "ai-router-client": {"vendor/ai-router-crates/ai-router/apps/backend-rs/router/client"},
            # The chat's own, in this repository (ai-chat-move-back-2026-11-20.md C1).
            "ai-host-contract": {"apps/backend-rs/chat/contract"},
            "ai-chat-base": {"apps/backend-rs/chat/base"},
            "ai-harness": {"apps/backend-rs/chat/harness"},
        })
        locked = re.findall(r'^name = "(ai-[a-z-]+)"$', (backend / "Cargo.lock").read_text(), re.M)
        self.assertEqual(sorted(locked), ["ai-chat-base", "ai-contract", "ai-harness", "ai-host-contract", "ai-router-client"])

    def test_webvensim_is_pinned_to_a_release_of_its_own(self):
        manifest = json.loads((ROOT / "web-assets.manifest.json").read_text())
        bundle = next(b for b in manifest["bundles"] if b["name"] == "webvensim-embed.tar.gz")
        self.assertEqual(bundle["repo"], "sskrc/WebVensim")
        self.assertRegex(bundle["release_tag"], r"^v\d+\.\d+\.\d+$")
        self.assertEqual(bundle["dir"], "apps/frontend-web/public/libs/webvensim")


class Unpack(unittest.TestCase):
    def test_a_bundle_is_unpacked_once_and_replaced_when_it_changes(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            first = bundle_archive(cache, {"bin/tool": b"one"})
            bundle = {"name": "t.tar.gz", "dir": "pre/tool", "sha256": first}
            archive = Path(cache) / f"{first}.tar.gz"
            self.assertTrue(assets_dist.unpack_bundle(bundle, archive, root))
            self.assertEqual((Path(root) / "pre/tool/bin/tool").read_bytes(), b"one")
            self.assertFalse(assets_dist.unpack_bundle(bundle, archive, root), "the marker matches: left")
            second = bundle_archive(cache, {"bin/tool": b"two"})
            bundle["sha256"] = second
            self.assertTrue(assets_dist.unpack_bundle(bundle, Path(cache) / f"{second}.tar.gz", root))
            self.assertEqual((Path(root) / "pre/tool/bin/tool").read_bytes(), b"two")
            self.assertEqual(sorted(p.name for p in (Path(root) / "pre").iterdir()), ["tool"], "no staging or old copy left")

    def test_a_file_takes_the_time_it_is_unpacked_not_the_archives(self):
        # The archive's files have time 0, as a reproducible release's do: a
        # changed file of the same size has to look changed to a server too.
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            sha = bundle_archive(cache, {"embed.html": b"<script src=a.js>", "assets/a.js": b"1"})
            bundle = {"name": "w.tar.gz", "dir": "pre/web", "sha256": sha}
            before = int(time.time())
            assets_dist.unpack_bundle(bundle, Path(cache) / f"{sha}.tar.gz", root)
            for name in ("embed.html", "assets/a.js", "assets"):
                self.assertGreaterEqual((Path(root) / "pre/web" / name).stat().st_mtime, before, name)

    def test_a_bundle_cannot_write_outside_its_directory(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            sha = bundle_archive(cache, {"../escape": b"x"})
            bundle = {"name": "bad.tar.gz", "dir": "pre/bad", "sha256": sha}
            with self.assertRaises(tarfile.TarError):
                assets_dist.unpack_bundle(bundle, Path(cache) / f"{sha}.tar.gz", root)
            self.assertFalse((Path(root) / "pre/escape").exists())

    def test_a_model_is_placed_by_its_digest(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            data = b"model"
            sha = hashlib.sha256(data).hexdigest()
            source = Path(cache) / sha
            source.write_bytes(data)
            entry = {"path": "native/x/models/m.bin", "sha256": sha}
            self.assertTrue(assets_dist.place_file(entry, source, root))
            self.assertEqual((Path(root) / entry["path"]).read_bytes(), data)
            self.assertFalse(assets_dist.place_file(entry, source, root))


class FileThatIsABundlesArchive(unittest.TestCase):
    """The FM viewer's source bundle is unpacked into apps/fm-audio/sources and is
    also served for download as the archive itself (fm-audio-source-offer-2026-11-21.md)."""

    def manifest(self, root, sha=None, size=0):
        path = Path(root) / "m.json"
        path.write_text(json.dumps({"version": 2, "repo": "me/app", "release_tag": "t1", "root": str(root), "bundles": [
            {"name": "s.tar.gz", "dir": "src", "size": size, "sha256": sha or "0" * 64, "parts": []},
        ], "files": [
            {"path": "pub/s.tar.gz", "asset": "s.tar.gz", "size": size, "sha256": sha or "0" * 64},
        ]}))
        return path

    def test_it_is_one_download_one_cached_copy_and_the_archive_itself_is_placed(self):
        with tempfile.TemporaryDirectory() as cache, tempfile.TemporaryDirectory() as root:
            sha = bundle_archive(cache, {"BUILD.txt": b"x"})
            archive = Path(cache) / f"{sha}.tar.gz"
            manifest = self.manifest(root, sha)
            args = type("Args", (), {"manifest": str(manifest), "select": None, "cache": cache, "into": root})()
            data = json.loads(manifest.read_text())
            self.assertEqual(assets_dist.fetch_file(data, data["files"][0], cache), archive, "no second download")
            assets_dist.cmd_unpack(args)
            self.assertEqual((Path(root) / "pub/s.tar.gz").read_bytes(), archive.read_bytes())
            self.assertEqual((Path(root) / "src/BUILD.txt").read_bytes(), b"x")
            self.assertEqual(sorted(p.name for p in cache_files(cache)), [archive.name], "nothing else cached")

    def test_pack_gives_the_file_the_bundles_new_digest(self):
        with tempfile.TemporaryDirectory() as root:
            (Path(root) / "src").mkdir()
            (Path(root) / "src/a").write_bytes(b"1")
            manifest = self.manifest(root)
            assets_dist.cmd_pack(type("Args", (), {"manifest": str(manifest), "tag": "t2"})())
            data = json.loads(manifest.read_text())
            archive = Path(root) / ".assets-dist/m/s.tar.gz"
            self.assertEqual(data["bundles"][0]["sha256"], hashlib.sha256(archive.read_bytes()).hexdigest())
            self.assertEqual(data["files"][0]["sha256"], data["bundles"][0]["sha256"])
            self.assertEqual(data["files"][0]["size"], archive.stat().st_size)

    def test_the_fm_manifest_serves_its_source_bundle_where_the_notices_say(self):
        data = json.loads((ROOT / "fm-audio-assets.manifest.json").read_text())
        sources = next(b for b in data["bundles"] if b["name"] == "fm-audio-sources.tar.gz")
        row = next(f for f in data["files"] if f.get("asset") == "fm-audio-sources.tar.gz")
        self.assertEqual((row["sha256"], row["size"]), (sources["sha256"], sources["size"]))
        self.assertEqual(row["path"], "apps/frontend-web/public/libs/fm-audio-sources.tar.gz")


def cache_files(cache):
    return [p for p in Path(cache).iterdir() if p.is_file()]


if __name__ == "__main__":
    unittest.main()
