"""scripts/fm-audio/fm_audio.py: the guards of the fm-audio bundle (engines.json,
the bundle, the source bundle and the notices) hold, and each fails when what it
guards is broken (fm-music-viewer-f0-2026-11-14.md).

    python3 -m unittest discover -s scripts/tests

The mutations run on a small fixture (a fake upstream, a fake engine, a built
bundle made by the tool's own `assemble`), so they need no emcc and no network.
The real engines.json and notices are checked as they are, and the real bundle
when it has been built (scripts/fm-audio/build.sh).
"""
import copy
import hashlib
import importlib.util
import io
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]


def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fm_audio = load("fm_audio", "scripts/fm-audio/fm_audio.py")
assets_dist = load("assets_dist", "scripts/assets-dist.py")

COMMIT = "0123456789abcdef0123456789abcdef01234567"
LICENSE_TEXT = "Fake License\n\nCopyright (c) 2026, Example Author\n\nPermission is granted.\n"


def fake_tarball(comment=COMMIT, license_text=LICENSE_TEXT):
    buffer = io.BytesIO()
    # `git archive` names the commit in a global pax header (as GitHub's tarballs do).
    with tarfile.open(fileobj=buffer, mode="w:gz", format=tarfile.PAX_FORMAT, pax_headers={"comment": comment}) as tar:
        for name, data in {"fakeup-x/LICENSE": license_text.encode(), "fakeup-x/src/core.c": b"int core;\n"}.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


RUNTIME_TEXT = "Fake Runtime License\n\nCopyright (c) 2026, Runtime Authors\n\nPermission is granted.\n"


class Fixture:
    """A tiny apps/fm-audio (one or two engines), the build of them, and the bundle and source bundle assembled from them."""

    def __init__(self, test, engines=1):
        self.dir = Path(tempfile.mkdtemp(prefix="fm-audio-test."))
        test.addCleanup(shutil.rmtree, self.dir, True)
        self.apps = self.dir / "apps"
        (self.apps / "licenses").mkdir(parents=True)
        (self.apps / "licenses/Fake-License-fakeup.txt").write_text(LICENSE_TEXT)
        (self.apps / "licenses/MIT-fakert.txt").write_text(RUNTIME_TEXT)
        # The build scripts are copied: a test may change them.
        self.tools = self.dir / "scripts/fm-audio"
        self.tools.mkdir(parents=True)
        for name in fm_audio.TOOL_FILES:
            shutil.copyfile(fm_audio.TOOLS / name, self.tools / name)
        tarball = fake_tarball()
        self.tarball_sha = hashlib.sha256(tarball).hexdigest()
        self.cache = self.dir / "cache"
        self.cache.mkdir()
        self.data = {
            "version": 1,
            "toolchain": {
                "emscripten": "4.0.10",
                "image": "emscripten/emsdk@sha256:" + "a" * 64,
                "flags": ["-O2", "-sDYNAMIC_EXECUTION=0", "-sMAXIMUM_MEMORY=268435456"],
                "runtime": {
                    "fakert": {
                        "name": "Fake runtime", "license": "MIT", "copyright": "Copyright (c) 2026, Runtime Authors",
                        "image_path": "/emsdk/fake/LICENSE", "license_path": "licenses/MIT-fakert.txt",
                        "license_sha256": hashlib.sha256(RUNTIME_TEXT.encode()).hexdigest(), "covers": "the glue",
                    },
                },
            },
            "rom_signatures": [],
            "source_offer": {"repo": "me/app", "asset": "fm-audio-sources.tar.gz", "manifest": "fm-audio-assets.manifest.json", "path": "/libs/fm-audio-sources.tar.gz"},
            "upstreams": {
                "fakeup": {
                    "name": "fakeup", "repo": "https://github.com/example/fakeup", "commit": COMMIT,
                    "tarball_url": f"https://github.com/example/fakeup/archive/{COMMIT}.tar.gz",
                    "sha256": self.tarball_sha, "license": "MIT", "license_file": "LICENSE",
                    "license_path": "licenses/Fake-License-fakeup.txt",
                    "license_sha256": hashlib.sha256(LICENSE_TEXT.encode()).hexdigest(),
                    "copyright": "Copyright (c) 2026, Example Author", "patches": [],
                },
            },
            "engines": [],
        }
        self.build = self.dir / "build"
        for eid in ["fake-engine", "second-engine"][:engines]:
            (self.apps / eid).mkdir()
            (self.apps / eid / "build.sh").write_text("#!/usr/bin/env bash\necho build\n")
            (self.apps / eid / "wrapper.c").write_text("int wrapper;\n")
            (self.apps / eid / "worker.js").write_text("self.onmessage = () => {};\n")
            self.data["engines"].append({
                "id": eid, "role": "engine", "title": "Fake", "upstreams": ["fakeup"], "license_expression": "MIT",
                "wasm": "fake.wasm", "outputs": ["fake.mjs", "fake.wasm"], "assets": ["worker.js"],
            })
            (self.build / eid).mkdir(parents=True)
            (self.build / eid / "fake.mjs").write_text("export default function () {}\n")
            (self.build / eid / "fake.wasm").write_bytes(b"\0asm\1\0\0\0" + b"\x00" * 64)
        self.write_engines()
        (self.cache / fm_audio.tarball_name("fakeup", self.data["upstreams"]["fakeup"])).write_bytes(tarball)
        (self.build / "build-info.json").write_text(json.dumps({"emcc": "emcc (Emscripten) 4.0.10 (abc)"}))
        self.bundle = self.dir / "bundle"
        self.sources = self.dir / "sources"
        self.assemble()

    @property
    def source_apps(self):
        return self.sources / fm_audio.SRC_APPS

    def write_engines(self):
        (self.apps / "engines.json").write_text(json.dumps(self.data, indent=2) + "\n")

    def assemble(self, ids=None):
        return fm_audio.assemble(self.data, self.build, self.bundle, self.sources, cache=self.cache, apps_dir=self.apps, tools_dir=self.tools, ids=ids)

    def problems(self, data=None, only=None):
        return fm_audio.check_bundle(data or self.data, self.bundle, self.sources, apps_dir=self.apps, tools_dir=self.tools, only=only)


def has(problems, text):
    return any(text in problem for problem in problems)


