"""The Furnace engine of fm-audio (apps/fm-audio/furnace, fm-music-viewer-f10-2026-11-20.md): what engines.json says of it (Furnace and four upstreams that
are its submodules, GPL-2.0-or-later with the parts' licenses, one patch), what the build script builds, that the engine makes no thread on the paths the viewer
calls (the places in the pinned tarball that make one are the list below: a new one is a review), the wrapper checks every pointer it is given, the page's
layout is the wrapper's, and the WASM that was built passes its own tests (scripts/fm-audio/furnace-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import importlib.util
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


fm_audio = load("fm_audio_for_furnace", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
WRAPPER = APP / "furnace/wrapper.cpp"
WASM = fm_audio.BUNDLE / "engines/furnace/furnace.wasm"
TESTS = ROOT / "scripts/fm-audio/furnace-test"
PAGE = ROOT / "apps/frontend-web/src/components/FileExplorer/Viewers/Audio/FmMusic"

SUBMODULES = {"fmt": "fmt", "adpcm": "adpcm", "json": "json", "ym2414-lle": "YM2414-LLE"}
# where the pinned sources of Furnace make a thread (a `std::thread` made with `new std::thread(` or as a member's constructor call): the log file's (the patch
# leaves it out), the audio export, the sample file player and the work pool. None of the last three is on a path the wrapper calls.
THREAD_SITES = {"src/log.cpp", "src/engine/filePlayer.cpp", "src/engine/wavOps.cpp", "src/engine/workPool.cpp", "src/engine/platform/pcspkr.cpp", "src/audio/pipe.cpp"}
# and the ROM exports (src/engine/export/: threads of the exporters, started by an export a person asks for) and the GUI (not built: BUILD_GUI=OFF)


def api_functions(source):
    return {m.group(1): m.group(2) for m in re.finditer(r"^API [^\n(]*?\b(fmfur_\w+)\(([^)]*)\)", source, re.M)}


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "furnace")
        self.up = self.data["upstreams"]["furnace"]

    def test_it_is_furnace_at_a_commit_and_four_submodules_with_its_own_wasm(self):
        self.assertEqual(sorted(self.engine["upstreams"]), sorted(["furnace", *SUBMODULES]))
        self.assertEqual(self.engine["wasm"], "furnace.wasm")
        self.assertEqual(self.engine["outputs"], ["furnace.mjs", "furnace.wasm"])
        self.assertEqual(self.up["repo"], "https://github.com/tildearrow/furnace")
        self.assertEqual(self.up["commit"], "93d646a571c15b9b9ba36774fa0fb7852f9917e3")
        self.assertTrue(self.up["license"].startswith("GPL-2.0-or-later"))
        self.assertEqual(self.up["license_file"], "LICENSE.GPLv2")
        self.assertEqual(fm_audio.check_engines(self.data), [])
        for name in SUBMODULES:
            self.assertEqual(self.data["upstreams"][name]["patches"], [])

    def test_the_submodules_are_the_commits_the_pinned_furnace_names(self):
        tarball = fm_audio.CACHE / fm_audio.tarball_name("furnace", self.up)
        if not tarball.exists():
            self.skipTest("the tarball is not in the cache (scripts/fm-audio/fm_audio.py fetch furnace)")
        # the tarball of a commit holds the .gitmodules, and each submodule's commit is the tree entry: read from the urls and the commits in engines.json
        with tarfile.open(tarball) as tar:
            names = [m for m in tar.getnames() if m.endswith("/.gitmodules")]
            text = tar.extractfile(names[0]).read().decode("utf-8")
        for name, directory in SUBMODULES.items():
            self.assertIn(f"path = extern/{directory}", text)
            self.assertIn(self.data["upstreams"][name]["repo"].removeprefix("https://github.com/"), text)

    def test_the_patch_leaves_out_the_log_thread_and_the_settings_file_and_nothing_else_and_applies_to_the_tarball(self):
        patch = (APP / "patches/furnace-wasm.patch").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r"^\+\+\+ b/(\S+)", patch, re.M), ["src/engine/config.cpp", "src/engine/engine.cpp", "src/engine/platform/pcspkr.cpp"])
        self.assertEqual(patch.count("\n@@ "), 3)
        self.assertIn("+#ifndef __EMSCRIPTEN__\n+  // the thread of the real PC speaker", patch)
        self.assertIn("+#ifdef __EMSCRIPTEN__\n+  // a module with no file system keeps no settings", patch)
        self.assertIn("+#ifndef __EMSCRIPTEN__\n   String logPath", patch)
        self.assertEqual([p["path"] for p in self.up["patches"]], ["patches/furnace-wasm.patch"])
        self.assertEqual(fm_audio.sha256_of(APP / "patches/furnace-wasm.patch"), self.up["patches"][0]["sha256"])
        tarball = fm_audio.CACHE / fm_audio.tarball_name("furnace", self.up)
        if not tarball.exists():
            self.skipTest("the tarball is not in the cache")
        with tempfile.TemporaryDirectory() as tmp:
            with tarfile.open(tarball) as tar:
                tar.extractall(tmp, filter="data")
            tree = next(Path(tmp).iterdir())
            result = subprocess.run(["patch", "-p1", "-d", str(tree), "-i", str(APP / "patches/furnace-wasm.patch")], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(fm_audio.sha256_bytes((tree / "LICENSE.GPLv2").read_bytes()), self.up["license_sha256"])
            # the places that make a thread: the patch changes the log file's start only; the others are not called by the wrapper
            sites = set()
            for path in (tree / "src").rglob("*.cpp"):
                if re.search(r"new std::thread\(|=std::thread\(", path.read_text(encoding="utf-8", errors="replace")):
                    sites.add(path.relative_to(tree).as_posix())
            self.assertEqual({s for s in sites if not s.startswith(("src/gui/", "src/engine/export/"))}, THREAD_SITES)
            engine = (tree / "src/engine/engine.cpp").read_text(encoding="utf-8")
            self.assertEqual(len(re.findall(r"startLogFile\(", engine)), 1)
            self.assertIn("#ifndef __EMSCRIPTEN__\n  String logPath", engine)

    def test_what_is_built_is_the_headless_engine_with_exceptions_and_the_wrapper(self):
        build = (APP / "furnace/build.sh").read_text(encoding="utf-8")
        for text in ("-DBUILD_GUI=OFF", "-DUSE_SDL2=OFF", "-DUSE_RTMIDI=OFF", "-DWITH_PORTAUDIO=OFF", "-DWITH_OGG=OFF", "-DWITH_MPEG=OFF", "-DWITH_LOCALE=OFF",
                     '-fwasm-exceptions -frtti', "-sSTACK_SIZE=8388608", "-sMAXIMUM_MEMORY=536870912", "-sABORTING_MALLOC=0", "furnace.mjs", "src/main.cpp.o", "src/cli/cli.cpp.o"):
            self.assertIn(text, build)
        for pair in SUBMODULES.items():
            self.assertIn(f"{pair[0]}:{pair[1]}", build)
        # the native tests build the same sources with the same options
        native = (TESTS / "native/build.sh").read_text(encoding="utf-8")
        for text in ("-DBUILD_GUI=OFF", "-DUSE_SNDFILE=ON", "furnace-wasm.patch", "ym2414-lle:YM2414-LLE"):
            self.assertIn(text, native)
            self.assertIn(text.split(":")[0] if ":" in text else text, build) if text != "-DUSE_SNDFILE=ON" else None

    def test_the_licence_facts_name_the_cores_and_claim_no_permission(self):
        ja, en = "\n".join(self.up["provenance"]["ja"]), "\n".join(self.up["provenance"]["en"])
        for text in ("GPL", "tildearrow", "Nuked-OPLL", "ymfm", "LGPL", "MIT", "Unlicense", "ASIO", "libsndfile-modified"):
            self.assertIn(text, en)
        for word in ("許諾します", "許可されています", "with the permission of", "is licensed to RAG-System"):
            self.assertNotIn(word, ja + en)
        for line in self.up["provenance"]["ja"] + self.up["provenance"]["en"]:
            self.assertLessEqual(len(line), 1400)

    def test_the_notices_in_the_repository_are_what_engines_json_makes(self):
        text, doc = fm_audio.render_notices(self.data)
        self.assertEqual((APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"), text)
        self.assertEqual((APP / "notices.json").read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))


class WrapperGuards(unittest.TestCase):
    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def test_the_api_is_what_the_tests_of_the_wasm_and_the_page_expect(self):
        names = set(api_functions(self.source))
        listed = set(re.findall(r"'(fmfur_\w+)'", (TESTS / "furnace-engine.test.mjs").read_text(encoding="utf-8").split("const EXPORTS = [")[1].split("];")[0]))
        self.assertEqual(names, listed)
        page = (PAGE / "furCore.ts").read_text(encoding="utf-8")
        for name in names:
            if name in ("fmfur_version", "fmfur_format"):
                continue
            self.assertIn(f"_{name}", page, name)

    def test_every_call_that_takes_a_pointer_checks_it_is_in_the_pool(self):
        for name, params in api_functions(self.source).items():
            if "*" not in params or name == "fmfur_free":
                continue
            start = self.source.index(f" {name}(")
            body = self.source[start:self.source.index("\n}\n", start)]
            # a call that hands over to its `_impl` (inside a try) is held to the impl's body
            impl = re.search(r"return (\w+_impl)\(", body)
            if impl:
                body = self.source[self.source.index(f" {impl.group(1)}("):][:self.source[self.source.index(f" {impl.group(1)}("):].index("\n}\n")]
            self.assertIn("in_pool(", body, f"{name} takes a pointer and does not check it")

    def test_the_load_refuses_other_formats_before_the_engine_sees_them_and_a_refusal_leaves_no_song(self):
        start = self.source.index("static int load_impl(")
        body = self.source[start:self.source.index("\n}\n", start)]
        api = self.source[self.source.index("API int fmfur_load("):]
        self.assertIn("catch (...)", api[:api.index("\n}\n")])
        order = [body.index(text) for text in ("release();", "len == 0 || len > SONG_MAX", "in_pool(data, len)", "kind_of(data, len)", "eng.load(copy")]
        self.assertEqual(order, sorted(order))
        self.assertIn("DIV_FUR_MAGIC", self.source)
        self.assertIn("DIV_DMF_MAGIC", self.source)

    def test_the_limits_are_in_the_source(self):
        for text in ("SAMPLE_RATE = 44100", "POOL_SLOTS = 8", "SONG_MAX = 8 * 1024 * 1024", "RENDER_MAX = 8192", "SKIP_MAX = 5 * SAMPLE_RATE", "VOICE_MAX = 64",
                     "MAX_PLAY_MS = 30 * 60 * 1000", "LOOPS_MAX = 255", "eng.setAudio(DIV_AUDIO_DUMMY)"):
            self.assertIn(text, self.source)
        self.assertIn("static_assert(STATE_WORDS == 16 + 512", self.source)

    def test_the_state_layout_of_the_page_is_the_wrappers(self):
        page = (PAGE / "furState.ts").read_text(encoding="utf-8")
        keys = re.findall(r"'(\w+)'", re.search(r"FUR_LAYOUT_KEYS = \[(.*?)\] as const", page, re.S).group(1))
        values = re.search(r"static const int values\[\] = \{(.*?)\};", self.source, re.S).group(1)
        self.assertEqual(len(keys), len([v for v in re.split(r"[,\s]+", values) if v]))
        header = re.search(r"H_VERSION, (.*?),\n  HEADER_WORDS", self.source, re.S).group(1)
        order = ["H_VERSION"] + [w.strip() for w in header.split(",")]
        page_header = dict(re.findall(r"(\w+): (\d+)", re.search(r"FUR_HEADER = \{(.*?)\} as const", page, re.S).group(1)))
        camel = {"H_FLAGS": "flags", "H_LOOP_CNT": "loopCount", "H_FRAMES_LO": "framesLo", "H_FRAMES_HI": "framesHi", "H_TRACK": "track", "H_TRACK_COUNT": "trackCount", "H_VOICES": "voices",
                 "H_FORMAT": "format", "H_MASK": "mask", "H_END_FRAMES": "endFrames", "H_KNOWN": "known", "H_LOOPS": "loops", "H_MASK_HI": "maskHi"}
        for index, word in enumerate(order):
            if word in camel:
                self.assertEqual(int(page_header[camel[word]]), index, word)


@unittest.skipUnless(WASM.exists(), "the Furnace engine is not built (scripts/fm-audio/build.sh furnace)")
class Built(unittest.TestCase):
    def test_the_wasm_passes_its_own_tests(self):
        result = subprocess.run(["node", "--test", str(TESTS / "furnace-engine.test.mjs")], capture_output=True, text=True, timeout=1200)
        self.assertEqual(result.returncode, 0, result.stdout[-3000:] + result.stderr[-3000:])
