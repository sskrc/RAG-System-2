"""The MUCOM88 MML engine of fm-audio (apps/fm-audio/muc, fm-music-viewer-f14c-2026-11-15.md): what engines.json says of it (ymfm's YM2608 behind
the shared host, and nothing else: the MML is compiled in the page's TypeScript), the statement of where the grammar comes from (facts, no permission
claimed, the code of the original not looked at), a wrapper that allocates nothing and checks its numbers, and the WASM that was built.

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fm_audio = load("fm_audio_for_muc", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "muc/wrapper.cpp"
BUILD = APP / "muc/build.sh"
MUC_WASM = fm_audio.BUNDLE / "engines/muc/muc.wasm"


def has(problems, text):
    return any(text in problem for problem in problems)


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "muc")

    def test_it_is_the_chip_and_nothing_else_so_ymfm_is_all_it_holds(self):
        self.assertEqual(self.engine["upstreams"], ["ymfm"])
        self.assertEqual(self.engine["license_expression"], "BSD-3-Clause")
        self.assertEqual(self.engine["wasm"], "muc.wasm")
        self.assertEqual(self.engine["outputs"], ["muc.mjs", "muc.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertEqual(self.engine["shared_dirs"], ["common"])
        # no licence the viewer does not take (the non-commercial ones the original is under are not here as code)
        for spdx in fm_audio.DENIED_LICENSES:
            self.assertNotIn(spdx, self.engine["license_expression"])

    def test_its_inputs_are_its_own_directory_and_the_shared_host_and_not_another_engines(self):
        inputs = "\n".join(fm_audio.engine_inputs(self.data, self.engine))
        for name in ("muc/wrapper.cpp", "muc/build.sh", "common/ymfm_host.cpp", "common/ymfm_host.h"):
            self.assertIn(f"file\t{name}\t", inputs, name)
        for other in ("pmd/", "fmp/", "kss/", "mdx/"):
            self.assertNotIn(f"\t{other}", inputs)

    def test_a_change_in_the_shared_host_changes_its_digest(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in sorted({"licenses", "patches", "common", "rhythm"} | {e["id"] for e in self.data["engines"]}):
                shutil.copytree(APP / name, Path(tmp) / name)
            shutil.copy(APP / "engines.json", Path(tmp) / "engines.json")
            before = fm_audio.inputs_digest(self.data, self.engine, Path(tmp))
            with open(Path(tmp) / "common/ymfm_host.cpp", "a", encoding="utf-8") as handle:
                handle.write("\n// changed\n")
            self.assertNotEqual(before, fm_audio.inputs_digest(self.data, self.engine, Path(tmp)))
            data = copy.deepcopy(self.data)
            next(e for e in data["engines"] if e["id"] == "muc")["shared_dirs"] = ["nowhere"]
            self.assertTrue(has(fm_audio.check_engines(data, Path(tmp)), "shared_dirs"))

    def test_the_rhythm_image_of_the_samples_is_used_by_it(self):
        row = next(r for r in self.data["samples"] if r["id"] == "rhythm-rom")
        self.assertIn("muc", row["used_by"])


class Provenance(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "muc")
        self.ja = "\n".join(self.engine["provenance"]["ja"])
        self.en = "\n".join(self.engine["provenance"]["en"])

    def test_it_says_where_the_grammar_was_read_in_both_languages_and_the_same_number_of_sentences(self):
        self.assertEqual(len(self.engine["provenance"]["ja"]), len(self.engine["provenance"]["en"]))
        for text in (self.ja, self.en):
            self.assertIn("https://github.com/onitama/mucom88/wiki/MMLReference", text)

    def test_it_says_which_numbers_are_the_references_and_which_were_chosen_by_us(self):
        # the presets and the reverb's formulas are the reference's numbers, used as facts; what we chose is named
        self.assertIn("SSG のプリセット 16 本の値とリバーブの式は、リファレンスの表・式の数値をそのまま使いました", self.ja)
        self.assertIn("values of the 16 SSG presets and the formulas of the reverb are the numbers of the reference's tables and formulas", self.en)
        for chosen in ("音高の基準", "音量表", "包絡の刻み", "ソフト LFO の単位", "クォンタイズの丸め"):
            self.assertIn(chosen, self.ja)
        for chosen in ("pitch of the octaves", "volume tables", "steps of the envelope", "unit of the software LFO", "rounding of the quantize"):
            self.assertIn(chosen, self.en)
        # the old sentence said every number was ours
        self.assertNotIn("数値はリファレンスに書かれていないので自分で決めたもの", self.ja)
        self.assertNotIn("their numbers, which the reference does not give, were chosen by us", self.en)

    def test_it_says_the_code_of_the_original_was_not_looked_at_nor_copied_and_the_sound_is_an_approximation(self):
        for name in ("Open MUCOM88", "mucomDotNET", "MucomWeb.Play", "mml2vgm"):
            self.assertIn(name, self.ja)
            self.assertIn(name, self.en)
        self.assertIn("見ていません", self.ja)
        self.assertIn("写してもいません", self.ja)
        self.assertIn("has not been looked at", self.en)
        self.assertIn("none of it was copied", self.en)
        self.assertIn("近似", self.ja)
        self.assertIn("approximation", self.en)

    def test_it_states_the_licence_of_the_originals_repository_as_a_fact_and_claims_no_permission(self):
        self.assertIn("CC BY-NC-SA 4.0", self.ja)
        self.assertIn("CC BY-NC-SA 4.0", self.en)
        self.assertIn("許諾を主張するものではありません", self.ja)
        self.assertIn("claims no permission", self.en)
        # the rights in the reference's own pages were not confirmed, and it says so
        self.assertIn("確かめられていません", self.ja)
        self.assertIn("have not been confirmed", self.en)
        self.assertIn("連絡していません", self.ja)
        for word in ("permitted", "licensed to us", "with permission", "許諾を得"):
            self.assertNotIn(word, self.en + self.ja)

    def test_the_notices_of_the_repository_carry_it_and_are_what_engines_json_makes(self):
        notices = json.loads((APP / "notices.json").read_text(encoding="utf-8"))
        engine = next(e for e in notices["engines"] if e["id"] == "muc")
        self.assertEqual(engine["provenance"], self.engine["provenance"])
        text = (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("https://github.com/onitama/mucom88/wiki/MMLReference", text)
        done = subprocess.run(["python3", "-I", str(ROOT / "scripts/fm-audio/fm_audio.py"), "notices", "--check"], capture_output=True, text=True, cwd=ROOT)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


class Wrapper(unittest.TestCase):
    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_it_allocates_nothing_and_everything_the_page_points_at_is_a_static_buffer(self):
        for call in ("malloc(", "calloc(", "realloc(", "new ", "free(", "std::vector", "std::string"):
            self.assertNotIn(call, self.source)
        for declaration in ("uint8_t g_ram[YMFMH_RAM_SIZE];", "uint8_t g_rom[YMFMH_ROM_SIZE];", "int16_t g_pcm[kRenderMax * 2];"):
            self.assertIn(declaration, self.source)
        # the module takes no pointer: nothing in the API is a parameter that is an address
        api = re.findall(r"^API [^\n]*\(([^)]*)\)", self.source, re.M)
        self.assertGreater(len(api), 10)
        for params in api:
            self.assertNotIn("*", params)

    def test_a_render_is_checked_for_its_size_and_a_reset_clears_the_adpcm_memory(self):
        self.assertIn("frames == 0 || frames > kRenderMax", self.source)
        self.assertIn("memset(g_ram, 0, sizeof(g_ram))", self.source)
        self.assertIn("reg & 0x1ffu", self.source)
        self.assertIn("val & 0xffu", self.source)

    def test_the_build_makes_the_one_module_from_the_wrapper_and_the_shared_host_with_nothing_else(self):
        build = "\n".join(line for line in BUILD.read_text(encoding="utf-8").splitlines() if not line.lstrip().startswith("#"))
        for needle in ('"$here/wrapper.cpp"', '"$common/ymfm_host.cpp"', '"$ymfm/ymfm_ssg.cpp"', '"$ymfm/ymfm_adpcm.cpp"', '"$OUT/muc.mjs"'):
            self.assertIn(needle, build)
        self.assertNotIn("98fmplayer", build)
        self.assertNotIn("libopna", build)
        # ymfm_opn.cpp is included by the host and not built on its own
        self.assertNotIn('"$ymfm/ymfm_opn.cpp"', build)


@unittest.skipUnless(MUC_WASM.exists(), "the MUCOM88 MML engine is not built (scripts/fm-audio/build.sh muc)")
class Built(unittest.TestCase):
    def test_the_module_exports_what_the_page_calls_and_nothing_of_a_driver(self):
        wasm = MUC_WASM.read_bytes()
        for name in (b"fm98_muc_write", b"fm98_muc_render", b"fm98_muc_reset", b"fm98_muc_set_rom", b"fm98_muc_level", b"fm98_sample_rate"):
            self.assertIn(name, wasm)
        for name in (b"fm98_pmd_", b"fm98_fmp_", b"fm98_mdx_", b"fm98_kss_"):
            self.assertNotIn(name, wasm)

    def test_the_bundle_check_passes_for_it(self):
        # a bundle of one engine (build.sh muc) is checked for that engine; a bundle of all of them (what a release holds) is checked whole:
        # the notices in it are the ones of every engine, which `check muc` would take for a difference
        holds = [row["id"] for row in json.loads((MUC_WASM.parents[2] / "bundle.json").read_text(encoding="utf-8"))["engines"]]
        ids = ["muc"] if holds == ["muc"] else []
        done = subprocess.run(["python3", "-I", str(ROOT / "scripts/fm-audio/fm_audio.py"), "check", *ids], capture_output=True, text=True, cwd=ROOT)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)


if __name__ == "__main__":
    unittest.main()
