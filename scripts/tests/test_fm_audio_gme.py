"""The GME engine of fm-audio (apps/fm-audio/gme, fm-music-viewer-f8-2026-11-15.md): what engines.json says of it (Game_Music_Emu, LGPL-2.1-or-later
with an MIT part, two patches in the order they apply), what the build script builds and leaves out, the statement of what is in the tarball (facts, no
permission claimed), the wrapper checks every pointer it is given, and the WASM that was built passes its own tests (scripts/fm-audio/gme-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
import json
import re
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


fm_audio = load("fm_audio_for_gme", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "gme/wrapper.cpp"
GME_WASM = fm_audio.BUNDLE / "engines/gme/gme.wasm"
TESTS = ROOT / "scripts/fm-audio/gme-test"


def has(problems, text):
    return any(text in problem for problem in problems)


def api_functions(source):
    """The functions of the C API of the wrapper, by name, with their parameter lists."""
    return {m.group(1): m.group(2) for m in re.finditer(r"^API [^\n(]*?\b(fmgme_\w+)\(([^)]*)\)", source, re.M)}


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "gme")
        self.up = self.data["upstreams"]["gme"]

    def test_it_is_libgme_at_a_commit_with_its_own_wasm_and_shares_nothing(self):
        self.assertEqual(self.engine["upstreams"], ["gme"])
        self.assertEqual(self.engine["license_expression"], "LGPL-2.1-or-later AND MIT")
        self.assertEqual(self.engine["wasm"], "gme.wasm")
        self.assertEqual(self.engine["outputs"], ["gme.mjs", "gme.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertNotIn("shared_dirs", self.engine)
        self.assertEqual(self.up["repo"], "https://github.com/libgme/game-music-emu")
        self.assertEqual(self.up["commit"], "9e23d10f9fd2a6a2f33b10912dd8dc7153258995")
        self.assertEqual(self.up["license"], "LGPL-2.1-or-later AND MIT")
        self.assertEqual(self.up["license_file"], "license.txt")
        self.assertEqual(self.up["provenance_engines"], ["gme"])

    def test_the_licence_text_is_the_lgpl_and_is_the_tarballs_own(self):
        text = (APP / self.up["license_path"]).read_text(encoding="utf-8")
        self.assertIn("GNU LESSER GENERAL PUBLIC LICENSE", text)
        self.assertIn("Version 2.1, February 1999", text)
        self.assertEqual(fm_audio.sha256_of(APP / self.up["license_path"]), self.up["license_sha256"])

    def test_the_two_patches_are_pinned_in_the_order_they_apply(self):
        paths = [patch["path"] for patch in self.up["patches"]]
        self.assertEqual(paths, ["patches/gme-spc-state.patch", "patches/gme-safety.patch"])
        for patch in self.up["patches"]:
            self.assertEqual(fm_audio.sha256_of(APP / patch["path"]), patch["sha256"])

    def test_the_state_patch_only_gives_the_wrapper_a_way_to_read_a_spc_and_the_safety_patch_touches_the_files_the_fuzz_found_holes_in(self):
        state = (APP / "patches/gme-spc-state.patch").read_text(encoding="utf-8")
        self.assertEqual(sorted(re.findall(r"^\+\+\+ b/(\S+)", state, re.M)), ["gme/Snes_Spc.h", "gme/Spc_Emu.h"])
        added = [line for line in state.splitlines() if line.startswith("+") and not line.startswith("+++") and "//" not in line and line.strip() != "+"]
        self.assertEqual(sorted(line.strip() for line in added), sorted([
            "+\tSpc_Dsp const& dsp_state() const { return dsp; }",
            "+\tSnes_Spc const& snes_spc() const { return apu; }",
            "+\tSnes_Spc& snes_spc_mut() { return apu; }",
        ]))
        safety = (APP / "patches/gme-safety.patch").read_text(encoding="utf-8")
        touched = sorted(re.findall(r"^\+\+\+ b/(\S+)", safety, re.M))
        for name in ("gme/Nsf_Emu.cpp", "gme/Nsfe_Emu.cpp", "gme/Ay_Emu.cpp", "gme/Hes_Cpu.cpp", "gme/Gb_Cpu.cpp"):
            self.assertIn(name, touched)
        # the holes the first fuzz found, each with a marker the patch is checked by
        for needed in ("sizeof types / sizeof types [0] >=", "return \"Corrupt file\";", "target > file_size - min_size", "pc = (uint16_t) pc;", "pc &= 0xFFFF;"):
            self.assertIn(needed, safety)

    def test_the_pinned_tarball_takes_both_patches_in_order_when_it_is_here(self):
        tarball = fm_audio.CACHE / fm_audio.tarball_name("gme", self.up)
        if not tarball.exists():
            self.skipTest("the tarball is not in the cache (scripts/fm-audio/fm_audio.py fetch)")
        with tempfile.TemporaryDirectory() as tmp:
            with tarfile.open(tarball) as tar:
                tar.extractall(tmp, filter="data")
            tree = next(Path(tmp).iterdir())
            for patch in self.up["patches"]:
                result = subprocess.run(["patch", "-p1", "-d", str(tree), "-i", str(APP / patch["path"])], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            # the licence texts the notices name are in it
            self.assertEqual(fm_audio.sha256_bytes((tree / "license.txt").read_bytes()), self.up["license_sha256"])
            self.assertIn("The MIT License", (tree / "gme/ext/LICENSE").read_text(encoding="utf-8"))

    def test_what_is_built_is_the_seven_formats_and_not_vgm_gym_kss_nor_the_fm_chips_only_they_use(self):
        build = (APP / "gme/build.sh").read_text(encoding="utf-8")
        names = re.search(r"cxx_sources=\(\n(.*?)\n\)", build, re.S).group(1).split()
        for built in ("gme", "Blip_Buffer", "Classic_Emu", "Ay_Emu", "Gbs_Emu", "Hes_Emu", "Nsf_Emu", "Nsfe_Emu", "Sap_Emu", "Spc_Emu", "Nes_Vrc7_Apu", "Spc_Dsp"):
            self.assertIn(built, names)
        for left_out in ("Vgm_Emu", "Gym_Emu", "Kss_Emu", "Kss_Scc_Apu", "Ym2612_GENS", "Ym2612_MAME", "Ym2612_Nuked", "Ym2413_Emu", "Sms_Apu", "Vgm_Emu_Impl"):
            self.assertNotIn(left_out, names)
        self.assertEqual(len(names), len(set(names)))
        self.assertIn("ext/emu2413.c", build)
        self.assertIn("-sMAXIMUM_MEMORY=134217728", build)
        self.assertIn("-sABORTING_MALLOC=0", build)
        self.assertIn("-DGME_TYPE_LIST=gme_ay_type,gme_gbs_type,gme_hes_type,gme_nsf_type,gme_nsfe_type,gme_sap_type,gme_spc_type", build)
        self.assertIn("-fwrapv", build)
        self.assertIn("-DBLARGG_LITTLE_ENDIAN=1", build)
        self.assertIn("-DNDEBUG", build)
        self.assertIn("gme.mjs", build)
        # the native harness builds the same sources with the same flags
        native = (TESTS / "native/build.sh").read_text(encoding="utf-8")
        native_names = re.search(r"names=\((.*?)\)", native, re.S).group(1).split()
        self.assertEqual(sorted(native_names), sorted(names))
        self.assertIn("-DGME_TYPE_LIST=gme_ay_type,gme_gbs_type,gme_hes_type,gme_nsf_type,gme_nsfe_type,gme_sap_type,gme_spc_type", native)


class Provenance(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.up = self.data["upstreams"]["gme"]
        self.row = self.up["provenance"]

    def test_the_facts_are_in_japanese_and_english_and_hold_the_mit_text_of_emu2413(self):
        self.assertEqual(sorted(self.row), ["en", "ja"])
        self.assertEqual(len(self.row["ja"]), len(self.row["en"]))
        self.assertLessEqual(len(self.row["ja"]), 8, "the screen shows at most 8 lines")
        ja, en = "\n".join(self.row["ja"]), "\n".join(self.row["en"])
        for text in ("Shay Green", "Vitaly Novichkov", "Michael Pyne", "emu2413 v1.5.9", "Copyright (c) 2001-2019 Mitsutaka Okazaki", "MIT", "Permission is hereby granted",
                     "THE SOFTWARE IS PROVIDED", "Library does not include ROM data", "GPL v2.0"):
            self.assertIn(text, ja)
            self.assertIn(text, en)
        for line in self.row["ja"] + self.row["en"]:
            self.assertLessEqual(len(line), 700, "the screen cuts a line at 700 characters")

    def test_it_claims_no_permission_it_has_no_ground_for(self):
        ja, en = "\n".join(self.row["ja"]), "\n".join(self.row["en"])
        for word in ("許諾します", "許可されています", "is licensed to RAG-System", "with the permission of"):
            self.assertNotIn(word, ja + en)

    def test_the_notices_carry_it_for_the_gme_engine_only(self):
        text, doc = fm_audio.render_notices(self.data, ids={"gme"})
        for line in self.row["en"]:
            self.assertIn(line, text)
        self.assertEqual(doc["upstreams"]["gme"]["provenance"], self.row)
        self.assertTrue(doc["upstreams"]["gme"]["modified"])
        self.assertEqual(doc["upstreams"]["gme"]["patches"], ["patches/gme-spc-state.patch", "patches/gme-safety.patch"])
        text_pmd, _ = fm_audio.render_notices(self.data, ids={"pmd"})
        self.assertNotIn("emu2413", text_pmd)

    def test_the_notices_in_the_repository_are_what_engines_json_makes(self):
        text, doc = fm_audio.render_notices(self.data)
        self.assertEqual((APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"), text)
        self.assertEqual((APP / "notices.json").read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))
        notices = json.loads((APP / "notices.json").read_text(encoding="utf-8"))
        self.assertIn("gme", {e["id"] for e in notices["engines"]})

    def test_an_mit_part_is_in_the_engines_licence_expression_or_the_row_is_refused(self):
        data = copy.deepcopy(self.data)
        next(e for e in data["engines"] if e["id"] == "gme")["license_expression"] = "LGPL-2.1-or-later"
        self.assertTrue(has(fm_audio.check_engines(data), "license_expression"))
        self.assertEqual(fm_audio.check_engines(self.data), [])


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_the_api_is_what_the_tests_of_the_wasm_and_the_page_expect(self):
        names = set(api_functions(self.source))
        listed = set(re.findall(r"'(fmgme_\w+)'", (TESTS / "gme-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, listed)
        page = (ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/gmeCore.ts").read_text(encoding="utf-8")
        for name in names:
            if name in ("fmgme_version", "fmgme_spc_ram", "fmgme_format"):
                continue  # for the tests (and for a viewer that draws a SPC's RAM, which this one does not)
            self.assertIn(f"_{name}", page, name)

    def test_every_call_that_takes_a_pointer_checks_it_is_in_the_pool(self):
        for name, params in api_functions(self.source).items():
            if "*" not in params:
                continue
            start = self.source.index(f" {name}(")
            body = self.source[start:self.source.index("\n}\n", start)]
            if name == "fmgme_free":
                continue  # compares with the pool's own pointers
            self.assertIn("in_pool(", body, f"{name} takes a pointer and does not check it")

    def test_a_check_taken_out_of_a_call_is_found(self):
        def unchecked(source):
            return [name for name, params in api_functions(source).items() if "*" in params and name != "fmgme_free" and "in_pool(" not in source[source.index(f" {name}("):source.index("\n}\n", source.index(f" {name}("))]]
        self.assertEqual(unchecked(self.source), [])
        for name in ("fmgme_load", "fmgme_render", "fmgme_state", "fmgme_measure", "fmgme_text", "fmgme_spc_ram"):
            start = self.source.index(f" {name}(")
            end = self.source.index("\n}\n", start)
            broken = self.source[:start] + self.source[start:end].replace("in_pool(", "(void)(") + self.source[end:]
            self.assertEqual(unchecked(broken), [name])

    def test_the_limits_are_in_the_source(self):
        for text in ("SAMPLE_RATE = 44100", "POOL_SLOTS = 8", "POOL_BUFFER_MAX = 4 * 1024 * 1024", "POOL_TOTAL_MAX = 12 * 1024 * 1024", "SONG_MAX = 4 * 1024 * 1024",
                     "RENDER_MAX = 8192", "SKIP_MAX = 5 * SAMPLE_RATE", "VOICE_MAX = 32", "MAX_PLAY_MS = 30 * 60 * 1000", "FADE_MS = 3000", "DEFAULT_PASS_MS = 75 * 1000", "LOOPS_MAX = 255"):
            self.assertIn(text, self.source)
        self.assertIn("static_assert(STATE_WORDS == 16 + 256 + 32", self.source)

    def test_the_file_is_identified_by_its_header_before_anything_is_made_and_a_refusal_leaves_no_song(self):
        start = self.source.index("API int fmgme_load(")
        body = self.source[start:self.source.index("\n}\n", start)]
        order = [body.index(text) for text in ("release();", "len < 4 || len > SONG_MAX", "in_pool(data, len)", "gme_identify_header(data)", "type->new_emu()", "emu->load(reader)", "emu->start_track(t)")]
        self.assertEqual(order, sorted(order))
        self.assertEqual(body.count("release();\n    return"), body.count("release();\n    return"))
        self.assertIn("t >= g.track_count", body)

    def test_the_state_layout_of_the_page_is_the_wrappers(self):
        page = (ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic/gmeState.ts").read_text(encoding="utf-8")
        keys = re.search(r"GME_LAYOUT_KEYS = \[(.*?)\] as const", page, re.S).group(1)
        names = re.findall(r"'(\w+)'", keys)
        values = re.search(r"static const int values\[\] = \{(.*?)\};", self.source, re.S).group(1)
        self.assertEqual(len(names), len([v for v in re.split(r"[,\s]+", values) if v]))
        for key, word in (("flags", "H_FLAGS"), ("loopCount", "H_LOOP_CNT"), ("voices", "H_VOICES"), ("known", "H_KNOWN")):
            self.assertIn(word, self.source)
            self.assertRegex(page, rf"\b{key}: \d+")
        header = re.search(r"H_VERSION, (.*?),\n  HEADER_WORDS", self.source, re.S).group(1)
        order = [w.strip() for w in header.split(",")]
        page_header = dict(re.findall(r"(\w+): (\d+)", re.search(r"GME_HEADER = \{(.*?)\} as const", page, re.S).group(1)))
        camel = {"H_FLAGS": "flags", "H_LOOP_CNT": "loopCount", "H_FRAMES_LO": "framesLo", "H_FRAMES_HI": "framesHi", "H_TRACK": "track", "H_TRACK_COUNT": "trackCount", "H_VOICES": "voices",
                 "H_FORMAT": "format", "H_MASK": "mask", "H_END_FRAMES": "endFrames", "H_KNOWN": "known", "H_LOOPS": "loops"}
        for index, word in enumerate(["H_VERSION"] + order):
            if word in camel:
                self.assertEqual(int(page_header[camel[word]]), index, word)


@unittest.skipUnless(GME_WASM.exists(), "the GME engine is not built (scripts/fm-audio/build.sh gme)")
class Built(unittest.TestCase):
    def test_the_wasm_passes_its_own_tests(self):
        result = subprocess.run(["node", "--test", str(TESTS / "gme-engine.test.mjs")], capture_output=True, text=True, timeout=600)
        self.assertEqual(result.returncode, 0, result.stdout[-3000:] + result.stderr[-3000:])


if __name__ == "__main__":
    unittest.main()