class RealEngines(unittest.TestCase):
    """What the repository carries: engines.json, the licenses, the generated notices."""

    def test_engines_json_holds_every_guard(self):
        data = fm_audio.load_engines()
        self.assertEqual(fm_audio.check_engines(data), [])
        for uid, up in data["upstreams"].items():
            self.assertRegex(up["commit"], r"^[0-9a-f]{40}$", uid)
            # a vendored upstream is one file kept as it is: its bytes are pinned, there is no tarball
            self.assertRegex(up["vendored"]["sha256"] if fm_audio.is_vendored(up) else up["sha256"], r"^[0-9a-f]{64}$", uid)
        self.assertTrue(data["engines"])

    def test_the_build_scripts_keep_the_isolation(self):
        self.assertEqual(fm_audio.check_build_scripts(), [])

    def test_the_notices_in_the_repository_are_what_engines_json_makes(self):
        data = fm_audio.load_engines()
        text, doc = fm_audio.render_notices(data)
        self.assertEqual(fm_audio.NOTICES_TXT.read_text(encoding="utf-8"), text)
        self.assertEqual(fm_audio.NOTICES_JSON.read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))
        for up in data["upstreams"].values():
            self.assertIn(up["copyright"], text)
            self.assertIn(up["commit"], text)

    def test_the_manifest_names_the_two_bundles_by_the_directories_the_tool_makes(self):
        # Under apps/fm-audio until the first Release, at the root after it (docs/fm-audio.md).
        path = next(p for p in (ROOT / "fm-audio-assets.manifest.json", ROOT / "apps/fm-audio/fm-audio-assets.manifest.json") if p.exists())
        manifest = json.loads(path.read_text())
        self.assertEqual(manifest["version"], 2)
        dirs = {b["name"]: b["dir"] for b in manifest["bundles"]}
        self.assertEqual(dirs, {
            "fm-audio.tar.gz": fm_audio.BUNDLE.relative_to(ROOT).as_posix(),
            "fm-audio-sources.tar.gz": fm_audio.SOURCES.relative_to(ROOT).as_posix(),
        })
        data = fm_audio.load_engines()
        self.assertEqual(data["source_offer"]["asset"], "fm-audio-sources.tar.gz")
        self.assertEqual(data["source_offer"]["manifest"], "fm-audio-assets.manifest.json")

    @unittest.skipUnless((fm_audio.BUNDLE / fm_audio.BUNDLE_INDEX).exists() and (fm_audio.SOURCES / fm_audio.SOURCES_INDEX).exists(),
                         "束が作られていません (scripts/fm-audio/build.sh)")
    def test_the_built_bundle_and_its_sources_pass(self):
        self.assertEqual(fm_audio.check_bundle(fm_audio.load_engines(), fm_audio.BUNDLE, fm_audio.SOURCES), [])



class EnginesJsonMutations(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)

    def mutated(self, change):
        data = copy.deepcopy(self.fx.data)
        change(data)
        return fm_audio.check_engines(data, self.fx.apps)

    def test_the_fixture_is_clean(self):
        self.assertEqual(fm_audio.check_engines(self.fx.data, self.fx.apps), [])
        self.assertEqual(self.fx.problems(), [])

    def test_a_commit_that_is_not_40_hex_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["upstreams"]["fakeup"].update(commit="main")), "40 桁"))

    def test_a_tarball_url_that_is_not_the_commits_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["upstreams"]["fakeup"].update(tarball_url="https://github.com/example/fakeup/archive/main.tar.gz")), "tarball_url"))

    def test_a_missing_sha256_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["upstreams"]["fakeup"].update(sha256="abc")), "sha256"))

    def test_the_license_text_removed_is_refused(self):
        (self.fx.apps / "licenses/Fake-License-fakeup.txt").unlink()
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "ライセンス文がありません"))

    def test_a_license_text_that_changed_is_refused(self):
        (self.fx.apps / "licenses/Fake-License-fakeup.txt").write_text(LICENSE_TEXT + "x")
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "license_sha256"))

    def test_a_license_text_without_the_copyright_line_is_refused(self):
        self.fx.data["upstreams"]["fakeup"]["copyright"] = "Copyright (c) 1999, Someone Else"
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "著作権表示の行"))

    def test_a_license_that_is_not_taken_in_is_refused(self):
        for denied in ("CC-BY-NC-SA-4.0", "AGPL-3.0-only"):
            problems = self.mutated(lambda d: (d["upstreams"]["fakeup"].update(license=denied), d["engines"][0].update(license_expression=denied)))
            self.assertTrue(has(problems, "取り込まない決め"), denied)

    def test_an_engine_expression_that_leaves_out_an_upstreams_license_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["engines"][0].update(license_expression="BSD-3-Clause")), "license_expression に fakeup"))

    def test_a_toolchain_that_is_not_pinned_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["toolchain"].update(image="emscripten/emsdk:4.0.10")), "@sha256"))
        self.assertTrue(has(self.mutated(lambda d: d["toolchain"].update(flags=["-O2"])), "DYNAMIC_EXECUTION"))
        self.assertTrue(has(self.mutated(lambda d: d["toolchain"].update(flags=["-sDYNAMIC_EXECUTION=0"])), "MAXIMUM_MEMORY"))

    def test_an_engine_that_names_no_upstream_or_an_unknown_one_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["engines"][0].update(upstreams=[])), "upstreams"))
        self.assertTrue(has(self.mutated(lambda d: d["engines"][0].update(upstreams=["nope"])), "upstreams"))

    def test_a_file_name_that_climbs_is_refused(self):
        self.assertTrue(has(self.mutated(lambda d: d["engines"][0].update(assets=["../worker.js"])), "ファイル名"))

    def test_a_patch_that_changed_is_refused(self):
        (self.fx.apps / "patches").mkdir()
        (self.fx.apps / "patches/one.patch").write_text("--- a\n+++ b\n")
        self.fx.data["upstreams"]["fakeup"]["patches"] = [{"path": "patches/one.patch", "sha256": "0" * 64}]
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "パッチの sha256"))


