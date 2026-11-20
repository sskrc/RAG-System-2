"""The MDX engine of fm-audio (apps/fm-audio/mdx, fm-music-viewer-f6-2026-11-15.md): what engines.json says of it (mdxmini's driver and Nuked-OPM, a patch,
the licenses of both as they were found, and that mdxmini's own YM2151 emulator is not built, not read and not named in a header the engine includes),
the statement of where mdxmini comes from (facts, and what could not be confirmed, with no permission claimed), the wrapper checks every pointer it is
given, the patch applies to the pinned tarball, the native build of the engine makes the sound of the library's driver and mixer (byte for byte) and of
Nuked-OPM itself, and the WASM that was built passes its own tests (scripts/fm-audio/mdx-test).

    python3 -I -m unittest discover -s scripts/tests
"""
import hashlib
import importlib.util
import json
import os
import re
import shutil
import signal
import struct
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


fm_audio = load("fm_audio_for_mdx", ROOT / "scripts/fm-audio/fm_audio.py")
APP = ROOT / "apps/fm-audio"
MDX = APP / "mdx"
WRAPPER = MDX / "wrapper.c"
PATCH = APP / "patches/mdxmini-safety.patch"
TEST = ROOT / "scripts/fm-audio/mdx-test"
NATIVE_BUILD = TEST / "native/build.sh"
MDX_WASM = fm_audio.BUNDLE / "engines/mdx/mdx.wasm"
GOLDEN = TEST / "golden-mdx.json"
SAMPLE_RATE = 62500


def has(problems, text):
    return any(text in problem for problem in problems)


def cached_tarball(name):
    found = sorted((APP / ".cache/upstream").glob(f"{name}-*.tar.gz"))
    return found[0] if found else None


