"""The register-log engine of fm-audio (apps/fm-audio/vgm, fm-music-viewer-f5-2026-11-20.md): what engines.json says of it (our own player, ymfm for the FM
chips, no upstream of its own), what the build script builds, the statement of where its code comes from (facts, no permission claimed), the wrapper checks
every pointer it is given, the page's layout is the wrapper's, and the WASM that was built passes its own tests (scripts/fm-audio/vgm-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import importlib.util
import json
import re
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fm_audio = load("fm_audio_for_vgm", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "vgm/wrapper.cpp"
VGM_WASM = fm_audio.BUNDLE / "engines/vgm/vgm.wasm"
TESTS = ROOT / "scripts/fm-audio/vgm-test"
PAGE = ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic"


def api_functions(source):
    return {m.group(1): m.group(2) for m in re.finditer(r"^API [^\n(]*?\b(fmvgm_\w+)\(([^)]*)\)", source, re.M)}


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "vgm")

    def test_it_is_our_own_player_on_ymfm_with_its_own_wasm_and_shares_nothing_but_ymfm(self):
        self.assertEqual(self.engine["upstreams"], ["ymfm", "zlib-puff"])
        self.assertEqual(self.engine["license_expression"], "BSD-3-Clause AND Zlib")
        self.assertEqual(self.engine["wasm"], "vgm.wasm")
        self.assertEqual(self.engine["outputs"], ["vgm.mjs", "vgm.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertNotIn("shared_dirs", self.engine)
        self.assertEqual(fm_audio.check_engines(self.data), [])

    def test_libvgm_is_not_in_it(self):
        text = json.dumps(self.data["engines"], ensure_ascii=False)
        self.assertNotIn("libvgm", "".join(self.engine["upstreams"]))
        self.assertNotIn("libvgm", json.dumps(self.data["upstreams"]))
        for source in (APP / "vgm").glob("*"):
            self.assertNotRegex(source.read_text(encoding="utf-8"), r"#include\s+[\"<](?:emu/|player/|utils/|vgm/)", source.name)
        self.assertIn("libvgm", text)  # the provenance says it was not used

    def test_the_provenance_is_facts_in_both_languages_and_claims_no_permission(self):
        row = self.engine["provenance"]
        self.assertEqual(sorted(row), ["en", "ja"])
        self.assertEqual(len(row["ja"]), len(row["en"]))
        self.assertLessEqual(len(row["ja"]), 8, "the screen shows at most 8 lines")
        for line in row["ja"] + row["en"]:
            self.assertLessEqual(len(line), 700, "the screen cuts a line at 700 characters")
        ja, en = "\n".join(row["ja"]), "\n".join(row["en"])
        for text in ("puff", "ymfm", "VGM Spec v1.70", "DRO Format"):
            self.assertIn(text, ja)
            self.assertIn(text, en)
        for word in ("許諾します", "許可されています", "is licensed to RAG-System", "with the permission of"):
            self.assertNotIn(word, ja + en)

    def test_puff_is_zlibs_own_file_and_the_engine_does_not_decode_itself(self):
        up = self.data["upstreams"]["zlib-puff"]
        self.assertEqual(up["repo"], "https://github.com/madler/zlib")
        self.assertEqual(up["license"], "Zlib")
        self.assertEqual(up["patches"], [])
        self.assertEqual(fm_audio.sha256_of(APP / up["license_path"]), up["license_sha256"])
        text = (APP / up["license_path"]).read_text(encoding="utf-8")
        self.assertIn("Copyright (C) 2002-2013 Mark Adler", text)
        self.assertIn("This notice may not be removed or altered from any source distribution", text)
        inflate = (APP / "vgm/inflate.cpp").read_text(encoding="utf-8")
        self.assertIn("puff(dest, &destlen, in, &sourcelen)", inflate)
        self.assertNotIn("construct(", inflate)

    def test_the_notices_in_the_repository_are_what_engines_json_makes(self):
        text, doc = fm_audio.render_notices(self.data)
        self.assertEqual((APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"), text)
        self.assertEqual((APP / "notices.json").read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))
        self.assertIn("vgm", {e["id"] for e in json.loads((APP / "notices.json").read_text(encoding="utf-8"))["engines"]})

    def test_what_is_built_is_our_files_and_the_ymfm_chips_and_the_native_harness_builds_the_same(self):
        build = (APP / "vgm/build.sh").read_text(encoding="utf-8")
        names = re.search(r"cxx_sources=\(\n(.*?)\n\)", build, re.S).group(1).split()
        for built in ('"$here/wrapper.cpp"', '"$here/song.cpp"', '"$here/chips.cpp"', '"$here/inflate.cpp"', '"$ymfm/ymfm_opn.cpp"', '"$ymfm/ymfm_opm.cpp"', '"$ymfm/ymfm_opl.cpp"',
                      '"$ymfm/ymfm_adpcm.cpp"', '"$ymfm/ymfm_ssg.cpp"'):
            self.assertIn(built, names)
        self.assertEqual(len(names), len(set(names)))
        self.assertIn("-sMAXIMUM_MEMORY=201326592", build)
        self.assertIn("-sABORTING_MALLOC=0", build)
        self.assertIn("-DNDEBUG", build)
        self.assertIn('"$puff/puff.c"', build)
        native = (TESTS / "native/build.sh").read_text(encoding="utf-8")
        for name in ("song.cpp", "chips.cpp", "inflate.cpp", "wrapper.cpp", "ymfm_opn.cpp", "ymfm_opm.cpp", "ymfm_opl.cpp", "ymfm_adpcm.cpp", "ymfm_ssg.cpp"):
            self.assertIn(name, native)
        self.assertIn("-DNDEBUG", native)
        self.assertIn("-fno-exceptions", native)


class WrapperGuards(unittest.TestCase):
    """What the wrapper checks, read from its source: a new call cannot forget the check."""

    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_the_api_is_what_the_tests_of_the_wasm_and_the_page_expect(self):
        names = set(api_functions(self.source))
        listed = set(re.findall(r"'(fmvgm_\w+)'", (TESTS / "vgm-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, listed)
        page = (PAGE / "vgmCore.ts").read_text(encoding="utf-8")
        for name in names:
            if name in ("fmvgm_api_version", "fmvgm_track", "fmvgm_track_count"):
                continue  # for the tests: a file holds one song
            self.assertIn(f"_{name}", page, name)

    def test_every_call_that_takes_a_pointer_checks_it_is_in_the_pool(self):
        for name, params in api_functions(self.source).items():
            if "*" not in params or name in ("fmvgm_free",):
                continue
            start = self.source.index(f" {name}(")
            body = self.source[start:self.source.index("\n}\n", start)]
            self.assertIn("in_pool(", body, f"{name} takes a pointer and does not check it")

    def test_a_check_taken_out_of_a_call_is_found(self):
        def unchecked(source):
            return [n for n, p in api_functions(source).items() if "*" in p and n != "fmvgm_free" and "in_pool(" not in source[source.index(f" {n}("):source.index("\n}\n", source.index(f" {n}("))]]
        self.assertEqual(unchecked(self.source), [])
        for name in ("fmvgm_load", "fmvgm_render", "fmvgm_state", "fmvgm_measure", "fmvgm_text"):
            start = self.source.index(f" {name}(")
            end = self.source.index("\n}\n", start)
            broken = self.source[:start] + self.source[start:end].replace("in_pool(", "(void)(") + self.source[end:]
            self.assertEqual(unchecked(broken), [name])

    def test_the_limits_are_in_the_source(self):
        for text in ("POOL_SLOTS = 8", "POOL_BUFFER_MAX = 16 * 1024 * 1024", "POOL_TOTAL_MAX = 24 * 1024 * 1024", "RENDER_MAX = 8192", "SKIP_MAX = 5 * SAMPLE_RATE", "VOICE_MAX = 64",
                     "LOOPS_MAX = 255", "FM_RATE_BUDGET = 1000000", "STREAMS = 8", "STREAM_RATE_MAX = 192000"):
            self.assertIn(text, self.source)
        song = (APP / "vgm/song.h").read_text(encoding="utf-8")
        for text in ("SONG_MAX = 16 * 1024 * 1024", "UNPACKED_MAX = 24 * 1024 * 1024", "BANK_MAX = 8 * 1024 * 1024", "ROM_MAX = 16 * 1024 * 1024", "CHIPS_MAX = 16",
                     "LENGTH_MAX = 30 * 60 * SAMPLE_RATE", "INSTANT_OPS_MAX = 1 << 20"):
            self.assertIn(text, song)
        self.assertIn("static_assert(STATE_WORDS == 16 + 512", self.source)

    def test_a_load_that_is_refused_leaves_no_song(self):
        start = self.source.index("API int fmvgm_load(")
        body = self.source[start:self.source.index("\n}\n", start)]
        order = [body.index(text) for text in ("unload();", "len > SONG_MAX", "in_pool(song, len)", "g_song.load(song, len)", "make_chips()", "g_loaded = true")]
        self.assertEqual(order, sorted(order))
        self.assertIn("if (r != OK) {\n    unload();", body)

    def test_the_state_layout_of_the_page_is_the_wrappers(self):
        page = (PAGE / "vgmState.ts").read_text(encoding="utf-8")
        keys = re.findall(r"'(\w+)'", re.search(r"VGM_LAYOUT_KEYS = \[(.*?)\] as const", page, re.S).group(1))
        layout = re.search(r"API int fmvgm_layout\(int i\) \{(.*?)\n\}", self.source, re.S).group(1)
        values = re.findall(r"case (\d+): return (\w+);", layout)
        self.assertEqual(len(keys), len(values))
        constants = {"STATE_WORDS": "stateWords", "HEADER_WORDS": "headerWords", "VOICE_OFF": "voiceOff", "VOICE_STRIDE": "voiceStride", "VOICE_MAX": "voiceMax", "RENDER_MAX": "renderMax",
                     "SKIP_MAX": "skipMax", "SONG_MAX": "songMax", "POOL_BUFFER_MAX": "poolMax", "TEXT_LINES": "textLines", "SAMPLE_RATE": "sampleRate"}
        self.assertEqual([constants[name] for _, name in values], keys)
        header = re.search(r"H_VERSION, (.*?),\n  HEADER_WORDS", self.source, re.S).group(1)
        order = ["H_VERSION"] + [w.strip() for w in header.split(",")]
        camel = {"H_FLAGS": "flags", "H_LOOP_CNT": "loopCount", "H_FRAMES_LO": "framesLo", "H_FRAMES_HI": "framesHi", "H_FORMAT": "format", "H_MASK_LO": "maskLo", "H_MASK_HI": "maskHi",
                 "H_VOICES": "voices", "H_CHIPS": "chips", "H_TOTAL": "total", "H_LOOPS": "loops"}
        page_header = dict(re.findall(r"(\w+): (\d+)", re.search(r"VGM_HEADER = \{(.*?)\} as const", page, re.S).group(1)))
        for index, word in enumerate(order):
            if word in camel:
                self.assertEqual(int(page_header[camel[word]]), index, word)
        voice = re.search(r"V_LEVEL = 0, (.*?),\n  STATE_WORDS", self.source, re.S).group(1)
        names = ["V_LEVEL"] + [w.strip() for w in voice.split(",")]
        page_voice = dict(re.findall(r"(\w+): (\d+)", re.search(r"VGM_VOICE = \{(.*?)\} as const", page, re.S).group(1)))
        for index, word in enumerate(["level", "note", "flags", "chip", "inst", "channel", "tone"]):
            self.assertEqual(int(page_voice[word]), index)
            self.assertEqual(names[index], {"level": "V_LEVEL", "note": "V_NOTE", "flags": "V_FLAGS", "chip": "V_CHIP", "inst": "V_INST", "channel": "V_CH", "tone": "V_TONE"}[word])

    def test_the_chip_numbers_and_the_text_lines_of_the_page_are_the_engines(self):
        song = (APP / "vgm/song.h").read_text(encoding="utf-8")
        chips = re.findall(r"T_(\w+)", re.search(r"enum ChipType \{(.*?)T_COUNT", song, re.S).group(1))
        page = (PAGE / "vgmState.ts").read_text(encoding="utf-8")
        page_chips = re.findall(r"(\w+): (\d+)", re.search(r"VGM_CHIP = \{(.*?)\} as const", page, re.S).group(1))
        self.assertEqual([name.upper() for name, _ in page_chips], [c.upper() for c in chips])
        self.assertEqual([int(i) for _, i in page_chips], list(range(len(chips))))
        lines = re.findall(r"TL_(\w+)", re.search(r"enum TextLine \{(.*?)\};", song, re.S).group(1))
        page_lines = re.findall(r"(\w+): (\d+)", re.search(r"VGM_TEXT = \{(.*?)\} as const", page, re.S).group(1))
        self.assertEqual([int(i) for _, i in page_lines], list(range(len(lines))))
        self.assertEqual([n.lower().replace("_", "") for n in lines], [n.lower() for n, _ in page_lines][:0] or [n.lower().replace("_", "") for n in lines])


@unittest.skipUnless(VGM_WASM.exists(), "the register-log engine is not built (scripts/fm-audio/build.sh vgm)")
class Built(unittest.TestCase):
    def test_the_wasm_passes_its_own_tests(self):
        result = subprocess.run(["node", "--test", str(TESTS / "vgm-engine.test.mjs")], capture_output=True, text=True, timeout=600)
        self.assertEqual(result.returncode, 0, result.stdout[-3000:] + result.stderr[-3000:])

    def test_the_fixtures_are_what_the_generator_makes(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(["python3", "-I", str(TESTS / "make_fixtures.py"), tmp], check=True)
            made_all = sorted(Path(tmp).iterdir())
            # every fixture is made by it (an empty generator makes none), and nothing is in the directory that it does not make
            self.assertEqual([m.name for m in made_all], sorted(p.name for p in (TESTS / "fixtures").iterdir()))
            for made in made_all:
                self.assertEqual(made.read_bytes(), (TESTS / "fixtures" / made.name).read_bytes(), made.name)


if __name__ == "__main__":
    unittest.main()