class VendoredUpstream(unittest.TestCase):
    """An upstream that is one file of a repository, kept as it is (the kss-drivers repository has five drivers more than the one the bundle may carry): pinned by the file's
    bytes, with the terms it is held to named with where they were read, and carried by the engine's own directory into the sources instead of a tarball."""

    VENDORED = b"/* a driver */\r\n0x01,0x02,0x03,\r\n0x04,0x05\r\n"
    TERMS = "Terms of Vend\n\nVend (C) Some Authors\n\nThe program must not be modified.\n"

    def setUp(self):
        self.fx = Fixture(self)
        data = self.fx.data
        (self.fx.apps / "fake-engine/drivers").mkdir()
        (self.fx.apps / "fake-engine/drivers/vend.h").write_bytes(self.VENDORED)
        (self.fx.apps / "licenses/LicenseRef-Vend-terms.txt").write_text(self.TERMS)
        data["upstreams"]["vend"] = {
            "name": "Vend", "repo": "https://github.com/example/drivers", "commit": COMMIT,
            "vendored": {"path": "fake-engine/drivers/vend.h", "member": "vend.h", "sha256": hashlib.sha256(self.VENDORED).hexdigest(), "size": len(self.VENDORED),
                         "tarball_sha256": "b" * 64},
            "license": "LicenseRef-Vend", "license_source": {"url": "https://example.com/terms", "retrieved": "2026-11-15"},
            "license_path": "licenses/LicenseRef-Vend-terms.txt", "license_sha256": hashlib.sha256(self.TERMS.encode()).hexdigest(),
            "copyright": "Vend (C) Some Authors",
            "provenance": {"ja": ["出どころの文。"], "en": ["A sentence of origin."]},
        }
        data["engines"][0]["upstreams"].append("vend")
        data["engines"][0]["license_expression"] = "MIT AND LicenseRef-Vend"
        self.fx.write_engines()
        self.fx.assemble()

    def check(self, change):
        data = copy.deepcopy(self.fx.data)
        change(data)
        return fm_audio.check_engines(data, self.fx.apps)

    def test_it_is_clean_and_the_bundle_and_its_sources_pass(self):
        self.assertEqual(fm_audio.check_engines(self.fx.data, self.fx.apps), [])
        self.assertEqual(self.fx.problems(), [])

    def test_the_sources_hold_the_file_and_no_tarball_of_it_and_the_plan_has_no_row_for_it(self):
        self.assertEqual((self.fx.source_apps / "fake-engine/drivers/vend.h").read_bytes(), self.VENDORED)
        self.assertEqual([p.name for p in (self.fx.source_apps / ".cache/upstream").iterdir()], [fm_audio.tarball_name("fakeup", self.fx.data["upstreams"]["fakeup"])])
        self.assertEqual((self.fx.bundle / "licenses/LicenseRef-Vend-terms.txt").read_text(), self.TERMS)
        with mock.patch.object(fm_audio, "load_engines", return_value=self.fx.data), mock.patch("builtins.print") as printed:
            fm_audio.cmd_plan(mock.Mock(ids=[]))
        rows = [call.args[0] for call in printed.call_args_list]
        self.assertTrue(rows and not any("vend" in row and row.startswith("upstream") for row in rows), rows)
        self.assertIn(f"upstream\tvend\t{COMMIT}\t{hashlib.sha256(self.VENDORED).hexdigest()}", fm_audio.engine_inputs(self.fx.data, self.fx.data["engines"][0], self.fx.apps, self.fx.tools))

    def test_the_notice_names_it_with_its_copyright_and_its_provenance_and_says_nothing_was_changed(self):
        text, doc = fm_audio.render_notices(self.fx.data, self.fx.apps)
        self.assertIn("Vend (C) Some Authors", text)
        self.assertIn("A sentence of origin.", text)
        self.assertIn("Terms of Vend", text)
        self.assertFalse(doc["upstreams"]["vend"]["modified"])

    def test_a_file_that_is_not_the_pinned_bytes_is_refused_in_the_tree_and_in_the_sources(self):
        (self.fx.apps / "fake-engine/drivers/vend.h").write_bytes(self.VENDORED + b"x")
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "sha256 が vendored.sha256 と違います"))
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "大きさ"))
        (self.fx.apps / "fake-engine/drivers/vend.h").write_bytes(self.VENDORED)
        (self.fx.source_apps / "fake-engine/drivers/vend.h").write_bytes(self.VENDORED + b"x")
        self.assertTrue(has(self.fx.problems(), "vend のファイル fake-engine/drivers/vend.h がソースの束にないか違います"))

    def test_a_row_without_where_the_terms_were_read_is_refused(self):
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"].pop("license_source")), "license_source.url"))
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"]["license_source"].update(url="http://example.com/t")), "license_source.url"))
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"]["license_source"].update(retrieved="yesterday")), "license_source.retrieved"))

    def test_a_vendored_row_does_not_also_name_a_tarball_a_license_file_or_patches(self):
        for key, value in (("tarball_url", "https://github.com/example/drivers/archive/" + COMMIT + ".tar.gz"), ("sha256", "a" * 64), ("license_file", "LICENSE"), ("patches", [])):
            self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"].update({key: value})), f"{key} は置きません"), key)

    def test_a_pinned_file_that_is_not_in_the_tree_is_refused(self):
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"]["vendored"].update(path="fake-engine/drivers/none.h")), "vendored.path のファイルがありません"))
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"]["vendored"].update(path="../x")), "vendored.path"))

    def test_the_license_text_must_hold_the_copyright_line_as_for_any_upstream(self):
        self.assertTrue(has(self.check(lambda d: d["upstreams"]["vend"].update(copyright="Someone Else (C)")), "著作権表示の行"))

    def test_a_vendored_upstream_is_not_pinned_or_fetched(self):
        with mock.patch.object(fm_audio, "load_engines", return_value=self.fx.data):
            with self.assertRaises(fm_audio.Problem):
                fm_audio.cmd_pin(mock.Mock(id="vend", commit=COMMIT))


class Upstreams(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)
        self.up = self.fx.data["upstreams"]["fakeup"]
        self.cache = self.fx.dir / "cache2"

    def download_of(self, payload):
        def download(url, out):
            Path(out).write_bytes(payload)
        return mock.patch.object(fm_audio, "download", download)

    def test_a_tarball_whose_sha256_is_not_pinned_is_refused_and_not_kept(self):
        with self.download_of(fake_tarball() + b"x"):
            with self.assertRaises(fm_audio.Problem) as raised:
                fm_audio.fetch_upstream("fakeup", self.up, self.cache, self.fx.apps)
        self.assertIn("sha256", str(raised.exception))
        self.assertEqual(list(self.cache.glob("*.tar.gz")), [])
        self.assertEqual(list(self.cache.glob("*.partial")), [])

    def test_a_tarball_that_names_another_commit_is_refused_even_when_its_sha256_is_pinned(self):
        other = fake_tarball(comment="f" * 40)
        self.up["sha256"] = hashlib.sha256(other).hexdigest()
        with self.download_of(other):
            with self.assertRaises(fm_audio.Problem) as raised:
                fm_audio.fetch_upstream("fakeup", self.up, self.cache, self.fx.apps)
        self.assertIn("コミット", str(raised.exception))

    def test_a_tarball_whose_license_is_not_the_one_in_the_repository_is_refused(self):
        other = fake_tarball(license_text=LICENSE_TEXT + "changed\n")
        self.up["sha256"] = hashlib.sha256(other).hexdigest()
        with self.download_of(other):
            with self.assertRaises(fm_audio.Problem) as raised:
                fm_audio.fetch_upstream("fakeup", self.up, self.cache, self.fx.apps)
        self.assertIn("ライセンス文", str(raised.exception))

    def test_the_pinned_tarball_is_kept_and_a_cached_one_that_went_bad_is_thrown_away(self):
        with self.download_of(fake_tarball()):
            path = fm_audio.fetch_upstream("fakeup", self.up, self.cache, self.fx.apps)
        self.assertEqual(path.read_bytes(), fake_tarball())
        path.write_bytes(b"corrupt")
        with self.download_of(fake_tarball()):
            again = fm_audio.fetch_upstream("fakeup", self.up, self.cache, self.fx.apps)
        self.assertEqual(again.read_bytes(), fake_tarball())

    def test_only_github_is_fetched(self):
        with self.assertRaises(fm_audio.Problem):
            fm_audio.download("https://example.com/x.tar.gz", self.fx.dir / "x")


