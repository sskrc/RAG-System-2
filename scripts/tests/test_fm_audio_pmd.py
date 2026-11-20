"""The PMD engine of fm-audio (apps/fm-audio/pmd, fm-music-viewer-f2a-2026-11-14.md, fm-music-viewer-f2e3-2026-11-15.md):
what engines.json says of its upstreams (98fmplayer, BSD-2-Clause, and ymfm, BSD-3-Clause) and its patch holds, the
wrapper checks every pointer it is given and the chip core is chosen only between songs, and the WASM that was built passes its
own tests (scripts/fm-audio/pmd-test) on each of the three chip cores.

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
# what the wrapper shares with the FMP engine: the buffers and the tone helpers (the guards are read from both files)
COMMON_C = APP / "common/fm98_common.c"
COMMON_H = APP / "common/fm98_common.h"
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
        # the engine holds ymfm as well since F2e-3 (its own test is in the class of ymfm below): the license of the WASM is both
        self.assertEqual(self.engine["license_expression"], "BSD-2-Clause AND BSD-3-Clause")
        self.assertEqual(self.engine["upstreams"], ["98fmplayer", "ymfm"])
        # the PMD engine's statement is about the PMD driver: the FMP engine (which holds the same upstream) does not show it
        self.assertEqual(self.up["provenance_engines"], ["pmd"])

    def test_what_is_built_is_listed_and_the_screen_and_the_platform_code_are_not(self):
        build = (APP / "pmd/build.sh").read_text(encoding="utf-8")
        built = re.findall(r'"\$up/([a-z0-9_/-]+\.c)"', build)
        # what the PMD engine and the FMP engine share is built from apps/fm-audio/common
        self.assertEqual(re.findall(r'"\$common/([a-z0-9_/-]+\.c)"', build), ["fm98_common.c"])
        self.assertEqual(sorted(built), sorted([
            "common/fmplayer_work_opna.c", "fmdriver/fmdriver_common.c", "fmdriver/fmdriver_pmd.c", "fmdriver/ppz8.c",
            "libopna/opna.c", "libopna/opnafm.c", "libopna/opnaadpcm.c", "libopna/opnadrum.c", "libopna/opnassg.c",
            "libopna/opnassg-sinc-c.c", "libopna/opnatimer.c", "tonedata/tonedata.c",
        ]))
        for left_out in ("fmdsp/", "gtk/", "win32/", "sdl/", "soundout/", "fmdriver_fmp", "fmplayer_drumrom_", "fmplayer_file", "fft/"):
            self.assertNotIn(left_out, build)
        # the C++ is ymfm's SSG and ADPCM, and the host of ours (which includes ymfm_opn.cpp itself: it is not built on its own)
        built_cxx = re.findall(r'"\$(?:common|ymfm)/([a-z0-9_/-]+\.cpp)"', build)
        self.assertEqual(sorted(built_cxx), sorted(["ymfm_host.cpp", "ymfm_ssg.cpp", "ymfm_adpcm.cpp"]))
        self.assertIn('#include "ymfm_opn.cpp"', (APP / "common/ymfm_host.cpp").read_text(encoding="utf-8"))
        # C is built as C and C++ as C++: one language option for each (one emcc line cannot give both), and the objects are linked
        self.assertRegex(build, r"emcc \$FM_AUDIO_COMMON_FLAGS [^\n]*-std=gnu11")
        self.assertRegex(build, r"em\+\+ \$FM_AUDIO_COMMON_FLAGS [^\n]*-std=c\+\+17 -DNDEBUG")  # on the command, not only in the comment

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
        # the engine holds ymfm too (F2e-3), as it is
        self.assertFalse(doc["upstreams"]["ymfm"]["modified"])
        self.assertIn("BSD 3-Clause License", text)


class YmfmUpstream(unittest.TestCase):
    """ymfm as engines.json pins it for the PMD engine (it was pinned for the probe in F0; the PMD engine holds it since F2e-3)."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.up = self.data["upstreams"]["ymfm"]

    def test_it_is_the_one_the_probe_uses_pinned_once_with_its_license(self):
        self.assertRegex(self.up["commit"], r"^[0-9a-f]{40}$")
        self.assertEqual(self.up["license"], "BSD-3-Clause")
        self.assertEqual(self.up["patches"], [], "ymfm is used as it is: the host derives from its classes and includes its file")
        probe = next(e for e in self.data["engines"] if e["id"] == "ymfm-probe")
        self.assertEqual(probe["upstreams"], ["ymfm"])
        text = (APP / self.up["license_path"]).read_text(encoding="utf-8")
        self.assertIn("BSD 3-Clause License", text)
        self.assertIn(self.up["copyright"], text)

    def test_the_notices_carry_it_for_the_engine_and_say_it_is_not_modified(self):
        notices = json.loads((APP / "notices.json").read_text(encoding="utf-8"))
        engine = next(e for e in notices["engines"] if e["id"] == "pmd")
        self.assertEqual(engine["upstreams"], ["98fmplayer", "ymfm"])
        self.assertEqual(engine["license_expression"], "BSD-2-Clause AND BSD-3-Clause")
        self.assertEqual(notices["upstreams"]["ymfm"]["license"], "BSD-3-Clause")
        self.assertFalse(notices["upstreams"]["ymfm"].get("patches"))
        text = (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("含む上流: 98fmplayer, ymfm", text)

    def test_the_notice_of_where_pmd_comes_from_is_the_one_f4_wrote(self):
        # the four sentences (ja, en) about KAJA's PMD: F2e-3 does not touch them
        row = self.data["upstreams"]["98fmplayer"]["provenance"]
        self.assertEqual(len(row["ja"]), 4)
        self.assertEqual(len(row["en"]), 4)
        self.assertIn("KAJA", row["ja"][0])
        self.assertIn("2019-12-25", row["ja"][1])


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
        self.data = fm_audio.load_engines()
        # every engine's directory (an engine added later is one more row of engines.json), and what they share
        for name in sorted({"licenses", "patches", "common", "rhythm"} | {e["id"] for e in self.data["engines"]}):
            shutil.copytree(APP / name, self.tmp / name)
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
        self.source = "\n".join(path.read_text(encoding="utf-8") for path in (WRAPPER, COMMON_C, COMMON_H))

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

    def test_a_p86_or_a_ppz_bank_named_in_the_adpcms_place_is_read_from_the_memo_and_never_loaded_as_a_ppc(self):
        # the driver cuts the name at its dot, so the kind is read from the memo string itself (fm-music-viewer-f2e2-2026-11-15.md)
        body = self.source[self.source.index("static void read_pcm0_ext(void)"):]
        body = body[:body.index("\n}\n")]
        self.assertIn("pmd_get_memo(&g.pmd, 0)", body)
        for ext in ('"P86"', '"PVI"', '"PZI"'):
            self.assertIn(ext, body)
        self.assertIn("i < 12", body)       # the bytes looked at are bounded
        self.assertIn("if (!c) return;", body)  # and nothing past the end of the string is read
        load = self.source[self.source.index("API int fm98_pmd_load_pcm("):]
        load = load[:load.index("\n}\n")]
        self.assertIn("slot == 0 && g.pcm0_ext[0]", load)
        self.assertLess(load.index("slot == 0 && g.pcm0_ext[0]"), load.index("pmd_ppc_load("), "a P86 never reaches the PPC loader")
        name = self.source[self.source.index("API int fm98_pmd_pcm_name("):]
        name = name[:name.index("\n}\n")]
        self.assertIn("n > cap - 1", name)  # a name that has grown an extension is cut to the room it is given

    def test_the_voice_file_slot_is_one_past_the_drivers_four_and_takes_nothing(self):
        self.assertIn("FM98_PCM_SLOT_TONE = 4", self.source)
        load = self.source[self.source.index("API int fm98_pmd_load_pcm("):]
        load = load[:load.index("\n}\n")]
        self.assertIn("slot > FM98_PCM_SLOT_TONE", load)
        self.assertIn("slot == FM98_PCM_SLOT_TONE", load)
        func = self.source[self.source.index("static bool song_wants_external_tone(void)"):]
        func = func[:func.index("\n}\n")]
        self.assertIn("g.pmd.tone_included", func)  # a song that carries its tones does not ask for a voice file
        self.assertIn("!= 0x80", func)               # and neither does one whose FM parts are only their ends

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

    def test_the_patch_touches_the_ppz8_loop_so_that_a_loop_of_no_length_ends_the_voice(self):
        # a remainder by the 32 bits of the loop's length, which a PZI voice that wraps its addresses makes 0, trapped the module
        patch = (APP / "patches/98fmplayer-safety.patch").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"^\+\+\+ (\S+)", patch, re.M), ["b/fmdriver/fmdriver_pmd.c", "b/fmdriver/ppz8.c"])
        self.assertIn("if (!looplen) return (uint64_t)-1;", patch)
        self.assertIn("offset %= looplen;", patch)

    def test_the_song_is_copied_into_a_buffer_every_16_bit_offset_falls_into(self):
        self.assertIn("FM98_SONG_BUF = 0x10000 + 0x200", self.source)
        self.assertRegex(self.source, r"uint8_t song\[FM98_SONG_BUF\]")
        self.assertRegex(self.source, r"uint8_t song_orig\[FM98_SONG_BUF\]")

    def test_the_chip_core_is_chosen_between_songs_and_only_among_the_cores_that_exist(self):
        start = self.source.index("API int fm98_pmd_set_core(")
        body = self.source[start:self.source.index("\n}\n", start)]
        order = [body.index(text) for text in ("if (g.loaded) return FM98_ERR_STATE;", "chip > CHIP_YMFM", "opt_chip = chip;", "opt_ssg = ssg;")]
        self.assertEqual(order, sorted(order), "the refusals come before the options are written: a refused call changes nothing")
        self.assertIn("(chip == CHIP_LIBOPNA && ssg != SSG_LIBOPNA)", body, "ymfm's SSG belongs to ymfm's chip")
        # the default is the hybrid: ymfm's FM, ADPCM and rhythm with libopna's SSG
        self.assertIn("static unsigned opt_chip = CHIP_YMFM;", self.source)
        self.assertIn("static unsigned opt_ssg = SSG_LIBOPNA;", self.source)
        # the song takes the cores at its load, and the state says which
        self.assertIn("g.chip = opt_chip;", self.source)
        self.assertIn("(g.chip == CHIP_YMFM ? 128u : 0) | (g.ssg == SSG_YMFM ? 256u : 0)", self.source)

    def test_the_setup_of_the_driver_and_the_ppc_are_written_in_no_time_and_nothing_else_is(self):
        # the driver's setup (some 600 writes) and a PPC (some 260,000) would each delay the song by their time on the ymfm chip
        self.assertEqual(self.source.count("ymfmh_set_untimed(g.chip == CHIP_YMFM);"), 2)
        self.assertEqual(self.source.count("ymfmh_set_untimed(0);"), 2)
        init = self.source.index("pmd_init(&g.work, &g.pmd);")
        self.assertLess(self.source.rindex("ymfmh_set_untimed(g.chip == CHIP_YMFM);", 0, init), init)
        self.assertLess(init, self.source.index("ymfmh_set_untimed(0);", init))
        ppc = self.source.index("pmd_ppc_load(&g.work")
        self.assertLess(self.source.rindex("ymfmh_set_untimed(g.chip == CHIP_YMFM);", 0, ppc), ppc)

    def test_the_ymfm_host_takes_no_memory_after_the_module_has_started(self):
        host = (APP / "common/ymfm_host.cpp").read_text(encoding="utf-8")
        code = "\n".join(line.split("//")[0] for line in host.splitlines())
        for text in ("malloc(", "calloc(", "realloc(", "make_unique", "make_shared", "push_back", ".resize(", ".reserve("):
            self.assertNotIn(text, code, text)
        self.assertIsNone(re.search(r"\bnew\s+[A-Za-z_]", code), "a `new` in the host")
        self.assertIn("Host g_host;", code)  # the chip is made when the module starts
        header = (APP / "common/ymfm_host.h").read_text(encoding="utf-8")
        self.assertIn("YMFMH_FIFO_FRAMES = 1 << 16", header)

    def test_the_build_keeps_the_memory_small_and_malloc_from_aborting(self):
        build = (APP / "pmd/build.sh").read_text(encoding="utf-8")
        self.assertIn("-sMAXIMUM_MEMORY=134217728", build)
        self.assertIn("-sABORTING_MALLOC=0", build)


