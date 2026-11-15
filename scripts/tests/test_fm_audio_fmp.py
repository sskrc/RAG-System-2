"""The FMP engine of fm-audio (apps/fm-audio/fmp, fm-music-viewer-f3-2026-11-15.md): what engines.json says of it (the same 98fmplayer and
ymfm as the PMD engine's, a patch of its own, the directory it shares with the PMD engine), the statement of where FMP comes from (facts, and
what could not be confirmed, with no permission claimed), the wrapper checks every pointer it is given as the PMD engine's does, and the WASM that
was built passes its own tests (scripts/fm-audio/fmp-test) on each of the three chip cores.

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fm_audio = load("fm_audio_for_fmp", ROOT / "scripts/fm-audio/fm_audio.py")
pmd_tests = load("test_fm_audio_pmd_for_fmp", ROOT / "scripts/tests/test_fm_audio_pmd.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "fmp/wrapper.c"
FMP_WASM = fm_audio.BUNDLE / "engines/fmp/fmp.wasm"


def has(problems, text):
    return any(text in problem for problem in problems)


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "fmp")
        self.pmd = next(e for e in self.data["engines"] if e["id"] == "pmd")
        self.up = self.data["upstreams"]["98fmplayer"]

    def test_it_holds_the_same_upstreams_and_licenses_as_the_pmd_engine_and_has_its_own_wasm(self):
        self.assertEqual(self.engine["upstreams"], self.pmd["upstreams"])
        self.assertEqual(self.engine["license_expression"], "BSD-2-Clause AND BSD-3-Clause")
        self.assertEqual(self.engine["wasm"], "fmp.wasm")
        self.assertEqual(self.engine["outputs"], ["fmp.mjs", "fmp.wasm"])
        self.assertEqual(self.engine["assets"], [])

    def test_what_it_shares_with_the_pmd_engine_is_one_directory_and_is_an_input_of_both(self):
        self.assertEqual(self.engine["shared_dirs"], ["common"])
        self.assertEqual(self.pmd["shared_dirs"], ["common"])
        for engine in (self.pmd, self.engine):
            inputs = "\n".join(fm_audio.engine_inputs(self.data, engine))
            for name in ("common/fm98_common.c", "common/fm98_common.h", "common/ymfm_host.cpp", "common/ymfm_host.h"):
                self.assertIn(f"file\t{name}\t", inputs, f"{engine['id']}: {name}")
        self.assertNotIn("\tfmp/", "\n".join(fm_audio.engine_inputs(self.data, self.pmd)), "the PMD engine's inputs do not hold the FMP engine's files")
        self.assertNotIn("\tpmd/", "\n".join(fm_audio.engine_inputs(self.data, self.engine)))

    def test_a_change_in_the_shared_directory_changes_both_engines_digests_and_a_missing_one_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            # every engine's directory (an engine added later is one more row of engines.json), and what they share
            for name in sorted({"licenses", "patches", "common", "rhythm"} | {e["id"] for e in self.data["engines"]}):
                shutil.copytree(APP / name, Path(tmp) / name)
            shutil.copy(APP / "engines.json", Path(tmp) / "engines.json")
            before = {e["id"]: fm_audio.inputs_digest(self.data, e, Path(tmp)) for e in (self.pmd, self.engine)}
            with open(Path(tmp) / "common/fm98_common.c", "a", encoding="utf-8") as handle:
                handle.write("\n// changed\n")
            after = {e["id"]: fm_audio.inputs_digest(self.data, e, Path(tmp)) for e in (self.pmd, self.engine)}
            for eid in before:
                self.assertNotEqual(before[eid], after[eid], eid)
            data = copy.deepcopy(self.data)
            next(e for e in data["engines"] if e["id"] == "fmp")["shared_dirs"] = ["nowhere"]
            self.assertTrue(has(fm_audio.check_engines(data, Path(tmp)), "shared_dirs"))
            data = copy.deepcopy(self.data)
            next(e for e in data["engines"] if e["id"] == "fmp")["shared_dirs"] = ["fmp"]
            self.assertTrue(has(fm_audio.check_engines(data, Path(tmp)), "shared_dirs"), "an engine does not list its own directory")

    def test_what_is_built_is_listed_the_fmp_driver_and_not_the_pmd_one_nor_the_screen(self):
        build = (APP / "fmp/build.sh").read_text(encoding="utf-8")
        built = re.findall(r'"\$up/([a-z0-9_/-]+\.c)"', build)
        self.assertEqual(sorted(built), sorted([
            "common/fmplayer_work_opna.c", "fmdriver/fmdriver_common.c", "fmdriver/fmdriver_fmp.c", "fmdriver/ppz8.c",
            "libopna/opna.c", "libopna/opnafm.c", "libopna/opnaadpcm.c", "libopna/opnadrum.c", "libopna/opnassg.c",
            "libopna/opnassg-sinc-c.c", "libopna/opnatimer.c", "tonedata/tonedata.c",
        ]))
        self.assertEqual(re.findall(r'"\$common/([a-z0-9_/-]+\.c)"', build), ["fm98_common.c"])
        self.assertEqual(sorted(re.findall(r'"\$(?:common|ymfm)/([a-z0-9_/-]+\.cpp)"', build)), sorted(["ymfm_host.cpp", "ymfm_ssg.cpp", "ymfm_adpcm.cpp"]))
        for left_out in ("fmdsp/", "gtk/", "win32/", "sdl/", "soundout/", "fmdriver_pmd", "fmplayer_drumrom_", "fmplayer_file", "fft/"):
            self.assertNotIn(left_out, build)
        self.assertIn("-sMAXIMUM_MEMORY=134217728", build)
        self.assertIn("-sABORTING_MALLOC=0", build)
        self.assertRegex(build, r"emcc \$FM_AUDIO_COMMON_FLAGS [^\n]*-std=gnu11")
        self.assertRegex(build, r"em\+\+ \$FM_AUDIO_COMMON_FLAGS [^\n]*-std=c\+\+17 -DNDEBUG")
        self.assertIn("fmp.mjs", build)
        # the PMD engine builds the same shared sources and not the FMP driver
        pmd_build = (APP / "pmd/build.sh").read_text(encoding="utf-8")
        self.assertNotIn("fmdriver_fmp", pmd_build)

    def test_the_two_patches_are_pinned_in_the_order_they_apply_and_the_fmp_one_touches_only_the_fmp_driver(self):
        paths = [patch["path"] for patch in self.up["patches"]]
        self.assertEqual(paths, ["patches/98fmplayer-safety.patch", "patches/98fmplayer-fmp-safety.patch"])
        for patch in self.up["patches"]:
            self.assertEqual(fm_audio.sha256_of(APP / patch["path"]), patch["sha256"])
        text = (APP / "patches/98fmplayer-fmp-safety.patch").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"^\+\+\+ (\S+)", text, re.M), ["b/fmdriver/fmdriver_fmp.c"])
        for needed in ("FMP_CMDLOAD_BUDGET = 2048", "fmp_cmdload_total++;", "fmp_cmdload_budget = FMP_CMDLOAD_BUDGET;", "(uint16_t)(part->current_ptr-4)", "target < 0 || target >= fmp->datalen", "part->pdzf.mode && track->ppz8_ch", "lfo->rate ? (rand*lfo->depth_cnt)%lfo->rate : 0", "FMP_RHYTHM_NUM"):
            self.assertIn(needed, text)

    def test_the_pinned_tarball_takes_both_patches_in_order_when_it_is_here(self):
        tarball = fm_audio.CACHE / fm_audio.tarball_name("98fmplayer", self.up)
        if not tarball.exists():
            self.skipTest("the tarball is not in the cache (scripts/fm-audio/fm_audio.py fetch)")
        with tempfile.TemporaryDirectory() as tmp:
            with tarfile.open(tarball) as tar:
                tar.extractall(tmp, filter="data")
            tree = next(Path(tmp).iterdir())
            for patch in self.up["patches"]:
                result = subprocess.run(["patch", "-p1", "-d", str(tree), "-i", str(APP / patch["path"])], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            # CRLF: the driver's file has Windows line ends; the patch keeps them
            self.assertTrue((tree / "fmdriver/fmdriver_fmp.c").read_bytes().count(b"\r\n") > 3000)


class Provenance(unittest.TestCase):
    """Where FMP comes from: what is known, what could not be confirmed, and no permission claimed."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "fmp")
        self.row = self.engine["provenance"]
        self.up = self.data["upstreams"]["98fmplayer"]

    def test_the_facts_are_in_japanese_and_english(self):
        self.assertEqual(sorted(self.row), ["en", "ja"])
        self.assertEqual(len(self.row["ja"]), 4)
        self.assertEqual(len(self.row["en"]), 4)
        ja, en = "\n".join(self.row["ja"]), "\n".join(self.row["en"])
        for text in ("fmdriver/fmdriver_fmp.c", "reverse-engineering", "仕様書は見つかっていません", "Guu", "modland", "確認できませんでした", "BSD-2-Clause", "Takamichi Horikawa"):
            self.assertIn(text, ja)
        for text in ("fmdriver/fmdriver_fmp.c", "reverse-engineering", "No specification of FMP has been found", "Guu", "modland", "could not be confirmed", "BSD-2-Clause", "Takamichi Horikawa"):
            self.assertIn(text, en)

    def test_it_claims_no_permission_and_says_the_upstream_licence_does_not_change_the_rights_of_fmps_author(self):
        ja, en = "\n".join(self.row["ja"]), "\n".join(self.row["en"])
        self.assertIn("許諾を主張するものではありません", ja)
        self.assertIn("claims no permission", en)
        self.assertIn("FMP の作者の権利を変えません", ja)
        self.assertIn("does not change the rights of the author of FMP", en)
        for word in ("許諾します", "許可されています", "permission is granted", "is licensed", "may be used freely", "with the permission of"):
            self.assertNotIn(word, ja + en)

    def test_the_notices_carry_it_for_the_fmp_engine_and_the_pmd_statement_only_for_the_pmd_engine(self):
        text, doc = fm_audio.render_notices(self.data, ids={"fmp"})
        for line in self.row["ja"] + self.row["en"]:
            self.assertIn(line, text)
        self.assertNotIn("KAJA", text, "the statement about the PMD driver is not shown with an engine that does not hold it")
        self.assertNotIn("provenance", doc["upstreams"]["98fmplayer"])
        self.assertEqual(doc["engines"][0]["provenance"], self.row)
        text_pmd, doc_pmd = fm_audio.render_notices(self.data, ids={"pmd"})
        self.assertIn("KAJA", text_pmd)
        self.assertNotIn("Guu", text_pmd)
        self.assertEqual(doc_pmd["upstreams"]["98fmplayer"]["provenance"], self.up["provenance"])
        self.assertEqual(doc_pmd["upstreams"]["98fmplayer"]["provenance_engines"], ["pmd"])
        self.assertNotIn("provenance", doc_pmd["engines"][0])
        # both together (the bundle): both statements, each marked with the engine it is about
        text_all, doc_all = fm_audio.render_notices(self.data)
        self.assertIn("KAJA", text_all)
        self.assertIn("Guu", text_all)
        by_id = {e["id"]: e for e in doc_all["engines"]}
        self.assertIn("provenance", by_id["fmp"])
        self.assertNotIn("provenance", by_id["pmd"])

    def test_the_notices_in_the_repository_hold_it(self):
        notices = json.loads((APP / "notices.json").read_text(encoding="utf-8"))
        fmp = next(e for e in notices["engines"] if e["id"] == "fmp")
        self.assertEqual(fmp["provenance"], self.row)
        self.assertEqual(notices["upstreams"]["98fmplayer"]["provenance_engines"], ["pmd"])
        self.assertIn("Guu", (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"))

    def test_a_row_that_is_not_two_equal_lists_of_sentences_is_refused(self):
        def problems(change):
            data = copy.deepcopy(self.data)
            change(next(e for e in data["engines"] if e["id"] == "fmp"))
            return fm_audio.check_engines(data)
        self.assertEqual(problems(lambda e: None), [])
        self.assertTrue(has(problems(lambda e: e.update(provenance={"ja": ["a"]})), "provenance"))
        self.assertTrue(has(problems(lambda e: e.update(provenance={"ja": ["a"], "en": ["a", "b"]})), "provenance"))
        self.assertTrue(has(problems(lambda e: e.update(provenance={"ja": [""], "en": ["a"]})), "provenance"))
        self.assertTrue(has(problems(lambda e: e.update(provenance="text")), "provenance"))

    def test_provenance_engines_names_engines_that_hold_the_upstream(self):
        def problems(names):
            data = copy.deepcopy(self.data)
            data["upstreams"]["98fmplayer"]["provenance_engines"] = names
            return fm_audio.check_engines(data)
        self.assertEqual(problems(["pmd"]), [])
        self.assertEqual(problems(["pmd", "fmp"]), [])
        for bad in ([], ["ymfm-probe"], ["nobody"], "pmd", [3]):
            self.assertTrue(has(problems(bad), "provenance_engines"), bad)


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check (the PMD engine's guards, on FMP's file)."""

    def setUp(self):
        self.source = "\n".join(path.read_text(encoding="utf-8") for path in (WRAPPER, pmd_tests.COMMON_C, pmd_tests.COMMON_H))

    def test_the_api_is_what_the_tests_of_the_wasm_expect(self):
        names = set(pmd_tests.api_functions(self.source))
        expected = set(re.findall(r"'(fm98_\w+)'", (ROOT / "scripts/fm-audio/fmp-test/fmp-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, expected)

    def test_every_call_that_takes_a_pointer_checks_it(self):
        self.assertEqual(pmd_tests.pointer_problems(self.source), [])

    def test_a_check_taken_out_of_a_call_is_found(self):
        for name in ("fm98_fmp_render", "fm98_fmp_state", "fm98_fmp_load", "fm98_fmp_measure", "fm98_fmp_text", "fm98_set_rhythm_rom", "fm98_fmp_load_pcm",
                     "fm98_fmp_tone", "fm98_fmp_ssg_tone", "fm98_tone_string", "fm98_fmp_pcm_name"):
            start = self.source.index(f" {name}(")
            end = self.source.index("\n}\n", start)
            body = self.source[start:end]
            self.assertIn("in_pool(", body, name)
            broken = self.source[:start] + body.replace("in_pool(", "(void)(") + self.source[end:]
            self.assertTrue(any(name in problem for problem in pmd_tests.pointer_problems(broken)), name)

    def test_the_sizes_the_format_and_the_limits_allow_are_in_the_source(self):
        for text in ("FM98_SONG_MAX = 0xffff", "FM98_POOL_SLOTS = 8", "FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024", "FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024",
                     "FM98_RENDER_MAX_FRAMES = 16384", "FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5", "FM98_MEASURE_MAX_TICKS = 0xfffff",
                     "FM98_BANK_MAX = 4 * 1024 * 1024", "FM98_PVI_MAX = 0x210 + (1 << 18)", "FM98_WORK_BASE = 32768", "FM98_WORK_PER_FRAME = 8",
                     "FM98_WORK_CHUNK = 1024", "FM98_MEASURE_WORK_MAX = 256 * 1024", "FM98_SONG_BUF = 0x10000 + 0x200"):
            self.assertIn(text, self.source)
        self.assertRegex(self.source, r"uint8_t song\[FM98_SONG_BUF\]")
        self.assertRegex(self.source, r"uint8_t song_orig\[FM98_SONG_BUF\]")

    def test_the_header_is_checked_by_the_driver_before_the_chip_is_touched_and_a_refusal_leaves_no_song(self):
        start = self.source.index("API int fm98_fmp_load(")
        body = self.source[start:self.source.index("\n}\n", start)]
        order = [body.index(text) for text in ("fm98_in_pool(data, len)", "len > FM98_SONG_MAX", "fmp_load(&g.fmp, g.song", "memset(&g.opna", "fmp_init(&g.work")]
        self.assertEqual(order, sorted(order))
        self.assertIn("fm98_fmp_unload();\n    return FM98_ERR_FORMAT;", body)

    def test_the_patch_counts_the_asks_and_the_wrapper_reads_the_count(self):
        self.assertIn("extern uint32_t fmp_cmdload_total;", self.source)
        self.assertGreaterEqual(self.source.count("fmp_cmdload_total"), 5)

    def test_the_chip_core_is_chosen_between_songs_and_only_among_the_cores_that_exist(self):
        start = self.source.index("API int fm98_fmp_set_core(")
        body = self.source[start:self.source.index("\n}\n", start)]
        self.assertIn("if (g.loaded) return FM98_ERR_STATE;", body)
        self.assertIn("(chip == CHIP_LIBOPNA && ssg != SSG_LIBOPNA)", body)

    def test_the_setup_of_the_driver_and_the_pvi_are_written_in_no_time_and_nothing_else_is(self):
        self.assertEqual(self.source.count("ymfmh_set_untimed(g.chip == CHIP_YMFM);"), 2)
        self.assertEqual(self.source.count("ymfmh_set_untimed(0);"), 2)
        init = self.source.index("fmp_init(&g.work, &g.fmp);")
        self.assertLess(self.source.rindex("ymfmh_set_untimed(g.chip == CHIP_YMFM);", 0, init), init)
        self.assertLess(init, self.source.index("ymfmh_set_untimed(0);", init))
        pvi = self.source.index("fmp_adpcm_load(&g.work")
        self.assertLess(self.source.rindex("ymfmh_set_untimed(g.chip == CHIP_YMFM);", 0, pvi), pvi)

    def test_the_state_has_the_pmd_engines_layout_because_the_page_reads_one(self):
        header = pmd_tests.COMMON_H.read_text(encoding="utf-8")
        self.assertIn("_Static_assert(STATE_WORDS == 704", header)
        self.assertNotIn("STATE_WORDS", WRAPPER.read_text(encoding="utf-8").split("API int fm98_fmp_state")[0].split("fm98_layout")[0].replace("case 0: return STATE_WORDS;", ""))


@unittest.skipUnless(FMP_WASM.exists() and shutil.which("node"), "the FMP engine is not built (scripts/fm-audio/build.sh) or node is missing")
class Wasm(unittest.TestCase):
    CORES = ("libopna", "ymfm", "ymfm-ssg")

    def node_test(self, core):
        env = {**os.environ, "FM_AUDIO_PMD_CORE": core}
        # A test that hangs must not outlive this one (see test_fm_audio_pmd.py): the whole process group goes.
        proc = subprocess.Popen(["node", "--test", str(ROOT / "scripts/fm-audio/fmp-test/fmp-engine.test.mjs")], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, env=env, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=300)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail(f"fmp-engine.test.mjs {core}: no answer in 300 s (the process group was killed)")
        self.assertEqual(proc.returncode, 0, f"{core}: " + out[-4000:] + err[-2000:])
        self.assertRegex(out, r"# fail 0")

    def test_the_tests_of_the_wasm_pass_on_each_core(self):
        for core in self.CORES:
            with self.subTest(core=core):
                self.node_test(core)


if __name__ == "__main__":
    unittest.main()