class BundleMutations(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)

    def test_a_pinned_sha256_changed_by_one_character_fails(self):
        data = copy.deepcopy(self.fx.data)
        sha = data["upstreams"]["fakeup"]["sha256"]
        data["upstreams"]["fakeup"]["sha256"] = ("0" if sha[0] != "0" else "1") + sha[1:]
        problems = self.fx.problems(data)
        self.assertTrue(has(problems, "sha256 が engines.json と違います"), problems)
        self.assertTrue(has(problems, "束を作った入力"), problems)

    def test_a_file_of_the_bundle_changed_fails(self):
        (self.fx.bundle / "engines/fake-engine/fake.mjs").write_text("export default function () { return 1; }\n")
        self.assertTrue(has(self.fx.problems(), "sha256 が目録と違います: engines/fake-engine/fake.mjs"))

    def test_the_license_notice_removed_from_the_bundle_fails(self):
        (self.fx.bundle / "licenses/Fake-License-fakeup.txt").unlink()
        problems = self.fx.problems()
        self.assertTrue(has(problems, "束のライセンス文が違うかありません"), problems)
        (self.fx.bundle / "THIRD_PARTY_NOTICES.txt").unlink()
        self.assertTrue(has(self.fx.problems(), "THIRD_PARTY_NOTICES.txt"))

    def test_a_notice_that_says_something_else_than_engines_json_fails(self):
        notices = json.loads((self.fx.bundle / "notices.json").read_text())
        notices["engines"][0]["license_expression"] = "Apache-2.0"
        (self.fx.bundle / "notices.json").write_text(json.dumps(notices, indent=2, ensure_ascii=False) + "\n")
        problems = self.fx.problems()
        self.assertTrue(has(problems, "notices.json が engines.json から作ったものと違います"), problems)

    def test_the_bundle_says_another_license_than_engines_json_fails(self):
        data = copy.deepcopy(self.fx.data)
        data["engines"][0]["license_expression"] = "MIT AND GPL-2.0-or-later"
        data["upstreams"]["fakeup"]["license"] = "MIT"
        self.assertTrue(has(self.fx.problems(data), "ライセンスの表示が engines.json と違います"))

    def test_a_file_the_index_does_not_list_fails(self):
        (self.fx.bundle / "engines/fake-engine/extra.js").write_text("1\n")
        self.assertTrue(has(self.fx.problems(), "目録にないファイル"))

    def test_an_engine_missing_from_the_bundle_fails(self):
        index = json.loads((self.fx.bundle / "bundle.json").read_text())
        index["engines"] = []
        (self.fx.bundle / "bundle.json").write_text(json.dumps(index))
        self.assertTrue(has(self.fx.problems(), "束に engine fake-engine がありません"))

    def test_a_script_that_builds_code_from_a_string_fails(self):
        for body in ("eval('1');\n", "const f = new Function('return 1');\n", "Function('return 1')();\n"):
            fx = Fixture(self)
            (fx.build / "fake-engine/fake.mjs").write_text(body)
            fx.assemble()
            self.assertTrue(has(fx.problems(), "文字列からコードを作る"), body)

    def test_a_word_that_only_looks_like_eval_does_not_fail(self):
        (self.fx.build / "fake-engine/fake.mjs").write_text("const retrieval = 1; evaluate(retrieval); // medieval (x)\n")
        self.fx.assemble()
        self.assertEqual(self.fx.problems(), [])

    def test_a_rom_table_that_is_not_ours_fails(self):
        table = bytes(range(32))
        (self.fx.build / "fake-engine/fake.wasm").write_bytes(b"\0asm\1\0\0\0" + b"\x00" * 16 + table + b"\x00" * 16)
        self.fx.assemble()
        data = copy.deepcopy(self.fx.data)
        data["rom_signatures"] = [{"name": "someone's ym2608 rom", "hex": table.hex()}]
        self.assertTrue(has(self.fx.problems(data), "自作でない ROM の表"))
        self.assertEqual(self.fx.problems(), [])

    def test_a_wasm_that_is_not_one_fails(self):
        (self.fx.build / "fake-engine/fake.wasm").write_bytes(b"not wasm")
        self.fx.assemble()
        self.assertTrue(has(self.fx.problems(), "WASM ではありません"))

    def test_a_bundle_built_with_another_emscripten_is_refused_at_assembly(self):
        (self.fx.build / "build-info.json").write_text(json.dumps({"emcc": "emcc 3.1.0"}))
        with self.assertRaises(fm_audio.Problem):
            self.fx.assemble()

    def test_a_wrapper_changed_after_the_build_fails(self):
        (self.fx.apps / "fake-engine/wrapper.c").write_text("int other;\n")
        problems = self.fx.problems()
        self.assertTrue(has(problems, "束を作った入力"), problems)


class SourceBundleMutations(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self)

    def test_an_upstream_tarball_removed_from_the_sources_fails(self):
        for tarball in (self.fx.source_apps / ".cache/upstream").iterdir():
            tarball.unlink()
        problems = self.fx.problems()
        self.assertTrue(has(problems, "上流 fakeup のソース"), problems)
        self.assertTrue(has(problems, "ソースの束にありません"), problems)

    def test_a_wrapper_removed_from_the_sources_fails(self):
        (self.fx.source_apps / "fake-engine/wrapper.c").unlink()
        problems = self.fx.problems()
        self.assertTrue(has(problems, "ソースの束にありません: apps/fm-audio/fake-engine/wrapper.c"), problems)
        self.assertTrue(has(problems, "バイナリとソースが対応しません"), problems)

    def test_a_wrapper_changed_in_the_sources_fails(self):
        (self.fx.source_apps / "fake-engine/wrapper.c").write_text("int sneaky;\n")
        problems = self.fx.problems()
        self.assertTrue(has(problems, "ソースの束の sha256 が目録と違います"), problems)

    def test_a_tarball_changed_in_the_sources_fails(self):
        path = next((self.fx.source_apps / ".cache/upstream").iterdir())
        path.write_bytes(path.read_bytes() + b"x")
        self.assertTrue(has(self.fx.problems(), "sha256"))

    def test_an_upstream_tarball_of_another_commit_swapped_in_fails(self):
        path = next((self.fx.source_apps / ".cache/upstream").iterdir())
        path.write_bytes(fake_tarball(comment="f" * 40))
        problems = self.fx.problems()
        self.assertTrue(has(problems, "tarball の sha256 が engines.json と違います"), problems)

    def test_a_file_the_index_does_not_list_fails(self):
        (self.fx.source_apps / "fake-engine/extra.c").write_text("1\n")
        self.assertTrue(has(self.fx.problems(), "ソースの束の目録にないファイル"))

    def test_the_source_bundle_holds_the_build_recipe_in_the_repositorys_layout(self):
        files = fm_audio.tree_files(self.fx.sources)
        for expected in ("BUILD.txt", "apps/fm-audio/engines.json", "apps/fm-audio/THIRD_PARTY_NOTICES.txt", "apps/fm-audio/notices.json",
                         "scripts/fm-audio/fm_audio.py", "scripts/fm-audio/build.sh", "scripts/fm-audio/build-in-container.sh",
                         "apps/fm-audio/licenses/Fake-License-fakeup.txt", "apps/fm-audio/licenses/MIT-fakert.txt",
                         "apps/fm-audio/fake-engine/build.sh", "apps/fm-audio/fake-engine/wrapper.c"):
            self.assertIn(expected, files)
        self.assertTrue(any(f.startswith("apps/fm-audio/.cache/upstream/fakeup-") for f in files))
        self.assertEqual([f for f in files if not f.startswith(("apps/fm-audio/", "scripts/fm-audio/"))], ["BUILD.txt", "SOURCES.json"])

    def test_the_build_scripts_missing_from_the_sources_fail(self):
        (self.fx.sources / "scripts/fm-audio/build.sh").unlink()
        self.assertTrue(has(self.fx.problems(), "束だけでは作り直せません"))

    def test_the_build_script_changed_in_the_sources_fails(self):
        (self.fx.sources / "scripts/fm-audio/build-in-container.sh").write_text("#!/usr/bin/env bash\necho other\n")
        problems = self.fx.problems()
        self.assertTrue(has(problems, "バイナリとソースが対応しません"), problems)

    def test_a_patch_is_in_the_sources_and_its_digest_is_in_the_inputs(self):
        (self.fx.apps / "patches").mkdir()
        patch = self.fx.apps / "patches/one.patch"
        patch.write_text("--- a/src/core.c\n+++ b/src/core.c\n")
        self.fx.data["upstreams"]["fakeup"]["patches"] = [{"path": "patches/one.patch", "sha256": hashlib.sha256(patch.read_bytes()).hexdigest()}]
        self.fx.write_engines()
        before = self.fx.assemble()["engines"][0]["inputs_digest"]
        self.assertTrue((self.fx.source_apps / "patches/one.patch").is_file())
        self.assertEqual(self.fx.problems(), [])
        (self.fx.source_apps / "patches/one.patch").unlink()
        self.assertTrue(has(self.fx.problems(), "パッチ"))
        patch.write_text("--- a/src/core.c\n+++ b/src/core.c\n@@\n")
        self.fx.data["upstreams"]["fakeup"]["patches"][0]["sha256"] = hashlib.sha256(patch.read_bytes()).hexdigest()
        self.assertNotEqual(self.fx.assemble()["engines"][0]["inputs_digest"], before)