@unittest.skipUnless(PMD_WASM.exists() and shutil.which("node"), "the PMD engine is not built (scripts/fm-audio/build.sh) or node is missing")
class Wasm(unittest.TestCase):
    CORES = ("libopna", "ymfm", "ymfm-ssg")

    def node_test(self, file, core=None):
        env = None
        if core:
            import os
            env = {**os.environ, "FM_AUDIO_PMD_CORE": core}
        # A test that hangs must not outlive this one: `node --test` runs the file in a child, and a timeout that kills only the parent
        # leaves the child spinning (a hung engine under a mutant did, for half an hour). The whole process group goes.
        import os, signal
        proc = subprocess.Popen(["node", "--test", str(ROOT / "scripts/fm-audio/pmd-test" / file)], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, env=env, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=300)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail(f"{file} {core}: no answer in 300 s (the process group was killed)")
        self.assertEqual(proc.returncode, 0, f"{file} {core}: " + out[-4000:] + err[-2000:])
        self.assertRegex(out, r"# fail 0")
        return out

    def test_the_tests_of_the_wasm_pass_on_each_core(self):
        for core in self.CORES:
            with self.subTest(core=core):
                self.node_test("pmd-engine.test.mjs", core)

    def test_the_tests_of_the_rhythm_sound_pass_on_each_core(self):
        # the image of the rhythm ROM we made, played by the engine (fm-music-viewer-f4-2026-11-14.md)
        for core in self.CORES:
            with self.subTest(core=core):
                self.node_test("rhythm-rom.test.mjs", core)

    def test_the_tests_of_the_files_a_song_names_and_the_ppz8_pass_on_each_core(self):
        # the PPZ8 played from a bank, the P86/PVI/PZI that #PCMFile names, the PPS, the voice file (fm-music-viewer-f2e2-2026-11-15.md)
        for core in self.CORES:
            with self.subTest(core=core):
                self.node_test("pmd-pcm-files.test.mjs", core)

    def test_the_tests_of_the_cores_pass(self):
        # choosing the core, what ymfm adds, what the page reads of it, time and the limits (fm-music-viewer-f2e3-2026-11-15.md)
        self.node_test("pmd-core.test.mjs")


if __name__ == "__main__":
    unittest.main()
