"""The PMD engine of fm-audio (apps/fm-audio/pmd, fm-music-viewer-f2a-2026-11-14.md): what engines.json says of
its upstream (98fmplayer, BSD-2-Clause) and its patch holds, the wrapper checks every pointer it is given, and
the WASM that was built passes its own tests (scripts/fm-audio/pmd-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
import json
import re
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("fm_audio", ROOT / "scripts/fm-audio/fm_audio.py")
fm_audio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fm_audio)

APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "pmd/wrapper.c"
PMD_WASM = fm_audio.BUNDLE / "engines/pmd/pmd.wasm"


def has(problems, text):
    return any(text in problem for problem in problems)


class Upstream(unittest.TestCase):
    """98fmplayer as engines.json pins it."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.up = self.data["upstreams"]["98fmplayer"]
        self.engine = next(e for e in self.data["engines"] if e["id"] == "pmd")

    def test_it_is_pinned_at_a_commit_with_the_sha256_of_its_tarball(self):
        self.assertRegex(self.up["commit"], r"^[0-9a-f]{40}$")
        self.assertEqual(self.up["tarball_url"], f"https://github.com/myon98/98fmplayer/archive/{self.up['commit']}.tar.gz")
        self.assertRegex(self.up["sha256"], r"^[0-9a-f]{64}$")

    def test_there_is_one_license_in_it_and_it_is_the_one_the_repository_carries(self):
        # 98fmplayer has one LICENSE (BSD-2-Clause, at the root); the directories we build from (fmdriver, libopna,
        # tonedata, common) carry none of their own, and no file of them names another license
        # (checked on the tarball at the pinned commit: fm-music-viewer-f2a-2026-11-14.md).
        self.assertEqual(self.up["license"], "BSD-2-Clause")
        self.assertEqual(self.up["license_file"], "LICENSE")
        text = (APP / self.up["license_path"]).read_text(encoding="utf-8")
        self.assertIn("BSD 2-Clause License", text)
        self.assertIn(self.up["copyright"], text)
        self.assertEqual(self.engine["license_expression"], "BSD-2-Clause")
        self.assertEqual(self.engine["upstreams"], ["98fmplayer"])

    def test_what_is_built_is_listed_and_the_screen_and_the_platform_code_are_not(self):
        build = (APP / "pmd/build.sh").read_text(encoding="utf-8")
        built = re.findall(r'"\$up/([a-z0-9_/-]+\.c)"', build)
        self.assertEqual(sorted(built), sorted([
            "common/fmplayer_work_opna.c", "fmdriver/fmdriver_common.c", "fmdriver/fmdriver_pmd.c", "fmdriver/ppz8.c",
            "libopna/opna.c", "libopna/opnafm.c", "libopna/opnaadpcm.c", "libopna/opnadrum.c", "libopna/opnassg.c",
            "libopna/opnassg-sinc-c.c", "libopna/opnatimer.c", "tonedata/tonedata.c",
        ]))
        for left_out in ("fmdsp/", "gtk/", "win32/", "sdl/", "soundout/", "fmdriver_fmp", "fmplayer_drumrom_", "fmplayer_file", "fft/"):
            self.assertNotIn(left_out, build)

    def test_the_patches_are_in_the_repository_and_their_sha256_is_pinned(self):
        self.assertTrue(self.up["patches"])
        for patch in self.up["patches"]:
            self.assertTrue(patch["path"].startswith("patches/"))
            self.assertEqual(fm_audio.sha256_of(APP / patch["path"]), patch["sha256"])

    def test_the_pinned_tarball_takes_the_patches_when_it_is_here(self):
        tarball = fm_audio.CACHE / fm_audio.tarball_name("98fmplayer", self.up)
        if not tarball.exists():
            self.skipTest("the tarball is not in the cache (scripts/fm-audio/fm_audio.py fetch)")
        with tempfile.TemporaryDirectory() as tmp:
            with tarfile.open(tarball) as tar:
                tar.extractall(tmp, filter="data")
            tree = next(Path(tmp).iterdir())
            for patch in self.up["patches"]:
                result = subprocess.run(["patch", "-p1", "--dry-run", "-d", str(tree), "-i", str(APP / patch["path"])], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_the_notice_says_whose_it_is_what_it_is_and_what_was_changed(self):
        text, doc = fm_audio.render_notices(self.data, ids={"pmd"})
        self.assertIn("Copyright (c) 2016, Takamichi Horikawa", text)
        self.assertIn("BSD 2-Clause License", text)
        self.assertIn("Redistributions in binary form must reproduce the above copyright notice", text)
        for patch in self.up["patches"]:
            self.assertIn(patch["path"], text)
        self.assertTrue(doc["upstreams"]["98fmplayer"]["modified"])
        self.assertNotIn("ymfm", doc["upstreams"])


class Provenance(unittest.TestCase):
    """Where PMD comes from, shown with the notice of 98fmplayer (a statement of facts: it claims no permission)."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.up = self.data["upstreams"]["98fmplayer"]

    def test_the_row_has_the_facts_in_japanese_and_english(self):
        row = self.up["provenance"]
        self.assertEqual(sorted(row), ["en", "ja"])
        self.assertEqual(len(row["ja"]), len(row["en"]))
        self.assertEqual(len(row["ja"]), 4)
        ja, en = "\n".join(row["ja"]), "\n".join(row["en"])
        for text in ("KAJA", "2019-12-25", "ご自由に使って頂いて構いません", "http://www5.airnet.ne.jp/kajapon/tool.html", "readme.txt",
                     "BSD-2-Clause", "Takamichi Horikawa", "pmd_ssgeff.h", "EFFECT.INC", "40 件"):
            self.assertIn(text, ja)
        for text in ("KAJA", "2019-12-25", "http://www5.airnet.ne.jp/kajapon/tool.html", "readme.txt", "BSD-2-Clause", "Takamichi Horikawa",
                     "pmd_ssgeff.h", "EFFECT.INC", "40 entries"):
            self.assertIn(text, en)

    def test_it_says_what_the_statement_is_not(self):
        ja, en = "\n".join(self.up["provenance"]["ja"]), "\n".join(self.up["provenance"]["en"])
        self.assertIn("正式なライセンス文ではなく", ja)
        self.assertIn("再配布・派生物・商用の条件は書かれていません", ja)
        self.assertIn("not a formal license", en)
        self.assertIn("redistribution, derivative works or commercial use", en)
        self.assertIn("does not change the rights of Mr. KAJA", en)
        # no claim of permission anywhere: the words of a grant are not in the statement
        for word in ("許諾します", "許可されています", "permission is granted", "is licensed", "may be used freely"):
            self.assertNotIn(word, ja + en)

    def test_the_notices_carry_it_under_98fmplayer_in_both_languages_and_in_the_json(self):
        text, doc = fm_audio.render_notices(self.data, ids={"pmd"})
        section = text[text.index("98fmplayer\n"):text.index("リズム音源の代替サンプル")]
        for line in self.up["provenance"]["ja"] + self.up["provenance"]["en"]:
            self.assertIn(line, section)
        self.assertLess(section.index(self.up["provenance"]["ja"][0]), section.index(self.up["provenance"]["en"][0]))
        self.assertIn("BSD 2-Clause License", text[text.index(self.up["provenance"]["en"][-1]):])  # the license text follows the facts
        self.assertEqual(doc["upstreams"]["98fmplayer"]["provenance"], self.up["provenance"])

    def test_an_engine_without_98fmplayer_does_not_carry_it(self):
        text, doc = fm_audio.render_notices(self.data, ids={"ymfm-probe"})
        self.assertNotIn("KAJA", text)
        self.assertNotIn("98fmplayer", doc["upstreams"])

    def test_the_notices_in_the_repository_hold_it(self):
        self.assertIn("KAJA", fm_audio.NOTICES_TXT.read_text(encoding="utf-8"))
        self.assertIn("provenance", fm_audio.NOTICES_JSON.read_text(encoding="utf-8"))

    def problems(self, change):
        data = copy.deepcopy(self.data)
        change(data["upstreams"]["98fmplayer"])
        return fm_audio.check_engines(data)

    def test_a_row_that_is_not_two_equal_lists_of_sentences_is_refused(self):
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": u["provenance"]["ja"]})), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": ["a"], "en": ["a", "b"]})), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": [""], "en": ["a"]})), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": [], "en": []})), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance="text")), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": ["a"], "en": [3]})), "provenance"))
        self.assertTrue(has(self.problems(lambda u: u.update(provenance={"ja": ["a"], "en": ["a"], "fr": ["a"]})), "provenance"))
        self.assertEqual(self.problems(lambda u: None), [])


class Mutations(unittest.TestCase):
    """The real engines.json and its files, one thing broken at a time."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="fm-audio-pmd-test."))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        for name in ("licenses", "patches", "pmd", "ymfm-probe", "rhythm"):
            shutil.copytree(APP / name, self.tmp / name)
        self.data = fm_audio.load_engines()
        self.assertEqual(fm_audio.check_engines(self.data, self.tmp), [])

    def problems(self, change=None):
        data = copy.deepcopy(self.data)
        if change:
            change(data)
        return fm_audio.check_engines(data, self.tmp)

    def test_a_patch_that_changed_by_one_byte_is_refused(self):
        patch = self.tmp / self.data["upstreams"]["98fmplayer"]["patches"][0]["path"]
        patch.write_bytes(patch.read_bytes() + b" ")
        self.assertTrue(has(self.problems(), "パッチの sha256"))

    def test_a_patch_that_is_gone_or_outside_patches_is_refused(self):
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"]["patches"][0].update(path="patches/none.patch")), "パッチがありません"))
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"]["patches"][0].update(path="../engines.json")), "パッチがありません"))

    def test_a_patch_with_the_sha256_taken_out_is_refused(self):
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"]["patches"][0].pop("sha256")), "パッチの sha256"))

    def test_a_license_text_that_changed_or_lost_the_copyright_line_is_refused(self):
        text = self.tmp / "licenses/BSD-2-Clause-98fmplayer.txt"
        text.write_text(text.read_text(encoding="utf-8").replace("Takamichi Horikawa", "Someone Else"), encoding="utf-8")
        problems = self.problems()
        self.assertTrue(has(problems, "ライセンス文の sha256"))
        self.assertTrue(has(problems, "著作権表示の行がありません"))

    def test_the_license_text_taken_away_is_refused(self):
        (self.tmp / "licenses/BSD-2-Clause-98fmplayer.txt").unlink()
        self.assertTrue(has(self.problems(), "license_path のライセンス文がありません"))

    def test_a_copyright_line_that_is_not_in_the_text_is_refused(self):
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"].update(copyright="Copyright (c) 2016, Nobody")), "著作権表示の行がありません"))

    def test_a_commit_or_a_sha256_that_is_not_one_is_refused(self):
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"].update(commit=d["upstreams"]["98fmplayer"]["commit"][:39])), "40 桁"))
        self.assertTrue(has(self.problems(lambda d: d["upstreams"]["98fmplayer"].update(sha256="")), "sha256 は 64 桁"))

    def test_an_engine_whose_expression_leaves_out_the_upstreams_license_is_refused(self):
        def change(d):
            next(e for e in d["engines"] if e["id"] == "pmd")["license_expression"] = "MIT"
        self.assertTrue(has(self.problems(change), "BSD-2-Clause"))

    def test_a_license_the_viewer_does_not_take_in_is_refused_for_the_upstream_and_the_engine(self):
        def agpl(d):
            d["upstreams"]["98fmplayer"]["license"] = "AGPL-3.0-only"
            next(e for e in d["engines"] if e["id"] == "pmd")["license_expression"] = "AGPL-3.0-only"
        self.assertTrue(has(self.problems(agpl), "取り込まない決め"))

    def test_the_engine_without_its_directory_or_build_script_is_refused(self):
        (self.tmp / "pmd/build.sh").unlink()
        self.assertTrue(has(self.problems(), "pmd/build.sh がありません"))
        shutil.rmtree(self.tmp / "pmd")
        self.assertTrue(has(self.problems(), "apps/fm-audio/pmd/ がありません"))

    @unittest.skipUnless((fm_audio.BUNDLE / fm_audio.BUNDLE_INDEX).exists(), "束が作られていません (scripts/fm-audio/build.sh)")
    def test_a_bundle_that_lost_the_license_text_of_98fmplayer_fails(self):
        bundle = self.tmp / "bundle"
        shutil.copytree(fm_audio.BUNDLE, bundle)
        index = json.loads((bundle / fm_audio.BUNDLE_INDEX).read_text())
        if "engines/pmd/pmd.wasm" not in index["files"]:
            self.skipTest("the bundle is a partial build without pmd")
        self.assertEqual(fm_audio.check_bundle(self.data, bundle), [])
        (bundle / "licenses/BSD-2-Clause-98fmplayer.txt").unlink()
        self.assertTrue(has(fm_audio.check_bundle(self.data, bundle), "束のライセンス文が違うかありません"))


def api_functions(source):
    """{name: (params, body)} of the `API` functions of wrapper.c (the comments do not count)."""
    code = re.sub(r"//[^\n]*|/\*.*?\*/", "", source, flags=re.S)
    found = {}
    for match in re.finditer(r"^API [^\n(]*?\b(fm98_\w+)\(([^)]*)\) \{", code, re.M):
        depth, at = 1, match.end()
        while depth:
            depth += {"{": 1, "}": -1}.get(code[at], 0)
            at += 1
        found[match.group(1)] = (match.group(2), code[match.end():at - 1])
    return found


def pointer_problems(source):
    """The API functions that take a pointer and do not check it against the buffers the module gave out."""
    problems = []
    for name, (params, body) in api_functions(source).items():
        if name in ("fm98_free",):  # takes back only what it finds in its own list
            continue
        if "*" in params and "in_pool(" not in body:
            problems.append(f"{name} takes a pointer and does not check it")
    return problems


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_the_api_is_what_the_tests_of_the_wasm_expect(self):
        names = set(api_functions(self.source))
        expected = set(re.findall(r"'(fm98_\w+)'", (ROOT / "scripts/fm-audio/pmd-test/pmd-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, expected)

    def test_every_call_that_takes_a_pointer_checks_it(self):
        self.assertEqual(pointer_problems(self.source), [])

    def test_a_check_taken_out_of_a_call_is_found(self):
        for name in ("fm98_pmd_render", "fm98_pmd_state", "fm98_pmd_load", "fm98_pmd_measure", "fm98_pmd_text", "fm98_set_rhythm_rom",
                     "fm98_pmd_load_pcm", "fm98_pmd_tone", "fm98_tone_string", "fm98_pmd_pcm_name"):
            start = self.source.index(f" {name}(")
            end = self.source.index("\n}\n", start)
            body = self.source[start:end]
            self.assertIn("in_pool(", body, name)
            broken = self.source[:start] + body.replace("in_pool(", "(void)(") + self.source[end:]
            self.assertTrue(any(name in problem for problem in pointer_problems(broken)), name)

    def test_the_sizes_the_format_and_the_limits_allow_are_in_the_source(self):
        # the numbers the tests of the WASM keep (fm98_layout): a change of one is a change of the contract
        for text in ("FM98_SONG_MAX = 0xffff", "FM98_POOL_SLOTS = 8", "FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024", "FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024",
                     "FM98_RENDER_MAX_FRAMES = 16384", "FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5", "FM98_MEASURE_MAX_TICKS = 0xfffff",
                     "FM98_BANK_MAX = 4 * 1024 * 1024", "FM98_WORK_BASE = 32768", "FM98_WORK_PER_FRAME = 4", "FM98_WORK_CHUNK = 1024",
                     "FM98_MEASURE_WORK_MAX = 256 * 1024"):
            self.assertIn(text, self.source)

    def test_the_rhythm_rom_is_taken_by_size_by_pointer_and_not_blank_in_that_order(self):
        start = self.source.index("API int fm98_set_rhythm_rom(")
        body = self.source[start:self.source.index("\n}\n", start)]
        order = [body.index(text) for text in ("len != FM98_RHYTHM_ROM_SIZE", "in_pool(rom, len)", "rom_is_blank(rom, len)", "memcpy(rhythm_rom, rom, len)")]
        self.assertEqual(order, sorted(order), "a refusal comes before the copy: a refused file leaves the ROM that was there")
        # past the take-away branch (the one that answers len 0), the flag is set after the last refusal and not before
        rest = body[body.index("len != FM98_RHYTHM_ROM_SIZE"):]
        self.assertEqual(rest.count("rhythm_rom_set = true"), 1)
        self.assertGreater(rest.index("rhythm_rom_set = true"), rest.index("rom_is_blank(rom, len)"))
        self.assertNotIn("rhythm_rom_set = false", rest, "a refusal does not clear the ROM that was there")

    def test_taking_the_rhythm_rom_away_empties_what_was_decoded(self):
        start = self.source.index("API int fm98_set_rhythm_rom(")
        body = self.source[start:self.source.index("len != FM98_RHYTHM_ROM_SIZE", start)]
        for text in ("rhythm_rom_set = false", "memset(rhythm_rom, 0, sizeof(rhythm_rom))", "if (g.loaded)", ".data = 0", ".playing = false", ".len = 0"):
            self.assertIn(text, body)

    def test_the_patch_counts_the_asks_and_the_wrapper_reads_the_count(self):
        patch = (APP / "patches/98fmplayer-safety.patch").read_text(encoding="utf-8")
        self.assertIn("PMD_CMDLOAD_BUDGET = 1024", patch)
        self.assertIn("pmd_cmdload_total++;", patch)
        self.assertIn("extern uint32_t pmd_cmdload_total;", self.source)
        self.assertGreaterEqual(self.source.count("pmd_cmdload_total"), 5)

    def test_the_song_is_copied_into_a_buffer_every_16_bit_offset_falls_into(self):
        self.assertIn("FM98_SONG_BUF = 0x10000 + 0x200", self.source)
        self.assertRegex(self.source, r"uint8_t song\[FM98_SONG_BUF\]")
        self.assertRegex(self.source, r"uint8_t song_orig\[FM98_SONG_BUF\]")

    def test_the_build_keeps_the_memory_small_and_malloc_from_aborting(self):
        build = (APP / "pmd/build.sh").read_text(encoding="utf-8")
        self.assertIn("-sMAXIMUM_MEMORY=134217728", build)
        self.assertIn("-sABORTING_MALLOC=0", build)


@unittest.skipUnless(PMD_WASM.exists() and shutil.which("node"), "the PMD engine is not built (scripts/fm-audio/build.sh) or node is missing")
class Wasm(unittest.TestCase):
    def test_the_tests_of_the_wasm_pass(self):
        result = subprocess.run(["node", "--test", str(ROOT / "scripts/fm-audio/pmd-test/pmd-engine.test.mjs")], capture_output=True, text=True, timeout=600)
        self.assertEqual(result.returncode, 0, result.stdout[-4000:] + result.stderr[-2000:])
        self.assertRegex(result.stdout, r"# fail 0")

    def test_the_tests_of_the_rhythm_sound_pass(self):
        # the image of the rhythm ROM we made, played by the engine (fm-music-viewer-f4-2026-11-14.md)
        result = subprocess.run(["node", "--test", str(ROOT / "scripts/fm-audio/pmd-test/rhythm-rom.test.mjs")], capture_output=True, text=True, timeout=600)
        self.assertEqual(result.returncode, 0, result.stdout[-4000:] + result.stderr[-2000:])
        self.assertRegex(result.stdout, r"# fail 0")


if __name__ == "__main__":
    unittest.main()