class Distribution(unittest.TestCase):
    """The bundle and the source bundle go through scripts/assets-dist.py (pack, unpack) as two bundles of
    one manifest, and the unpacked trees still pass the check."""

    def test_pack_then_unpack_keeps_the_guards_passing(self):
        fx = Fixture(self)
        tree = fx.dir / "tree"
        (tree / "apps/frontend-web/public/libs").mkdir(parents=True)
        (tree / "apps/fm-audio").mkdir(parents=True)
        shutil.copytree(fx.bundle, tree / "apps/frontend-web/public/libs/fm-audio")
        shutil.copytree(fx.sources, tree / "apps/fm-audio/sources")
        path = next(p for p in (ROOT / "fm-audio-assets.manifest.json", ROOT / "apps/fm-audio/fm-audio-assets.manifest.json") if p.exists())
        real = json.loads(path.read_text())
        real["root"] = str(tree)  # an absolute root: the tool joins it onto the repository's
        manifest = fx.dir / "fm-audio-assets.manifest.json"
        manifest.write_text(json.dumps(real))
        assets_dist.cmd_pack(mock.Mock(manifest=str(manifest), tag="fm-audio-test"))
        packed = json.loads(manifest.read_text())
        self.assertEqual(packed["release_tag"], "fm-audio-test")
        self.assertEqual({b["name"] for b in packed["bundles"]}, {"fm-audio.tar.gz", "fm-audio-sources.tar.gz"})
        archives = assets_dist.dist_dir(manifest)
        cache, root = fx.dir / "cache-dist", fx.dir / "unpacked"
        cache.mkdir()
        for bundle in packed["bundles"]:
            self.assertRegex(bundle["sha256"], r"^[0-9a-f]{64}$")
            shutil.copyfile(archives / bundle["name"], cache / f"{bundle['sha256']}.tar.gz")
        assets_dist.cmd_unpack(mock.Mock(manifest=str(manifest), select=[], cache=str(cache), into=str(root)))
        bundle_dir = root / "apps/frontend-web/public/libs/fm-audio"
        sources_dir = root / "apps/fm-audio/sources"
        self.assertTrue((bundle_dir / ".bundle-sha256").exists())
        self.assertEqual(fm_audio.check_bundle(fx.data, bundle_dir, sources_dir, apps_dir=fx.apps, tools_dir=fx.tools), [])
        # and a source bundle with one file less is what the check finds
        (sources_dir / "apps/fm-audio/fake-engine/wrapper.c").unlink()
        self.assertTrue(has(fm_audio.check_bundle(fx.data, bundle_dir, sources_dir, apps_dir=fx.apps, tools_dir=fx.tools), "ソースの束にありません"))


class SourceOffer(unittest.TestCase):
    """The notices, the screen and the manifest say one thing about where the source bundle is
    (fm-audio-source-offer-2026-11-21.md)."""

    def test_the_notices_say_the_same_origin_path_and_the_manifest_puts_the_archive_there(self):
        data = fm_audio.load_engines()
        offer = data["source_offer"]
        self.assertEqual((offer["asset"], offer["path"]), ("fm-audio-sources.tar.gz", "/libs/fm-audio-sources.tar.gz"))
        text, doc = fm_audio.render_notices(data)
        self.assertIn(offer["path"], text)
        self.assertEqual(doc["source_offer"]["path"], offer["path"])
        manifest = json.loads((ROOT / "fm-audio-assets.manifest.json").read_text())
        # the file the server serves is the very archive of the source bundle, placed under the site's public/ at the notice's path
        row = next(f for f in manifest["files"] if f["asset"] == offer["asset"])
        self.assertEqual(row["path"], "apps/frontend-web/public" + offer["path"])
        bundle = next(b for b in manifest["bundles"] if b["name"] == offer["asset"])
        self.assertEqual((row["sha256"], row["size"]), (bundle["sha256"], bundle["size"]))
        self.assertTrue(fm_audio.check_engines(data) == [])

    def test_an_offer_that_points_anywhere_else_is_refused(self):
        fx = Fixture(self)
        for key, value in (("path", "/elsewhere.tar.gz"), ("path", "https://example.com/fm-audio-sources.tar.gz"), ("asset", "other.tar.gz")):
            data = copy.deepcopy(fx.data)
            data["source_offer"][key] = value
            self.assertTrue(any("source_offer" in problem for problem in fm_audio.check_engines(data, fx.apps)), (key, value))
        data = copy.deepcopy(fx.data)
        del data["source_offer"]["path"]
        self.assertTrue(any("source_offer.path" in problem for problem in fm_audio.check_engines(data, fx.apps)))


