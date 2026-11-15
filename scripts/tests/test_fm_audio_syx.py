"""The SysEx voice engine of fm-audio (apps/fm-audio/syx, fm-music-viewer-f14a-2026-11-15.md): what engines.json says of it (msfa, the DX7 engine, and ymfm, whose OPZ plays the
four-operator voices; each pinned, msfa with the patch that makes a pitch table lookup safe), what is built and what is left out, the statement of where msfa comes from (facts, no
permission claimed), the wrapper checks every pointer and number it is given, the numbers C and the page hold are the same, and the WASM that was built passes its own tests
(scripts/fm-audio/syx-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import copy
import importlib.util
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


fm_audio = load("fm_audio_for_syx", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "syx/wrapper.cpp"
SYX_WASM = fm_audio.BUNDLE / "engines/syx/syx.wasm"
VIEW = ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic"
MSFA_MODULES = ["dx7note", "env", "exp2", "fm_core", "fm_op_kernel", "freqlut", "lfo", "patch", "pitchenv", "sin"]


def has(problems, text):
    return any(text in problem for problem in problems)


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "syx")

    def test_it_holds_msfa_and_ymfm_and_makes_its_own_wasm(self):
        self.assertEqual(sorted(self.engine["upstreams"]), ["msfa", "vgm2syx", "ymfm"])
        self.assertEqual(self.engine["wasm"], "syx.wasm")
        self.assertEqual(self.engine["outputs"], ["syx.mjs", "syx.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertEqual(self.engine.get("shared_dirs", []), [], "it shares nothing with the 98fmplayer engines")
        self.assertEqual(fm_audio.check_engines(self.data), [])

    def test_the_licenses_are_what_the_upstreams_say_and_the_expression_holds_both(self):
        up = self.data["upstreams"]
        self.assertEqual(up["msfa"]["license"], "Apache-2.0")
        self.assertEqual(up["msfa"]["commit"], "f67d41d313b7dc85f6fb99e79e515cc9d208cfff")
        self.assertEqual(up["msfa"]["copyright"], "Copyright 2012, 2013 Google Inc.")
        self.assertFalse(up["msfa"]["copyright_in_license"], "the Apache text holds a placeholder, not the holder: the sources' own lines are the copyright")
        self.assertEqual(up["ymfm"]["license"], "BSD-3-Clause")
        self.assertEqual(up["vgm2syx"]["license"], "MIT")
        self.assertEqual(up["vgm2syx"]["copyright"], "Copyright (c) 2026 Masanao Takeuchi")
        self.assertEqual(up["vgm2syx"]["commit"], "ff3f5bd0fa6aff2932caa0459c84e97461012bc5")
        self.assertIn("Permission is hereby granted, free of charge", (APP / up["vgm2syx"]["license_path"]).read_text(encoding="utf-8"))
        self.assertIn("Masanao Takeuchi", (APP / up["vgm2syx"]["license_path"]).read_text(encoding="utf-8"))
        self.assertEqual(self.engine["license_expression"], "Apache-2.0 AND BSD-3-Clause AND MIT")
        license_text = (APP / up["msfa"]["license_path"]).read_text(encoding="utf-8")
        self.assertIn("Apache License", license_text)
        self.assertIn("Version 2.0, January 2004", license_text)
        data = copy.deepcopy(self.data)
        data["engines"] = [dict(e, license_expression="BSD-3-Clause") if e["id"] == "syx" else e for e in data["engines"]]
        self.assertTrue(has(fm_audio.check_engines(data), "syx"))

    def test_what_is_built_is_msfas_voice_and_core_and_the_opz_and_not_its_player_glue(self):
        build = (APP / "syx/build.sh").read_text(encoding="utf-8")
        sources = build.split("sources=(")[1].split(")")[0]
        self.assertEqual(sorted(re.findall(r'"\$msfa/(\w+)\.cc"', sources)), sorted(MSFA_MODULES))
        self.assertEqual(re.findall(r'"\$ymfm/(\w+\.cpp)"', sources), ["ymfm_opz.cpp"])
        for left_out in ("synth_unit", "android_glue", "main.cc", "wavout", "resofilter", "sawtooth", "fir.cc", "ringbuffer", "test_", "log2"):
            self.assertNotIn(left_out, sources)
        # what the compilers say of signed arithmetic that wraps on purpose, shared with the native build the PCM is compared with
        self.assertIn("-fwrapv", build)
        self.assertIn("-fwrapv", (ROOT / "scripts/fm-audio/syx-test/native/build.sh").read_text(encoding="utf-8"))
        self.assertIn("-sABORTING_MALLOC=0", build)
        self.assertIn("syx.mjs", build)

    def test_the_patch_is_pinned_touches_only_the_pitch_table_and_applies_to_the_tarball_when_it_is_here(self):
        patches = self.data["upstreams"]["msfa"]["patches"]
        self.assertEqual([p["path"] for p in patches], ["patches/msfa-safety.patch"])
        self.assertEqual(fm_audio.sha256_of(APP / "patches/msfa-safety.patch"), patches[0]["sha256"])
        text = (APP / "patches/msfa-safety.patch").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"^\+\+\+ b/(\S+)", text, re.M), ["app/src/main/jni/freqlut.cc"])
        for needed in ("MAX_LOGFREQ_INT - hibits", "if (shift < 0) shift = 0;", "if (shift > 31) return 0;", "return y >> shift;"):
            self.assertIn(needed, text)
        self.assertEqual(self.data["upstreams"]["ymfm"]["patches"], [])
        up = self.data["upstreams"]["msfa"]
        tarball = fm_audio.CACHE / fm_audio.tarball_name("msfa", up)
        if not tarball.exists():
            self.skipTest("the tarball of msfa is not in the cache (scripts/fm-audio/fm_audio.py fetch syx)")
        with tempfile.TemporaryDirectory() as tmp:
            with tarfile.open(tarball) as tar:
                tar.extractall(tmp, filter="data")
            tree = next(Path(tmp).iterdir())
            result = subprocess.run(["patch", "-p1", "-d", str(tree), "-i", str(APP / "patches/msfa-safety.patch")], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            # the modules the build names are in the tarball, each with Google's Apache notice
            for module in MSFA_MODULES:
                source = (tree / f"app/src/main/jni/{module}.cc").read_text(encoding="utf-8", errors="replace")
                self.assertIn("Licensed under the Apache License, Version 2.0", source, module)
                self.assertRegex(source, r"Copyright 201[23] Google Inc\.", module)


class Provenance(unittest.TestCase):
    """Where msfa comes from: what is known and what is not, and no permission claimed."""

    def setUp(self):
        self.data = fm_audio.load_engines()
        self.msfa = self.data["upstreams"]["msfa"]["provenance"]

    def test_the_statement_says_what_the_sources_say_what_this_build_uses_and_that_the_sound_was_not_compared(self):
        ja, en = "\n".join(self.msfa["ja"]), "\n".join(self.msfa["en"])
        self.assertEqual(len(self.msfa["ja"]), len(self.msfa["en"]))
        for text in ("Apache License 2.0", "Google Inc.", "アーカイブ", "2023-01-27", "44,100 Hz", "49,096 Hz", "実機と比べていません", "許諾を主張するものではありません"):
            self.assertIn(text, ja)
        for text in ("Apache License 2.0", "Google Inc.", "archived", "2023-01-27", "44,100 Hz", "49,096 Hz", "has not compared", "claims no permission"):
            self.assertIn(text, en)
        for word in ("許諾します", "許可されています", "permission is granted", "is licensed to us", "with the permission of"):
            self.assertNotIn(word, ja + en)

    def test_the_notices_carry_it_for_the_syx_engine_only(self):
        text, doc = fm_audio.render_notices(self.data, ids={"syx"})
        for line in self.msfa["ja"] + self.msfa["en"]:
            self.assertIn(line, text)
        self.assertEqual(doc["upstreams"]["msfa"]["provenance_engines"], ["syx"])
        text_pmd, _ = fm_audio.render_notices(self.data, ids={"pmd"})
        self.assertNotIn("msfa", text_pmd)

    def test_the_notices_in_the_repository_hold_it(self):
        notices = (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("music-synthesizer-for-android", notices)
        self.assertIn("Apache License", notices)


class TakenTable(unittest.TestCase):
    """The one table that is taken from another project (kLowTl: 20 values of vgm2syx, MIT), and the one that is not (kRatio: worked out)."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")
        self.data = fm_audio.load_engines()

    def test_the_wrapper_says_where_the_table_is_from_and_the_notices_say_it_too(self):
        comment = self.source.split("const uint8_t kLowTl[20]")[0].rsplit("\n\n", 1)[-1]
        for text in ("taken from vgm2syx (MIT, Masanao Takeuchi)", "LOW_TL"):
            self.assertIn(text, comment)
        self.assertNotIn("read from the table a converter", self.source)
        provenance = self.data["upstreams"]["vgm2syx"]["provenance"]
        self.assertEqual(len(provenance["ja"]), len(provenance["en"]))
        ja, en = "\n".join(provenance["ja"]), "\n".join(provenance["en"])
        for text in ("kLowTl", "LOW_TL", "MIT", "Masanao Takeuchi", "許諾を主張するものではありません"):
            self.assertIn(text, ja)
        for text in ("kLowTl", "LOW_TL", "MIT", "Masanao Takeuchi"):
            self.assertIn(text, en)
        self.assertIn("claims no permission", "\n".join(provenance["en"]))
        self.assertEqual(self.data["upstreams"]["vgm2syx"]["provenance_engines"], ["syx"])
        text, _ = fm_audio.render_notices(self.data, ids={"syx"})
        for line in provenance["ja"] + provenance["en"]:
            self.assertIn(line, text)
        notices = (APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8")
        self.assertIn("vgm2syx", notices)
        self.assertIn("Masanao Takeuchi", notices)

    def test_the_20_values_are_the_ones_of_the_pinned_tarball_when_it_is_here(self):
        mine = [int(v) for v in re.search(r"kLowTl\[20\] = \{([^}]*)\}", self.source).group(1).split(",")]
        self.assertEqual(len(mine), 20)
        up = self.data["upstreams"]["vgm2syx"]
        tarball = fm_audio.CACHE / fm_audio.tarball_name("vgm2syx", up)
        if not tarball.exists():
            self.skipTest("the tarball of vgm2syx is not in the cache (scripts/fm-audio/fm_audio.py fetch syx)")
        with tarfile.open(tarball) as tar:
            member = next(name for name in tar.getnames() if name.endswith("/vgm2syx.py"))
            theirs = tar.extractfile(member).read().decode("utf-8")
        low = [int(v) for v in re.search(r"LOW_TL = \(([^)]*)\)", theirs).group(1).split(",")]
        self.assertEqual(mine, low)

    def test_the_ratios_are_worked_out_and_no_table_of_them_is_in_the_source(self):
        self.assertNotRegex(self.source, r"kRatio\[64\] = \{")
        self.assertIn("uint8_t kRatio[64];", self.source)
        self.assertIn("void build_ratios()", self.source)
        self.assertIn("{100, 141, 157, 173}", self.source)
        # a call that uses the table builds it first
        self.assertLess(self.source.index("build_ratios();\n"), self.source.index("opz->reset();"))
        # the order is held, for each of the 64, by the pitch the WASM makes (syx-engine.test.mjs)
        self.assertIn("the frequency ratios of the four-operator voices", (ROOT / "scripts/fm-audio/syx-test/syx-engine.test.mjs").read_text(encoding="utf-8"))


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def calls(self):
        return re.findall(r'^(?:int|void\*|void) (fm98_\w+)\(([^)]*)\) \{', self.source.split('extern "C" {')[1], re.M)

    def test_the_api_is_what_the_tests_of_the_wasm_expect(self):
        names = {name for name, _ in self.calls()}
        expected = set(re.findall(r"'(fm98_\w+)'", (ROOT / "scripts/fm-audio/syx-test/syx-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, expected)
        self.assertEqual(set(re.findall(r"_(fm98_\w+)", (APP / "syx/build.sh").read_text(encoding="utf-8").split("-sEXPORTED_FUNCTIONS=")[1].split(" \\")[0].replace(",", " _"))), expected)

    def test_every_call_that_takes_a_pointer_or_a_number_checks_it_before_it_uses_it(self):
        body = self.source.split('extern "C" {')[1]
        for name, params in self.calls():
            text = body.split(f" {name}(")[1].split("\n}\n")[0]
            if "*" in params:
                self.assertIn("!", text.split("{", 1)[1] if "{" in text else text)
            for pointer in re.findall(r"\*\s*(\w+)", params):
                self.assertRegex(text, rf"!{pointer}\b|{pointer} == nullptr", f"{name}: {pointer}")
        for needed in ("note < 0 || note > 127 || velocity < 1 || velocity > 127", "frames <= 0 || frames > kRenderMax", "length != kVoiceBytes", "cap < kStateWords", "length <= 0 || length > kAllocMax",
                       "if (g.kind == kNone || !g.have_voice) return ERR_STATE;"):
            self.assertIn(needed, self.source)

    def test_a_voice_is_refused_for_a_byte_with_the_high_bit_and_for_a_field_out_of_range_before_it_is_played(self):
        for machine in ("dx7_set_voice", "opz_set_voice"):
            body = self.source.split(f"int {machine}(")[1].split("\n}\n")[0]
            order = [body.index("> 0x7f"), body.index("valid(")]
            self.assertEqual(order, sorted(order), machine)
        self.assertIn("dx7_mask(", self.source.split("int dx7_set_voice(")[1].split("UnpackPatch(")[0])
        # the fields a table index or a shift depends on are checked after the unpacking, before the patch is kept
        body = self.source.split("int dx7_set_voice(")[1].split("\n}\n")[0]
        self.assertLess(body.index("dx7_valid(unpacked)"), body.index("memcpy(dx7_patch"))
        for needed in ("p[134] < 0 || p[134] > 31", "p[135] < 0 || p[135] > 7", "o[18] < 0 || o[18] > 31", "o[20] < 0 || o[20] > 14", "p[142] < 0 || p[142] > 5"):
            self.assertIn(needed, self.source)

    def test_nothing_allocates_after_the_module_has_started_and_the_state_is_static(self):
        body = self.source.split("namespace {")[1].split('extern "C" {')[0]
        self.assertNotRegex(body, r"\bnew [A-Za-z_:]+\(|\bmalloc\(|std::vector|std::string")
        self.assertIn("new (opz_storage)", body)  # a placement new into static storage: no allocation

    def test_the_voices_notes_are_msfas_sixteen_and_the_chips_eight(self):
        for text in ("kDx7Voices = 16", "kOpzChannels = 8", "kDx7Rate = 44100", "kOpzClock = 3579545", "kRenderMax = 4096", "kStateWords = 8", "kVoiceBytes = 128"):
            self.assertIn(text, self.source)


class SharedNumbers(unittest.TestCase):
    """What C and the page both say."""

    def test_the_layout_and_the_state_are_the_same_in_c_and_on_the_page(self):
        c = WRAPPER.read_text(encoding="utf-8")
        core = (VIEW / "syxCore.ts").read_text(encoding="utf-8")
        state = (VIEW / "syxState.ts").read_text(encoding="utf-8")
        voice = (VIEW / "syxVoice.ts").read_text(encoding="utf-8")
        self.assertIn("kStateWords = 8", c)
        self.assertIn("SYX_STATE_WORDS = 8", state)
        self.assertIn("kVoiceBytes = 128", c)
        self.assertIn("VOICE_BYTES = 128", voice)
        self.assertIn("RENDER_FRAMES = 1024", core)
        self.assertIn("kRenderMax = 4096", c)
        # the sample rates the tests of the page and of the WASM hold
        self.assertIn("kDx7Rate = 44100", c)
        client = (ROOT / "scripts/fm-audio/syx-test/syx-client.mjs").read_text(encoding="utf-8")
        self.assertIn("dx7: 44100, tx81z: 55930", client)
        self.assertIn("const KIND: Record<SyxFamily, number> = { dx7: 0, tx81z: 1 };", core)
        self.assertIn("enum Kind { kNone = -1, kDx7 = 0, kOpz = 1 };", c)
        # the state's words: the keys held at 1 to 4, the count at 5, the peaks at 6 and 7
        for text in ("words[1 + word]", "words[6]", "words[7]"):
            self.assertIn(text, state)
        for text in ("out[0] = 0;", "out[1 + i] = g.held[i];", "out[5] =", "out[6] = g.peak[0];", "out[7] = g.peak[1];"):
            self.assertIn(text, c)

    def test_the_ranges_the_reader_clamps_to_are_the_ranges_the_engine_refuses_past(self):
        voice = (VIEW / "syxVoice.ts").read_text(encoding="utf-8")
        c = WRAPPER.read_text(encoding="utf-8")
        pairs = [("'ALG'", "p[134] > 31", 31), ("'FB'", "p[135] > 7", 7), ("'TRANSPOSE'", "p[144] > 48", 48), ("'LFO WAVE'", "p[142] > 5", 5), ("'PMS'", "p[143] > 7", 7)]
        for ts, c_text, number in pairs:
            self.assertIn(c_text, c)
            self.assertRegex(voice, rf"get\(\d+, \d, \d, {number}, {ts}\)")
        for ts, c_text in (("'PBR'", "b[47] > 12"), ("'REV'", "b[81] > 7"), ("`${label} OUT`", "o[7] > 99"), ("`${label} CRS`", "o[8] > 63")):
            self.assertIn(c_text, c)
            self.assertIn(ts, voice)


@unittest.skipUnless(SYX_WASM.exists() and shutil.which("node"), "the SysEx engine is not built (scripts/fm-audio/build.sh syx) or node is missing")
class Wasm(unittest.TestCase):
    def test_the_tests_of_the_wasm_pass(self):
        # A test that hangs must not outlive this one (see test_fm_audio_pmd.py): the whole process group goes.
        proc = subprocess.Popen(["node", "--test", str(ROOT / "scripts/fm-audio/syx-test/syx-engine.test.mjs")], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                env={**os.environ}, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=300)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("syx-engine.test.mjs: no answer in 300 s (the process group was killed)")
        self.assertEqual(proc.returncode, 0, out[-4000:] + err[-2000:])
        self.assertRegex(out, r"# fail 0")


if __name__ == "__main__":
    unittest.main()