class Engine(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.engine = next(e for e in self.data["engines"] if e["id"] == "mdx")
        self.mdxmini = self.data["upstreams"]["mdxmini"]
        self.nuked = self.data["upstreams"]["nuked-opm"]

    def test_it_holds_mdxmini_and_nuked_opm_and_has_its_own_wasm_and_no_shared_directory(self):
        self.assertEqual(self.engine["upstreams"], ["mdxmini", "nuked-opm"])
        self.assertEqual(self.engine["license_expression"], "GPL-2.0-only AND LGPL-2.1-or-later")
        self.assertEqual(self.engine["wasm"], "mdx.wasm")
        self.assertEqual(self.engine["outputs"], ["mdx.mjs", "mdx.wasm"])
        self.assertEqual(self.engine["assets"], [])
        self.assertNotIn("shared_dirs", self.engine, "the engine shares nothing with the engines of 98fmplayer: its files are its own directory")
        self.assertEqual(self.data["upstreams"]["mdxmini"]["repo"], "https://github.com/mistydemeo/mdxmini")
        self.assertEqual(self.nuked["repo"], "https://github.com/nukeykt/Nuked-OPM")

    def test_the_licenses_are_the_texts_of_the_pinned_tarballs_and_the_copyright_lines_are_the_ones_in_the_sources(self):
        self.assertEqual(self.mdxmini["license"], "GPL-2.0-only")
        self.assertEqual(self.nuked["license"], "LGPL-2.1-or-later")
        for up, title in ((self.mdxmini, r"GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991"), (self.nuked, r"GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2.1, February 1999")):
            text = (APP / up["license_path"]).read_text(encoding="utf-8")
            self.assertRegex(text, title)
            self.assertEqual(hashlib.sha256((APP / up["license_path"]).read_bytes()).hexdigest(), up["license_sha256"])
            # the holders are in the sources, not in the license text: the row says so, and says them as they are written there
            self.assertIs(up["copyright_in_license"], False)
        self.assertIn("Daisuke Nagano", self.mdxmini["copyright"])
        # the emulator whose terms could not be found is not in the engine: its author is not named as a holder of what is in it
        self.assertNotIn("Burczynski", self.mdxmini["copyright"])
        self.assertEqual(self.nuked["copyright"], "Copyright (C) 2020, 2026 Nuke.YKT")

    def test_the_copyright_line_of_a_row_that_does_not_say_it_is_elsewhere_must_be_in_the_license_text(self):
        data = json.loads(json.dumps(self.data))
        del data["upstreams"]["nuked-opm"]["copyright_in_license"]
        self.assertTrue(has(fm_audio.check_engines(data), "ライセンス文に著作権表示の行がありません"))
        data = json.loads(json.dumps(self.data))
        data["upstreams"]["nuked-opm"]["copyright_in_license"] = "false"
        self.assertTrue(has(fm_audio.check_engines(data), "copyright_in_license は true か false です"))
        self.assertEqual(fm_audio.check_engines(self.data), [])

    def test_what_is_built_is_mdxminis_driver_and_mixer_and_ours_and_not_mdxminis_ym2151_emulator(self):
        build = (MDX / "build.sh").read_text(encoding="utf-8")
        for name in ("mdxfile.c", "mdxmini.c", "mdxmml_ym2151.c", "mdx2151.c", "pcm8.c", "pdxfile.c"):
            self.assertIn(f'"$mdx/{name}"', build)
        for name in ("wrapper.c", "opm_glue.c", "opm_nuked.c"):
            self.assertIn(f'"$here/{name}"', build)
        self.assertIn('"$nuked/opm.c"', build)
        # the emulator of mdxmini is not compiled (no line names the file but the comments that say it is left out), and no call is renamed for it
        code = "\n".join(line for line in build.splitlines() if not line.lstrip().startswith("#"))
        self.assertNotRegex(code, r"(?<![A-Za-z_0-9])ym2151\.c")
        self.assertNotIn("mame_", code)
        for left_out in ("sdlplay", "nlg.c", "mdxmini.txt"):
            self.assertNotIn(left_out, code)
        self.assertIn("-o \"$OUT/mdx.mjs\"", build)

    def test_no_file_of_the_engine_names_the_header_of_mdxminis_ym2151_emulator_and_the_patch_does_not_touch_the_emulator(self):
        for path in list(MDX.glob("*.c")) + list(MDX.glob("*.h")):
            text = path.read_text(encoding="utf-8")
            self.assertNotRegex(text, r'#\s*include\s*[<"]ym2151\.h[>"]', path.name)
        patch = PATCH.read_text(encoding="utf-8")
        self.assertNotRegex(patch, r"^\+\+\+ b/src/ym2151\.[ch]", "the patch leaves the emulator as the upstream has it")
        # the two files that included the emulator's header include the engine's instead
        self.assertEqual(len(re.findall(r'^-#include "ym2151\.h"', patch, re.M)), 2)
        self.assertEqual(len(re.findall(r'^\+#include "opm_glue\.h"', patch, re.M)), 2)
        glue = (MDX / "opm_glue.h").read_text(encoding="utf-8")
        for call in ("YM2151Init", "YM2151Shutdown", "YM2151ResetChip", "YM2151UpdateOne", "YM2151WriteReg"):
            self.assertIn(call, glue)

    def test_the_engine_has_one_core_and_no_call_to_choose_one(self):
        source = WRAPPER.read_text(encoding="utf-8")
        for gone in ("set_core", "fm98_mdx_core", "OPM_CORE", "opm_select_core", "opm_set_out_mask"):
            self.assertNotIn(gone, source)

    def test_the_patch_is_pinned_and_touches_only_mdxminis_sources(self):
        self.assertEqual([p["path"] for p in self.mdxmini["patches"]], ["patches/mdxmini-safety.patch"])
        self.assertEqual(hashlib.sha256(PATCH.read_bytes()).hexdigest(), self.mdxmini["patches"][0]["sha256"])
        self.assertEqual(self.nuked["patches"], [])
        files = re.findall(r"^\+\+\+ b/(\S+)", PATCH.read_text(encoding="utf-8"), re.M)
        self.assertEqual(files, sorted(files))
        self.assertTrue(files and all(f.startswith("src/") for f in files), files)

    def test_the_pinned_tarball_takes_the_patch_and_the_reference_patch_when_it_is_here(self):
        tar = cached_tarball("mdxmini")
        if tar is None or not shutil.which("patch"):
            self.skipTest("the tarball is not in the cache (scripts/fm-audio/fm_audio.py fetch)")
        with tempfile.TemporaryDirectory() as tmp:
            for name, patch in (("safe", PATCH), ("reference", TEST / "reference-mixer.patch")):
                dest = Path(tmp) / name
                dest.mkdir()
                with tarfile.open(tar) as archive:
                    archive.extractall(dest, filter="data")
                top = next(dest.iterdir())
                done = subprocess.run(["patch", "-p1", "--dry-run", "-d", str(top), "-i", str(patch)], capture_output=True, text=True)
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertNotIn("fuzz", done.stdout, "the patch applies without offsets or fuzz")


class Provenance(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()
        self.row = self.data["upstreams"]["mdxmini"]["provenance"]

    def test_the_facts_are_in_japanese_and_english_the_same_number_of_sentences(self):
        self.assertTrue(fm_audio.provenance_ok(self.row))
        self.assertEqual(len(self.row["ja"]), len(self.row["en"]))

    def test_it_says_where_the_licenses_come_from_what_was_not_confirmed_and_claims_no_permission(self):
        en = " ".join(self.row["en"])
        for fact in ("COPYING", "mdxmini.txt", "GPL-2", "Daisuke Nagano", "BouKiCHi", "Misty De Meo", "milk.K", "K.MAEKAWA", "Missy.M", "Jarek Burczynski",
                     "ported from MAME", "could not be confirmed", "does not use it", "not built", "without src/ym2151.c", "claims no permission", "have not been contacted"):
            self.assertIn(fact, en)
        self.assertIn("The distribution terms of MXDRV itself are not stated", en)
        self.assertIn("has no license text", en)
        ja = " ".join(self.row["ja"])
        for fact in ("COPYING", "GPL-2", "Jarek Burczynski", "確かめられなかった", "使いません", "src/ym2151.c を除いた", "許諾を主張するものではありません", "連絡していません"):
            self.assertIn(fact, ja)

    def test_it_is_about_the_mdx_engine_and_only_that_engine(self):
        self.assertEqual(self.data["upstreams"]["mdxmini"]["provenance_engines"], ["mdx"])
        text, doc = fm_audio.render_notices(self.data, ids={"mdx"})
        self.assertIn("provenance", doc["upstreams"]["mdxmini"])
        self.assertIn("Jarek Burczynski", text)
        self.assertNotIn("provenance", doc["upstreams"]["nuked-opm"])

    def test_the_notices_carry_both_licenses_and_the_modification_and_the_ones_in_the_repository_are_current(self):
        text, doc = fm_audio.render_notices(self.data, ids={"mdx"})
        self.assertIn("GNU GENERAL PUBLIC LICENSE", text)
        self.assertIn("GNU LESSER GENERAL PUBLIC LICENSE", text)
        self.assertEqual(doc["upstreams"]["mdxmini"]["modified"], True)
        self.assertEqual(doc["upstreams"]["mdxmini"]["patches"], ["patches/mdxmini-safety.patch"])
        self.assertEqual(doc["upstreams"]["nuked-opm"]["modified"], False)
        self.assertEqual(doc["engines"][0]["license_expression"], "GPL-2.0-only AND LGPL-2.1-or-later")
        repo_text, repo_doc = fm_audio.render_notices(self.data)
        self.assertEqual((APP / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8"), repo_text)
        self.assertEqual(json.loads((APP / "notices.json").read_text(encoding="utf-8")), repo_doc)


class WrapperGuards(unittest.TestCase):
    def setUp(self):
        self.source = WRAPPER.read_text(encoding="utf-8")

    def body(self, name):
        start = self.source.index(f"API int {name}(") if f"API int {name}(" in self.source else self.source.index(f"API void {name}(")
        return self.source[start:self.source.index("\n}\n", start)]

    def test_every_call_that_takes_a_pointer_checks_it_is_in_the_pool(self):
        for name in ("fm98_mdx_load", "fm98_mdx_pcm_name", "fm98_mdx_load_pcm", "fm98_mdx_render", "fm98_mdx_measure", "fm98_mdx_text", "fm98_mdx_tone", "fm98_mdx_state"):
            self.assertIn("in_pool(", self.body(name), name)

    def test_a_check_taken_out_of_a_call_is_found_by_this_test(self):
        for name in ("fm98_mdx_render", "fm98_mdx_state", "fm98_mdx_measure"):
            self.assertIn("in_pool(", self.body(name))
            self.assertNotIn("in_pool(", self.body(name).replace("in_pool(", "(void)("))

    def test_the_sizes_the_format_and_the_limits_allow_are_in_the_source(self):
        for text in ("FM98_SAMPLE_RATE = NOPM_RATE", "FM98_POOL_SLOTS = 8", "FM98_POOL_BUFFER_MAX = 8 * 1024 * 1024", "FM98_POOL_TOTAL_MAX = 16 * 1024 * 1024",
                     "FM98_SONG_MAX = 1024 * 1024", "FM98_PDX_MAX = MDX_PDX_MAX_BYTES", "FM98_RENDER_MAX_FRAMES = 16384", "FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5",
                     "FM98_MEASURE_MAX_TICKS = 0xfffff", "FM98_WORK_BASE = 65536", "FM98_WORK_PER_FRAME = 32", "FM98_WORK_CHUNK = 1024", "FM98_MEASURE_WORK_MAX = 4 * 1024 * 1024"):
            self.assertIn(text, self.source)
        self.assertIn("#define NOPM_RATE 62500", (MDX / "opm_nuked.h").read_text(encoding="utf-8"))

    def test_a_song_is_checked_before_anything_is_dropped_that_the_caller_made_a_mistake_about_and_a_refusal_leaves_no_song(self):
        body = self.body("fm98_mdx_load")
        order = [body.index(text) for text in ("in_pool(data, len)", "fm98_mdx_unload();", "len < FM98_SONG_MIN || len > FM98_SONG_MAX", "mdx_open_memory(&g.mdx, data")]
        self.assertEqual(order, sorted(order))
        self.assertIn("memset(&g, 0, sizeof(g));\n    return FM98_ERR_FORMAT;", body)

    def test_the_patch_counts_the_commands_and_the_wrapper_reads_the_count_and_the_measure_gives_it_back(self):
        self.assertGreaterEqual(self.source.count("mdx_event_total"), 5)
        measure = self.body("fm98_mdx_measure")
        self.assertIn("const uint32_t total_before = mdx_event_total;", measure)
        self.assertIn("mdx_event_total = total_before;", measure)

    def test_the_pdx_is_only_taken_before_sound_is_made_and_a_refused_one_leaves_the_one_there_is(self):
        body = self.body("fm98_mdx_load_pcm")
        self.assertIn("if (!g.loaded || g.frames) return FM98_ERR_STATE;", body)
        patch = PATCH.read_text(encoding="utf-8")
        # the new PDX is parsed first and the old one dropped when it is there
        order = [patch.index(text) for text in ("PDX_DATA *pdx = mdx_open_pdx(", "if (!pdx)", "mdx_parse_mml_set_pdx( data->songdata, pdx );", "mdx_close_pdx( data->pdx );")]
        self.assertEqual(order, sorted(order))

    def test_the_measure_runs_a_silent_copy_of_the_driver_and_the_play_is_not_touched(self):
        body = self.body("fm98_mdx_measure")
        self.assertIn("mdx_open_memory(&m, g.song, (int)g.song_len, 1)", body)
        self.assertNotIn("g.mdx", body)

    def test_the_state_words_are_what_the_layout_says(self):
        self.assertIn('_Static_assert(STATE_WORDS == 16 + 16 * 16 + 44 * 8, "the layout of the state is part of the API (fm98_layout)");', self.source)
        self.assertIn('_Static_assert(TONE_WORDS == 3 + 4 * TONE_SLOT_FIELDS + 1, "a tone record");', self.source)


def native_tools_available():
    return bool(shutil.which("gcc") and shutil.which("node") and shutil.which("patch") and cached_tarball("mdxmini") and cached_tarball("nuked-opm"))


@unittest.skipUnless(native_tools_available(), "gcc, node, patch or the tarballs of mdxmini and Nuked-OPM are not here (scripts/fm-audio/fm_audio.py fetch mdx)")
class Native(unittest.TestCase):
    """The engine built natively from its own source and the pinned upstreams, against what the upstreams make themselves."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix="fm-audio-mdx-native."))
        for what in ("harness", "reference", "opm-tool"):
            done = subprocess.run([str(NATIVE_BUILD), what, str(cls.tmp / what)], capture_output=True, text=True)
            if done.returncode != 0:
                raise AssertionError(f"building {what}: {done.stdout}{done.stderr}")
        songs = cls.tmp / "songs"
        subprocess.run(["node", str(TEST / "write-songs.mjs"), str(songs)], check=True)
        cls.songs = songs
        cls.golden = json.loads(GOLDEN.read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def run_tool(self, *args):
        done = subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=300)
        self.assertEqual(done.returncode, 0, f"{args}: {done.stdout}{done.stderr}")

    def sha(self, path):
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()

    FRAMES = {"fm-ends": SAMPLE_RATE * 5 // 2, "pcm8-mode": SAMPLE_RATE * 5 // 2, "fm-loops": SAMPLE_RATE * 4, "fm-effects": SAMPLE_RATE * 4, "pcm-basic": SAMPLE_RATE * 4}

    def test_the_drivers_and_mixer_as_pinned_with_the_engines_chip_make_the_hashes_the_wasm_is_tested_with_byte_for_byte(self):
        for name, frames in self.FRAMES.items():
            with self.subTest(song=name):
                out = self.tmp / f"ref-{name}.raw"
                self.run_tool(self.tmp / "reference", self.songs / f"{name}.mdx", frames, out)
                self.assertEqual(self.sha(out), self.golden[f"{name}-pcm"])

    def test_the_patched_driver_behind_the_wrapper_makes_the_same_bytes_in_blocks_of_any_size(self):
        for name, frames in self.FRAMES.items():
            for block in (4096, 1000, 16384):
                with self.subTest(song=name, block=block):
                    out = self.tmp / f"h-{name}.raw"
                    self.run_tool(self.tmp / "harness", "pcm", "--song", self.songs / f"{name}.mdx", "--pdx", self.songs / "pcmtest.pdx", "--frames", frames, "--out", out, "--block", block)
                    self.assertEqual(self.sha(out), self.golden[f"{name}-pcm"])

    def test_the_chip_behind_the_wrapper_is_nuked_opm_fed_the_same_writes(self):
        frames = SAMPLE_RATE * 3
        out = self.tmp / "chip.raw"
        self.run_tool(self.tmp / "harness", "trace", "--song", self.songs / "fm-effects.mdx", "--frames", frames, "--out", out)
        chip = self.tmp / "chip.only.raw"
        self.run_tool(self.tmp / "opm-tool", "nuked", f"{out}.trace", frames, chip)
        # what the library's mixer does to the chip's samples when no PCM sounds: 750/1024 (C integer division), clamped
        samples = struct.unpack(f"<{frames * 2}h", chip.read_bytes())
        scaled = []
        for value in samples:
            n = value * 750
            n = n // 1024 if n >= 0 else -((-n) // 1024)
            scaled.append(max(-32768, min(32767, n)))
        self.assertEqual(struct.unpack(f"<{frames * 2}h", out.read_bytes()), tuple(scaled))
        self.assertGreater(max(abs(v) for v in scaled), 500)

    def test_a_short_fuzz_of_songs_and_pdx_files_under_the_sanitizers_finds_nothing(self):
        if os.environ.get("FM_AUDIO_SKIP_NATIVE_FUZZ"):
            self.skipTest("FM_AUDIO_SKIP_NATIVE_FUZZ")
        harness = self.tmp / "harness-asan"
        done = subprocess.run([str(NATIVE_BUILD), "harness", str(harness), "-fsanitize=address,undefined", "-fno-sanitize=shift-base", "-g", "-O1", "-fno-omit-frame-pointer"],
                              capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        env = {**os.environ, "UBSAN_OPTIONS": "halt_on_error=1:print_stacktrace=1", "ASAN_OPTIONS": "detect_leaks=1"}
        songs = ",".join(str(self.songs / f"{n}.mdx") for n in self.FRAMES)
        for args in (["--seed", "7", "--count", "60", "--structured", "100"], ["--seed", "8", "--count", "40", "--structured", "40", "--seeds", songs]):
            proc = subprocess.Popen([str(harness), "fuzz", *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env, start_new_session=True)
            try:
                out, err = proc.communicate(timeout=600)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.communicate()
                self.fail("the fuzz made no answer in 600 s")
            self.assertEqual(proc.returncode, 0, out[-2000:] + err[-4000:])
            self.assertRegex(out, r"cases \d+ loaded [1-9]")


@unittest.skipUnless(MDX_WASM.exists() and shutil.which("node"), "the MDX engine is not built (scripts/fm-audio/build.sh) or node is missing")
class Wasm(unittest.TestCase):
    def test_the_tests_of_the_wasm_pass(self):
        # A test that hangs must not outlive this one: the whole process group goes.
        proc = subprocess.Popen(["node", "--test", str(TEST / "mdx-engine.test.mjs")], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
        try:
            out, err = proc.communicate(timeout=600)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            self.fail("mdx-engine.test.mjs: no answer in 600 s (the process group was killed)")
        self.assertEqual(proc.returncode, 0, out[-4000:] + err[-2000:])
        self.assertRegex(out, r"# fail 0")


if __name__ == "__main__":
    unittest.main()