class TrimmedUpstream(unittest.TestCase):
    """mdxmini's tarball without src/ym2151.c (M6): the pin records the original and what went."""

    def setUp(self):
        self.fx = Fixture(self)
        self.up = self.fx.data["upstreams"]["fakeup"]
        self.original = fake_tarball()
        self.cut = self.fx.dir / "cut.tar.gz"
        fm_audio.trim_tarball(self.write(self.original), self.cut, ["src/core.c"])
        self.up["sha256"] = fm_audio.sha256_of(self.cut)
        self.up["trimmed"] = {"original_sha256": hashlib.sha256(self.original).hexdigest(), "remove": ["src/core.c"],
                              "reason": {"ja": ["理由"], "en": ["reason"]}}

    def write(self, payload):
        path = self.fx.dir / "orig.tar.gz"
        path.write_bytes(payload)
        return path

    def test_the_cut_one_keeps_the_commit_the_license_and_every_other_member_and_is_the_same_bytes_each_time(self):
        with tarfile.open(self.cut) as tar:
            self.assertEqual([m.name for m in tar], ["fakeup-x/LICENSE"])
        self.assertEqual(fm_audio.tarball_commit(self.cut), COMMIT)
        again = self.fx.dir / "again.tar.gz"
        fm_audio.trim_tarball(self.write(self.original), again, ["src/core.c"])
        self.assertEqual(again.read_bytes(), self.cut.read_bytes())
        fm_audio.verify_tarball(self.cut, "fakeup", self.up, self.fx.apps)
        self.assertEqual(fm_audio.check_engines(self.fx.data, self.fx.apps), [])

    def test_a_cut_tarball_that_still_holds_the_removed_file_is_refused(self):
        self.up["sha256"] = hashlib.sha256(self.original).hexdigest()
        with self.assertRaises(fm_audio.Problem) as raised:
            fm_audio.verify_tarball(self.write(self.original), "fakeup", self.up, self.fx.apps)
        self.assertIn("削ったはず", str(raised.exception))

    def test_a_file_that_is_not_in_the_tarball_cannot_be_removed(self):
        with self.assertRaises(fm_audio.Problem):
            fm_audio.trim_tarball(self.write(self.original), self.fx.dir / "x.tar.gz", ["src/absent.c"])

    def test_the_download_is_cut_only_when_it_is_the_recorded_original(self):
        def download_of(payload):
            return mock.patch.object(fm_audio, "download", lambda url, out: Path(out).write_bytes(payload))
        partial = self.fx.dir / "p.partial"
        with download_of(self.original):
            fm_audio.download_pinned("fakeup", self.up, partial, self.fx.apps)
        self.assertEqual(partial.read_bytes(), self.cut.read_bytes())
        with download_of(self.original + b"x"):
            with self.assertRaises(fm_audio.Problem) as raised:
                fm_audio.download_pinned("fakeup", self.up, self.fx.dir / "q.partial", self.fx.apps)
        self.assertIn("original_sha256", str(raised.exception))

    def test_the_notice_names_the_original_and_what_was_removed(self):
        text, doc = fm_audio.render_notices(self.fx.data, self.fx.apps)
        self.assertIn(self.up["trimmed"]["original_sha256"], text)
        self.assertIn("src/core.c を除いたもの", text)
        self.assertEqual(doc["upstreams"]["fakeup"]["trimmed"]["removed"], ["src/core.c"])

    def test_the_trim_row_is_checked(self):
        for change in (lambda t: t.update(original_sha256="zz"), lambda t: t.update(remove=[]), lambda t: t.update(remove=["../x"]),
                       lambda t: t.update(reason={"ja": ["a"], "en": []}), lambda t: t.update(original_sha256=self.up["sha256"])):
            data = copy.deepcopy(self.fx.data)
            change(data["upstreams"]["fakeup"]["trimmed"])
            self.assertTrue(any("trimmed" in problem for problem in fm_audio.check_engines(data, self.fx.apps)))

    def test_the_real_mdxmini_pin_drops_the_emulator_of_unknown_licence_and_the_notice_says_so(self):
        data = fm_audio.load_engines()
        up = data["upstreams"]["mdxmini"]
        self.assertEqual(up["trimmed"]["remove"], ["src/ym2151.c"])
        self.assertNotEqual(up["trimmed"]["original_sha256"], up["sha256"])
        cached = fm_audio.CACHE / fm_audio.tarball_name("mdxmini", up)
        # A cache left from before the trim holds the original: fetch_upstream drops it
        # and takes the pinned bytes again, so only the pinned bytes are looked into.
        if cached.exists() and fm_audio.sha256_of(cached) == up["sha256"]:
            fm_audio.verify_tarball(cached, "mdxmini", up)
            with tarfile.open(cached) as tar:
                names = [m.name.split("/", 1)[-1] for m in tar]
            self.assertNotIn("src/ym2151.c", names)
            self.assertIn("src/mdxmini.c", names)
        text, _ = fm_audio.render_notices(data)
        self.assertIn(up["trimmed"]["original_sha256"], text)

    def test_the_kmz80_notice_states_only_what_the_file_says_and_names_no_licence(self):
        data = fm_audio.load_engines()
        text = " ".join(data["upstreams"]["kmz80"]["provenance"]["en"])
        self.assertIn('the one line "License: PDS"', text)
        self.assertIn("claims no permission", text)
        self.assertIn("does not mean that a license text exists", text)
        for claim in ("public domain", "free to use", "permissive"):
            self.assertNotIn(claim, text)


class Notices(unittest.TestCase):
    def test_the_notice_holds_each_upstreams_license_text_and_say_what_was_changed(self):
        fx = Fixture(self)
        text, doc = fm_audio.render_notices(fx.data, fx.apps)
        self.assertIn(LICENSE_TEXT.rstrip("\n"), text)
        self.assertIn("RAG-System による変更: なし", text)
        self.assertFalse(doc["upstreams"]["fakeup"]["modified"])
        self.assertIn("fm-audio-sources.tar.gz", text)
        (fx.apps / "patches").mkdir()
        (fx.apps / "patches/one.patch").write_text("x\n")
        fx.data["upstreams"]["fakeup"]["patches"] = [{"path": "patches/one.patch", "sha256": hashlib.sha256(b"x\n").hexdigest()}]
        text, doc = fm_audio.render_notices(fx.data, fx.apps)
        self.assertIn("RAG-System による変更: あり (patches/one.patch)", text)
        self.assertTrue(doc["upstreams"]["fakeup"]["modified"])
        self.assertTrue(doc["engines"][0]["modified"])


class SourceBundleStandalone(unittest.TestCase):
    """The source bundle, unpacked on its own, is a tree its own scripts work in
    (GPL: the complete corresponding source, with the scripts that control the build)."""

    def setUp(self):
        self.fx = Fixture(self)
        self.tree = self.fx.dir / "elsewhere"
        shutil.copytree(self.fx.sources, self.tree)

    def test_engines_json_and_the_notices_hold_in_the_unpacked_tree(self):
        data = fm_audio.load_engines(self.tree / "apps/fm-audio/engines.json")
        self.assertEqual(fm_audio.check_engines(data, self.tree / "apps/fm-audio"), [])
        text, doc = fm_audio.render_notices(data, self.tree / "apps/fm-audio")
        self.assertEqual((self.tree / "apps/fm-audio/THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"), text)
        self.assertEqual((self.tree / "apps/fm-audio/notices.json").read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))

    def test_the_bundle_checks_against_the_unpacked_tree_as_it_does_against_the_repository(self):
        problems = fm_audio.check_bundle(self.fx.data, self.fx.bundle, self.tree, apps_dir=self.tree / "apps/fm-audio", tools_dir=self.tree / "scripts/fm-audio")
        self.assertEqual(problems, [])

    def test_its_own_check_runs_from_where_it_was_unpacked(self):
        done = subprocess.run(["python3", "-I", str(self.tree / "scripts/fm-audio/fm_audio.py"), "check"], capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stdout.strip()), (0, "OK fm-audio"), done.stderr)

    def test_its_build_script_works_on_the_unpacked_tree_and_not_on_the_repository(self):
        # A docker that only records: the build script has to fetch from the cache the bundle
        # carries (no download), and mount this tree's own directories.
        record = self.fx.dir / "docker-args"
        fake = self.fx.dir / "docker"
        fake.write_text(f'#!/bin/sh\ncase "$1" in image) exit 0;; run) echo "$@" > {record}; exit 0;; esac\n')
        fake.chmod(0o755)
        done = subprocess.run(["bash", str(self.tree / "scripts/fm-audio/build.sh")], capture_output=True, text=True, env={**os.environ, "FM_AUDIO_DOCKER": str(fake)})
        # the only thing missing is what the recording docker did not build
        self.assertIn("build-info.json", done.stderr)
        self.assertNotIn(str(fm_audio.REPO), done.stderr)
        self.assertNotIn("ダウンロード", done.stderr)
        self.assertIn(f"{self.tree}/apps/fm-audio:/src:ro", record.read_text())
        self.assertIn(f"{self.tree}/scripts/fm-audio/build-in-container.sh:/build-in-container.sh:ro", record.read_text())
        # (it stops after the container, which made nothing: there is no build-info.json to assemble)
        self.assertNotEqual(done.returncode, 0)


class PartialBuild(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture(self, engines=2)

    def test_one_engine_built_alone_passes_when_only_it_is_asked_for(self):
        self.fx.assemble(ids=["fake-engine"])
        self.assertEqual(self.fx.problems(only=["fake-engine"]), [])
        # the notices and the licenses are those of that engine; the bundle holds nothing of the other
        self.assertFalse(any("second-engine" in f for f in fm_audio.tree_files(self.fx.bundle)))
        index = json.loads((self.fx.bundle / "bundle.json").read_text())
        self.assertEqual([row["id"] for row in index["engines"]], ["fake-engine"])

    def test_the_whole_check_refuses_a_bundle_that_lacks_an_engine(self):
        self.fx.assemble(ids=["fake-engine"])
        problems = self.fx.problems()
        self.assertTrue(has(problems, "束に engine second-engine がありません"), problems)

    def test_asking_for_the_engine_that_was_not_built_fails(self):
        self.fx.assemble(ids=["fake-engine"])
        self.assertTrue(has(self.fx.problems(only=["second-engine"]), "束に engine second-engine がありません"))

    def test_an_engine_that_engines_json_does_not_have_is_refused(self):
        self.assertTrue(has(self.fx.problems(only=["nope"]), "engines.json にない engine"))

    def test_the_full_build_passes_both_ways(self):
        self.assertEqual(self.fx.problems(), [])
        self.assertEqual(self.fx.problems(only=["fake-engine", "second-engine"]), [])


class RuntimeNotices(unittest.TestCase):
    """What Emscripten puts in the glue and the WASM is shown with its license text."""

    def setUp(self):
        self.fx = Fixture(self)

    def test_the_notice_holds_the_runtime_parts_and_their_license_texts(self):
        text, doc = fm_audio.render_notices(self.fx.data, self.fx.apps)
        self.assertIn(RUNTIME_TEXT.rstrip("\n"), text)
        self.assertIn("Copyright (c) 2026, Runtime Authors", text)
        self.assertEqual(doc["runtime"]["fakert"]["license"], "MIT")
        self.assertTrue((self.fx.bundle / "licenses/MIT-fakert.txt").is_file())

    def test_a_missing_runtime_table_is_refused(self):
        del self.fx.data["toolchain"]["runtime"]
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "toolchain.runtime"))

    def test_a_runtime_license_text_removed_or_changed_is_refused(self):
        (self.fx.apps / "licenses/MIT-fakert.txt").write_text(RUNTIME_TEXT + "x")
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "license_sha256"))
        (self.fx.apps / "licenses/MIT-fakert.txt").unlink()
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "ライセンス文がありません"))

    def test_a_runtime_license_that_is_not_taken_in_is_refused(self):
        self.fx.data["toolchain"]["runtime"]["fakert"]["license"] = "CC-BY-NC-4.0"
        self.assertTrue(has(fm_audio.check_engines(self.fx.data, self.fx.apps), "取り込まない決め"))

    def test_the_runtime_license_removed_from_the_bundle_fails(self):
        (self.fx.bundle / "licenses/MIT-fakert.txt").unlink()
        self.assertTrue(has(self.fx.problems(), "束のライセンス文が違うかありません: MIT-fakert.txt"))

    def test_the_plan_names_the_runtime_texts_the_container_has_to_match(self):
        with mock.patch.object(fm_audio, "load_engines", lambda path=None: self.fx.data):
            out = io.StringIO()
            with mock.patch("sys.stdout", out):
                fm_audio.cmd_plan(mock.Mock(ids=[]))
        self.assertIn(f"runtime\tfakert\t/emsdk/fake/LICENSE\t{hashlib.sha256(RUNTIME_TEXT.encode()).hexdigest()}", out.getvalue())

    def test_the_real_runtime_table_names_the_parts_the_build_links(self):
        runtime = fm_audio.load_engines()["toolchain"]["runtime"]
        self.assertEqual(set(runtime), {"emscripten", "musl", "libcxx", "libcxxabi", "compiler-rt"})
        for part in runtime.values():
            self.assertTrue(part["image_path"].startswith("/emsdk/upstream/emscripten/"))


class BuildScripts(unittest.TestCase):
    """The container that runs the build keeps its isolation, and every sha256 is checked before use."""

    def setUp(self):
        self.build = (fm_audio.TOOLS / "build.sh").read_text(encoding="utf-8")
        self.inside = (fm_audio.TOOLS / "build-in-container.sh").read_text(encoding="utf-8")

    def test_the_real_scripts_pass(self):
        self.assertEqual(fm_audio.check_build_isolation(self.build), [])
        self.assertEqual(fm_audio.check_container_script(self.inside), [])
        self.assertEqual(fm_audio.check_build_scripts(), [])

    def mutated(self, old, new, text=None):
        text = self.build if text is None else text
        # in the docker command, not in the comment above it that names the same flags
        head, found, tail = text.rpartition(old)
        self.assertTrue(found, old)
        return fm_audio.check_build_isolation(head + new + tail)

    def test_each_isolating_flag_is_held(self):
        for old, new, what in (("--network none", "", "ネットワーク"), ("--read-only", "", "読み取り専用"), ("--cap-drop ALL", "", "ケイパビリティ"),
                               ("--security-opt no-new-privileges", "", "権限を増やさない"), ("--user", "--userr", "--user"),
                               ("--pids-limit 512", "", "--pids-limit"), ("--memory 6g", "", "--memory")):
            problems = self.mutated(old, new)
            self.assertTrue(has(problems, what), (old, problems))

    def test_a_network_that_is_not_none_is_not_the_flag(self):
        self.assertTrue(has(self.mutated("--network none", "--network bridge"), "ネットワークを切る"))

    def test_the_mounts_are_read_only_but_the_output(self):
        for container in ("/src", "/upstream", "/plan.tsv", "/build-in-container.sh"):
            problems = self.mutated(f"{container}:ro", container)
            self.assertTrue(has(problems, f"{container} は読み取り専用"), (container, problems))
        problems = self.mutated('-v "$work/out:/out"', '-v "$work/out:/out" -v "$root:/repo"')
        self.assertTrue(has(problems, "/repo が書き込めます"), problems)
        problems = self.mutated('-v "$work/out:/out"', '-v "$work/out:/out" -v /var/run/docker.sock:/var/run/docker.sock')
        self.assertTrue(has(problems, "docker.sock"), problems)
        self.assertTrue(has(self.mutated('-v "$work/out:/out"', ""), "/out がマウントされていません"))

    def test_options_that_open_the_container_are_refused(self):
        for option in ("--privileged", "--cap-add SYS_ADMIN", "--network=host", "--device /dev/kvm", "--pid host"):
            self.assertTrue(has(self.mutated("--read-only", f"--read-only {option}"), option.split()[0].split("=")[0]), option)

    def container(self, old, new):
        self.assertIn(old, self.inside)
        return fm_audio.check_container_script(self.inside.replace(old, new))

    def test_the_container_script_checks_before_it_unpacks_or_applies(self):
        # the checks gone
        problems = fm_audio.check_container_script(self.inside.replace("sha256sum --check --strict -", "true"))
        for what in ("上流の tarball", "パッチ", "plan の upstream", "plan の patch", "plan の runtime"):
            self.assertTrue(has(problems, what), (what, problems))
        # the unpacking moved before its check
        problems = self.container('  echo "$sha  /upstream/$file" | sha256sum --check --strict -\n', "")
        self.assertTrue(has(problems, "plan の upstream"), problems)

    def test_the_work_directory_is_fixed_and_the_engine_script_does_not_read_the_plan(self):
        self.assertTrue(has(self.container("work=/tmp/fm-audio-work", 'work="$(mktemp -d)"'), "/tmp/fm-audio-work"))
        self.assertTrue(has(self.container(' </dev/null', ""), "</dev/null"))

    def test_a_build_script_without_docker_run_is_refused(self):
        self.assertTrue(has(fm_audio.check_build_isolation("echo nothing\n"), "docker run"))


class LinkedBuildOutput(unittest.TestCase):
    """The build writes what it likes under its output directory: a link out of it is not copied into the bundle."""

    def setUp(self):
        self.fx = Fixture(self)
        self.secret = self.fx.dir / "secret.txt"
        self.secret.write_text("host secret\n")

    def test_a_link_in_place_of_an_output_is_refused(self):
        target = self.fx.build / "fake-engine/fake.mjs"
        target.unlink()
        target.symlink_to(self.secret)
        with self.assertRaises(fm_audio.Problem) as raised:
            self.fx.assemble()
        self.assertIn("シンボリックリンク", str(raised.exception))
        self.assertFalse(any("secret" in p.read_text() for p in self.fx.bundle.rglob("*") if p.is_file()))

    def test_a_link_to_a_directory_is_refused(self):
        outside = self.fx.dir / "outside"
        outside.mkdir()
        (outside / "fake.mjs").write_text("host file\n")
        shutil.rmtree(self.fx.build / "fake-engine")
        (self.fx.build / "fake-engine").symlink_to(outside)
        with self.assertRaises(fm_audio.Problem) as raised:
            self.fx.assemble()
        self.assertIn("シンボリックリンク", str(raised.exception))

    def test_a_link_somewhere_else_in_the_output_is_refused_too(self):
        (self.fx.build / "unused-link").symlink_to(self.secret)
        with self.assertRaises(fm_audio.Problem):
            self.fx.assemble()

    def test_a_special_file_is_refused(self):
        os.mkfifo(self.fx.build / "fake-engine/pipe")
        with self.assertRaises(fm_audio.Problem) as raised:
            self.fx.assemble()
        self.assertIn("通常のファイル", str(raised.exception))

    def test_plain_outputs_are_taken(self):
        self.assertEqual(self.fx.problems(), [])


class FakeResponse:
    def __init__(self, chunks, url="https://codeload.github.com/example/x"):
        self.chunks, self.url = list(chunks), url

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def geturl(self):
        return self.url

    def read(self, _size=-1):
        return self.chunks.pop(0) if self.chunks else b""


class FakeOpener:
    def __init__(self, response):
        self.response = response

    def open(self, _request, timeout=None):
        return self.response


class Downloads(unittest.TestCase):
    def setUp(self):
        self.out = Path(tempfile.mkdtemp(prefix="fm-audio-dl.")) / "x"
        self.addCleanup(shutil.rmtree, self.out.parent, True)

    def test_a_download_over_the_size_limit_is_refused(self):
        with self.assertRaises(fm_audio.Problem) as raised:
            fm_audio.download("https://github.com/example/x/archive/y.tar.gz", self.out, opener=FakeOpener(FakeResponse([b"a" * 600, b"b" * 600])), max_bytes=1000)
        self.assertIn("を超えました", str(raised.exception))

    def test_a_download_over_the_time_limit_is_refused(self):
        clock = iter([0.0, 1.0, 400.0, 800.0])
        with mock.patch.object(fm_audio.time, "monotonic", lambda: next(clock)):
            with self.assertRaises(fm_audio.Problem) as raised:
                fm_audio.download("https://github.com/example/x/archive/y.tar.gz", self.out, opener=FakeOpener(FakeResponse([b"a", b"b", b"c"])), max_seconds=300)
        self.assertIn("秒を超えました", str(raised.exception))

    def test_a_download_within_the_limits_is_written(self):
        fm_audio.download("https://github.com/example/x/archive/y.tar.gz", self.out, opener=FakeOpener(FakeResponse([b"abc", b"def"])))
        self.assertEqual(self.out.read_bytes(), b"abcdef")

    def test_a_redirect_goes_on_only_to_https_and_the_allowed_hosts(self):
        handler = fm_audio.SafeRedirect()
        request = urllib.request.Request("https://github.com/example/x/archive/y.tar.gz")
        ok = handler.redirect_request(request, None, 302, "Found", {}, "https://codeload.github.com/example/x/tar.gz/y")
        self.assertEqual(ok.full_url, "https://codeload.github.com/example/x/tar.gz/y")
        for bad in ("https://evil.example/x", "http://codeload.github.com/x", "https://github.com.evil.example/x", "https://user@github.com/x", "https://github.com:8443/x", "file:///etc/passwd"):
            with self.assertRaises(fm_audio.Problem, msg=bad):
                handler.redirect_request(request, None, 302, "Found", {}, bad)

    def test_a_download_that_ends_on_another_host_is_refused(self):
        with self.assertRaises(fm_audio.Problem):
            fm_audio.download("https://github.com/example/x", self.out, opener=FakeOpener(FakeResponse([b"a"], url="https://evil.example/x")))

    def test_a_url_of_another_host_or_scheme_is_refused_before_any_request(self):
        for url in ("https://example.com/x.tar.gz", "http://github.com/x", "ftp://github.com/x"):
            with self.assertRaises(fm_audio.Problem, msg=url):
                fm_audio.download(url, self.out, opener=FakeOpener(None))

    def test_a_license_text_over_the_limit_is_not_read(self):
        big = fake_tarball(license_text="x" * 3000)
        path = self.out.parent / "big.tar.gz"
        path.write_bytes(big)
        with self.assertRaises(fm_audio.Problem):
            fm_audio.tarball_member(path, "LICENSE", limit=1000)
        self.assertEqual(len(fm_audio.tarball_member(path, "LICENSE", limit=5000)), 3000)

    def test_a_failed_download_leaves_no_partial_file(self):
        fx = Fixture(self)
        cache = fx.dir / "cache3"

        def failing(url, out, **_):
            Path(out).write_bytes(b"half")
            raise fm_audio.Problem("cut")

        with mock.patch.object(fm_audio, "download", failing):
            with self.assertRaises(fm_audio.Problem):
                fm_audio.fetch_upstream("fakeup", fx.data["upstreams"]["fakeup"], cache, fx.apps)
        self.assertEqual(list(cache.iterdir()), [])


class InputsDigest(unittest.TestCase):
    def test_the_script_that_runs_the_build_is_among_the_inputs(self):
        fx = Fixture(self)
        self.assertEqual(fx.problems(), [])
        (fx.tools / "build-in-container.sh").write_text((fx.tools / "build-in-container.sh").read_text() + "\n# changed\n")
        self.assertTrue(has(fx.problems(), "束を作った入力"))


if __name__ == "__main__":
    unittest.main()
