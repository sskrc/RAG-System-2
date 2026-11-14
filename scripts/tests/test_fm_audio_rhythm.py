"""The rhythm sound of the FM music viewer (apps/fm-audio/rhythm, fm-music-viewer-f4-2026-11-14.md): six drums
of our own, made by a script that uses nothing but the standard library, written as the image of the
YM2608's rhythm ROM (ADPCM-A, 8192 bytes) and released under CC0.

What is held here: the script makes the same bytes every time; the image has the layout the chip emulator
(libopna) reads and decodes back to the waveforms that were meant; the script has no way of taking a byte
from anywhere (a real ROM cannot get in); engines.json, the notices, the bundle and the source bundle say what the
image is, and fail when a row or a file is wrong.

    python3 -I -m unittest discover -s scripts/tests
    FM_RHYTHM_SYNTH=<a changed copy of synth.py> python3 -I -m unittest scripts/tests/test_fm_audio_rhythm.py
        (the mutation check: what a changed script breaks)
"""
import ast
import copy
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


sys.dont_write_bytecode = True  # no __pycache__ next to the script or in the directories of the repository


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module  # a dataclass looks its module up here
    spec.loader.exec_module(module)
    return module


APP = ROOT / "apps/fm-audio"
SYNTH_PATH = Path(os.environ.get("FM_RHYTHM_SYNTH") or APP / "rhythm/synth.py")
IMAGE_PATH = APP / "rhythm/ym2608-rhythm-cc0.bin"
synth = load("rhythm_synth", SYNTH_PATH)
fm_audio = load("fm_audio", ROOT / "scripts/fm-audio/fm_audio.py")

# The image, as it was made. A change of the sound is a change of this line, with a note in the record.
IMAGE_SHA256 = "75bbaec5aff714a1239541e6b50a73325ea391c4e69350bd936334c154ec8bfc"

# libopna's reading of the ROM (libopna/opnadrum.h of 98fmplayer): where each drum starts, and how many times
# its samples are repeated to reach 55467 Hz.
LIBOPNA_STARTS = {"bd": 0x0000, "sd": 0x01C0, "top": 0x0440, "hh": 0x1B80, "tom": 0x1D00, "rim": 0x1F80}
LIBOPNA_REPEAT = {"bd": 3, "sd": 3, "top": 3, "hh": 3, "tom": 6, "rim": 6}
DRUMS = ["bd", "sd", "top", "hh", "tom", "rim"]


def sha256(data):
    return hashlib.sha256(data).hexdigest()


_image = []


def image_made():
    """The image the script makes, made once for the tests that only read it (2 seconds a time)."""
    if not _image:
        _image.append(synth.build_image())
    return _image[0]


def snr_db(target, decoded):
    return synth.snr_db(target, decoded)


class Decoder(unittest.TestCase):
    """The ADPCM-A decoder of the script, against what the chip does (worked out by hand from the published
    algorithm: a 12-bit accumulator, a step table of 49, steps of -1 -1 -1 -1 +2 +5 +7 +9)."""

    def test_the_step_table_is_the_chips_forty_nine_steps(self):
        self.assertEqual(len(synth.STEPS), 49)
        self.assertEqual((synth.STEPS[0], synth.STEPS[1], synth.STEPS[48]), (16, 17, 1552))
        self.assertEqual(list(synth.STEP_INC), [-1, -1, -1, -1, 2, 5, 7, 9])
        self.assertTrue(all(b > a for a, b in zip(synth.STEPS, synth.STEPS[1:])))

    def test_hand_worked_nibbles(self):
        # Step 0 is 16. Nibble 0: (1*16)>>3 = +2, and the step stays (0-1 is held at 0).
        self.assertEqual(synth.decode_nibbles([0, 0, 0]), [2, 4, 6])
        # Nibble 8 is -2 the same way.
        self.assertEqual(synth.decode_nibbles([8, 8]), [-2, -4])
        # Nibble 7 at step 0: (15*16)>>3 = 30, and the step goes 0 -> 9 (STEPS[9] = 37).
        # Nibble 7 again: (15*37)>>3 = 69 (555>>3), so 30+69 = 99; the step goes 9 -> 18 (STEPS[18] = 88).
        self.assertEqual(synth.decode_nibbles([7, 7, 7]), [30, 99, 99 + (15 * 88 >> 3)])
        # Nibble 15 is -30 from the same state.
        self.assertEqual(synth.decode_nibbles([15]), [-30])

    def test_the_accumulator_is_twelve_bits_and_wraps_the_way_the_chip_does(self):
        # Drive it up with 7s: the sum passes 2047 and comes back as a negative number.
        out = synth.decode_nibbles([7] * 12)
        self.assertTrue(all(-2048 <= v <= 2047 for v in out))
        self.assertTrue(any(b < a for a, b in zip(out, out[1:])), "a wrap to the negative side")

    def test_the_step_is_held_between_0_and_48(self):
        steps = synth.walk_steps([7] * 30 + [0] * 80)
        self.assertEqual(max(steps), 48)
        self.assertEqual(min(steps), 0)

    def test_the_two_nibbles_of_a_byte_are_the_high_one_first(self):
        self.assertEqual(synth.unpack_nibbles(bytes([0x12, 0xF0])), [1, 2, 15, 0])
        self.assertEqual(synth.pack_nibbles([1, 2, 15, 0]), bytes([0x12, 0xF0]))


class Sine(unittest.TestCase):
    def test_the_integer_sine_follows_the_sine_to_a_few_ten_thousandths(self):
        import math

        worst = 0
        for i in range(0, 1 << 16, 7):
            phase = i << 16
            worst = max(worst, abs(synth.sin_q14(phase) / 16384 - math.sin(2 * math.pi * i / (1 << 16))))
        self.assertLess(worst, 0.0006)
        self.assertEqual(synth.sin_q14(0), 0)
        self.assertEqual(synth.sin_q14(1 << 30), 16384)
        self.assertEqual(synth.sin_q14(3 << 30), -16384)


class Encoder(unittest.TestCase):
    def test_a_sine_comes_back_close(self):
        target = [synth.sin_q14(i * 1_000_000 * 4) * 1500 >> 14 for i in range(1200)]
        decoded = synth.decode_nibbles(synth.encode_nibbles(target))
        self.assertGreater(snr_db(target, decoded), 24)

    def test_silence_comes_back_as_silence(self):
        decoded = synth.decode_nibbles(synth.encode_nibbles([0] * 400))
        # the chip's smallest step is 2: the first sample cannot be 0, and then it settles to a flutter of one
        self.assertLessEqual(max(abs(v) for v in decoded[:4]), 12)
        self.assertLessEqual(max(abs(v) for v in decoded[4:]), 2)
        self.assertLess(sum(v * v for v in decoded) / len(decoded), 4)

    def test_a_signal_at_the_edge_does_not_wrap(self):
        target = [2047 if (i // 40) % 2 == 0 else -2048 for i in range(400)]
        decoded = synth.decode_nibbles(synth.encode_nibbles(target))
        self.assertLess(max(abs(a - b) for a, b in zip(target, decoded)), 2048 + 100, "no jump across the wrap")
        self.assertGreater(snr_db(target, decoded), 8)

    def test_the_encoding_is_the_same_every_time(self):
        target = [(i * 37) % 800 - 400 for i in range(500)]
        self.assertEqual(synth.encode_nibbles(target), synth.encode_nibbles(target))


class Image(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = image_made()
        cls.targets = synth.drum_targets()

    def test_it_is_8192_bytes_and_the_six_drums_tile_it_without_a_gap(self):
        self.assertEqual(len(self.image), 8192)
        self.assertEqual(synth.ROM_SIZE, 8192)
        regions = synth.REGIONS
        self.assertEqual([r.name for r in regions], DRUMS)
        self.assertEqual({r.name: r.start for r in regions}, LIBOPNA_STARTS)
        self.assertEqual(regions[0].start, 0)
        for a, b in zip(regions, regions[1:]):
            self.assertEqual(a.end, b.start)
        self.assertEqual(regions[-1].end, 8192)

    def test_the_repeats_are_the_ones_libopna_plays_each_drum_with(self):
        self.assertEqual({r.name: r.repeat for r in synth.REGIONS}, LIBOPNA_REPEAT)
        self.assertEqual({r.name: r.rate for r in synth.REGIONS}, {n: 55467 // k for n, k in LIBOPNA_REPEAT.items()})

    def test_each_drum_has_all_the_nibbles_of_its_region_and_ends_quiet(self):
        for r in synth.REGIONS:
            nibbles = synth.unpack_nibbles(self.image[r.start:r.end])
            self.assertEqual(len(nibbles), (r.end - r.start) * 2, r.name)
            self.assertEqual(len(self.targets[r.name]), len(nibbles), r.name)
            decoded = synth.decode_nibbles(nibbles)
            # libopna stops one byte (two nibbles) short of the end: the last sounds it plays are these
            self.assertLessEqual(max(abs(v) for v in decoded[-16:]), 24, r.name)

    def test_every_drum_has_a_body_and_stays_inside_twelve_bits(self):
        floors = {"bd": 1000, "sd": 900, "top": 800, "hh": 600, "tom": 1000, "rim": 900}
        for r in synth.REGIONS:
            decoded = synth.decode_nibbles(synth.unpack_nibbles(self.image[r.start:r.end]))
            peak = max(abs(v) for v in decoded)
            self.assertGreaterEqual(peak, floors[r.name], r.name)
            self.assertLessEqual(peak, 2047, r.name)

    def test_the_drums_come_back_from_the_encoding_close_to_what_was_made(self):
        floors = {"bd": 18, "sd": 14, "top": 8, "hh": 6, "tom": 20, "rim": 12}  # dB; the noisy ones are hard for 4 bits
        for r in synth.REGIONS:
            decoded = synth.decode_nibbles(synth.unpack_nibbles(self.image[r.start:r.end]))
            self.assertGreater(snr_db(self.targets[r.name], decoded), floors[r.name], r.name)

    def test_the_drums_differ_from_each_other_in_the_way_their_names_say(self):
        # The centre of the spectrum, from zero crossings and energy: a bass drum is low, a hi-hat is high.
        centre = {r.name: synth.zero_crossing_hz(synth.decode_nibbles(synth.unpack_nibbles(self.image[r.start:r.end])), r.rate) for r in synth.REGIONS}
        self.assertLess(centre["bd"], 300)
        self.assertLess(centre["bd"], centre["sd"])
        self.assertGreater(centre["hh"], 2500)
        self.assertGreater(centre["top"], centre["sd"])
        self.assertLess(centre["tom"], centre["sd"])

    def test_the_cymbal_rings_and_the_snare_and_the_hat_die_away(self):
        # Each drum is made by its own recipe, in its own region: the recipes cannot be swapped without this showing.
        def decoded(name):
            r = next(r for r in synth.REGIONS if r.name == name)
            return synth.decode_nibbles(synth.unpack_nibbles(self.image[r.start:r.end])), r.rate

        top, rate = decoded("top")
        self.assertGreaterEqual(max(abs(v) for v in top[int(0.3 * rate):int(0.5 * rate)]), 80)
        sd, _ = decoded("sd")
        self.assertLessEqual(max(abs(v) for v in sd[int(len(sd) * 0.7):]), 150)
        self.assertGreaterEqual(max(abs(v) for v in sd[:200]), 900)
        hh, _ = decoded("hh")
        self.assertLessEqual(max(abs(v) for v in hh[int(len(hh) * 0.7):]), 40)

    def test_the_encoder_keeps_more_than_one_state(self):
        # A search of one state (greedy) is worse on the snare by more than a decibel; the default is a beam.
        self.assertGreaterEqual(synth.BEAM, 8)
        target = self.targets["sd"]
        wide = synth.snr_db(target, synth.decode_nibbles(synth.encode_nibbles(target)))
        greedy = synth.snr_db(target, synth.decode_nibbles(synth.encode_nibbles(target, beam=1)))
        self.assertGreater(wide, greedy + 0.8)

    def test_the_lengths_are_the_regions_the_chip_has_room_for(self):
        # BD 48 ms, SD 69 ms, TOP 644 ms, HH 41 ms, TOM 138 ms, RIM 28 ms (the nibbles at the rates above)
        ms = {r.name: len(self.targets[r.name]) * 1000 / r.rate for r in synth.REGIONS}
        for name, want in {"bd": 48, "sd": 69, "top": 644, "hh": 41, "tom": 138, "rim": 28}.items():
            self.assertAlmostEqual(ms[name], want, delta=2, msg=name)


class Determinism(unittest.TestCase):
    def test_the_same_script_makes_the_same_bytes(self):
        self.assertEqual(synth.build_image(), synth.build_image())

    def test_the_bytes_are_the_ones_pinned(self):
        self.assertEqual(sha256(image_made()), IMAGE_SHA256)

    def test_the_file_in_the_repository_is_what_the_script_makes(self):
        self.assertEqual(IMAGE_PATH.read_bytes(), image_made())

    def test_a_run_in_a_clean_process_writes_the_same_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out.bin"
            result = subprocess.run(["python3", "-I", str(SYNTH_PATH), "--out", str(out)], capture_output=True, text=True, timeout=300)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(sha256(out.read_bytes()), IMAGE_SHA256)

    def test_the_noise_comes_from_a_seed_that_is_written_down(self):
        self.assertEqual(synth.NOISE_SEED, 0x2545F491)
        a, b = synth.Noise(synth.NOISE_SEED), synth.Noise(synth.NOISE_SEED)
        self.assertEqual([a.next() for _ in range(64)], [b.next() for _ in range(64)])
        c = synth.Noise(synth.NOISE_SEED + 1)
        self.assertNotEqual([synth.Noise(synth.NOISE_SEED).next() for _ in range(8)], [c.next() for _ in range(8)])


def skipped(reason):
    """A skip that is seen: the comparison with libopna is the test that ties the script's decoder to the engine's, so a run
    that leaves it out says so on stderr, not only in the verbose list."""
    print(f"SKIPPED the comparison with libopna (AgainstLibopna): {reason}", file=sys.stderr)
    raise unittest.SkipTest(reason)


class AgainstLibopna(unittest.TestCase):
    """The decoder of the script, and the image, against libopna's own decoder, compiled from the pinned tarball
    of 98fmplayer (a test of the test: the way the script reads the ROM is the way the engine reads it)."""

    @classmethod
    def setUpClass(cls):
        if not shutil.which("gcc"):
            skipped("gcc is not here")
        data = fm_audio.load_engines()
        up = data["upstreams"]["98fmplayer"]
        tarball = fm_audio.CACHE / fm_audio.tarball_name("98fmplayer", up)
        if not tarball.exists():
            skipped("the tarball of 98fmplayer is not in the cache (scripts/fm-audio/fm_audio.py fetch)")
        cls.tmp = tempfile.mkdtemp(prefix="rhythm-libopna.")
        with tarfile.open(tarball) as tar:
            for member in tar.getmembers():
                if member.name.endswith(("libopna/opnadrum.c", "libopna/opnadrum.h")):
                    member.name = Path(member.name).name
                    tar.extract(member, cls.tmp, filter="data")
        (Path(cls.tmp) / "dump.c").write_text(
            '#include <stdio.h>\n#include <stdlib.h>\n#include "opnadrum.h"\n'
            "int main(int argc, char **argv) {\n"
            "  static unsigned char rom[0x2000]; static struct opna_drum d;\n"
            "  FILE *f = fopen(argv[1], \"rb\"); if (!f || fread(rom, 1, sizeof rom, f) != sizeof rom) return 2; fclose(f);\n"
            "  opna_drum_reset(&d); opna_drum_set_rom(&d, rom);\n"
            "  for (int i = 0; i < 6; i++) { printf(\"%u\", d.drums[i].len);\n"
            "    for (unsigned k = 0; k < d.drums[i].len; k++) printf(\" %d\", d.drums[i].data[k]); printf(\"\\n\"); }\n"
            "  return 0; }\n"
        )
        build = subprocess.run(["gcc", "-O1", "-std=gnu11", "-o", "dump", "dump.c", "opnadrum.c"], cwd=cls.tmp, capture_output=True, text=True)
        if build.returncode:
            skipped("libopna did not compile: " + build.stderr[-300:])

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def libopna_says(self, image):
        path = Path(self.tmp) / "rom.bin"
        path.write_bytes(image)
        out = subprocess.run([str(Path(self.tmp) / "dump"), str(path)], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0)
        return [[int(x) for x in line.split()] for line in out.stdout.strip().split("\n")]

    def test_libopna_decodes_the_image_to_what_the_script_decodes(self):
        image = image_made()
        rows = self.libopna_says(image)
        for row, r in zip(rows, synth.REGIONS):
            nibbles = synth.unpack_nibbles(image[r.start:r.end])[:-2]  # libopna leaves the last byte of a region unread
            mine = [v << 4 for v in synth.decode_nibbles(nibbles) for _ in range(r.repeat)]
            self.assertEqual(row[0], len(mine), r.name)
            self.assertEqual(row[1:], mine, r.name)

    def test_the_decoder_agrees_with_libopna_on_noise_too(self):
        # 8192 bytes that are not a drum at all: every nibble, every step, the wrap
        import random

        rng = random.Random(7)
        image = bytes(rng.randrange(256) for _ in range(8192))
        rows = self.libopna_says(image)
        for row, r in zip(rows, synth.REGIONS):
            nibbles = synth.unpack_nibbles(image[r.start:r.end])[:-2]
            mine = [v << 4 for v in synth.decode_nibbles(nibbles) for _ in range(r.repeat)]
            self.assertEqual(row[1:], mine, r.name)


class NothingGetsIn(unittest.TestCase):
    """The script cannot take a byte from outside (so no real ROM can be in the image), and neither the script
    nor the image names or holds the real ROM."""

    ALLOWED_IMPORTS = {"argparse", "hashlib", "math", "sys", "dataclasses", "pathlib", "__future__"}
    FORBIDDEN_CALLS = {"open", "exec", "eval", "compile", "__import__", "input"}
    FORBIDDEN_ATTRIBUTES = {"read_bytes", "read_text", "read", "read1", "readinto", "readline", "readlines", "open", "urlopen", "system", "popen", "run",
                            "Popen", "fromfile", "fromhex", "listdir", "walk", "glob", "rglob", "iterdir", "stdin", "buffer"}
    FORBIDDEN_NAMES = {"__file__", "__builtins__", "__loader__", "__spec__", "globals", "vars", "getattr"}
    LONGEST_STRING = 64  # a longer string constant (the docstrings apart) could hold bytes: a hex dump, a base64 body

    def setUp(self):
        self.source = SYNTH_PATH.read_text(encoding="utf-8")
        self.tree = ast.parse(self.source)

    def test_it_imports_the_standard_library_only_and_nothing_that_reads_the_world(self):
        names = set()
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Import):
                names |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                names.add((node.module or "").split(".")[0])
        self.assertLessEqual(names, self.ALLOWED_IMPORTS)

    def test_it_never_opens_reads_runs_or_evaluates_anything(self):
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    self.assertNotIn(node.func.id, self.FORBIDDEN_CALLS, ast.dump(node)[:80])
                if isinstance(node.func, ast.Attribute):
                    self.assertNotIn(node.func.attr, self.FORBIDDEN_ATTRIBUTES, ast.dump(node)[:80])

    def test_it_names_nothing_that_reaches_the_world_by_a_name_or_an_attribute(self):
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Name):
                self.assertNotIn(node.id, self.FORBIDDEN_NAMES, f"line {node.lineno}")
            if isinstance(node, ast.Attribute):
                self.assertNotIn(node.attr, self.FORBIDDEN_ATTRIBUTES, f"line {node.lineno}")

    def test_it_holds_no_long_string_that_could_be_data(self):
        docstrings = set()
        for node in ast.walk(self.tree):
            if isinstance(node, (ast.Module, ast.FunctionDef, ast.ClassDef)) and node.body and isinstance(node.body[0], ast.Expr):
                value = node.body[0].value
                if isinstance(value, ast.Constant) and isinstance(value.value, str):
                    docstrings.add(id(value))
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings:
                self.assertLessEqual(len(node.value), self.LONGEST_STRING, f"line {node.lineno}: a string of {len(node.value)} characters")

    def test_it_writes_only_the_file_it_is_told_to_and_that_is_all_it_does_with_files(self):
        writes = [n for n in ast.walk(self.tree) if isinstance(n, ast.Attribute) and n.attr in ("write_bytes", "write_text")]
        self.assertEqual(len(writes), 1)

    def test_it_holds_no_long_run_of_bytes_that_could_be_a_ROM(self):
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, (bytes, bytearray)):
                self.assertLess(len(node.value), 8, "a bytes literal")
            if isinstance(node, (ast.List, ast.Tuple)) and len(node.elts) > 64 and all(isinstance(e, ast.Constant) and isinstance(e.value, int) for e in node.elts):
                self.fail(f"a table of {len(node.elts)} numbers (line {node.lineno})")

    def test_neither_the_script_nor_the_image_names_the_real_rom(self):
        for blob in (self.source.encode(), IMAGE_PATH.read_bytes()):
            self.assertNotIn(b"ym2608_adpcm_rom", blob)
            self.assertNotIn(b"ym2608_adpcm_rom.bin", blob)

    def test_it_says_it_is_cc0_and_that_nothing_of_the_real_ROM_went_in(self):
        head = self.source[:3000]
        self.assertIn("CC0", head)
        self.assertIn("public domain", head)
        self.assertIn("CC0-1.0", head)

    def test_the_image_is_not_the_test_ROM_of_the_engine_tests_nor_a_blank_one(self):
        image = image_made()
        self.assertGreater(len(set(image)), 100)
        test_rom = bytes(0x7F if (i & 16) else 0xF7 for i in range(8192))
        self.assertNotEqual(image, test_rom)


def engines_row():
    return next(row for row in fm_audio.load_engines().get("samples", []) if row["id"] == "rhythm-rom")


class EnginesJson(unittest.TestCase):
    def setUp(self):
        self.data = fm_audio.load_engines()

    def test_the_real_engines_json_holds_the_guards_with_the_row(self):
        self.assertEqual(fm_audio.check_engines(self.data), [])
        self.assertEqual([row["id"] for row in self.data["samples"]], ["rhythm-rom"])

    def test_the_row_says_what_the_image_is(self):
        row = engines_row()
        self.assertEqual(row["license"], "CC0-1.0")
        self.assertEqual(row["sha256"], IMAGE_SHA256)
        self.assertEqual(row["sha256"], sha256(IMAGE_PATH.read_bytes()))
        self.assertEqual(row["size"], 8192)
        self.assertEqual(row["generator_sha256"], sha256(SYNTH_PATH.read_bytes()) if "FM_RHYTHM_SYNTH" not in os.environ else row["generator_sha256"])
        self.assertEqual(row["bundle_path"], "samples/ym2608-rhythm-cc0.bin")
        license_text = (APP / row["license_path"]).read_text(encoding="utf-8")
        self.assertIn("CC0 1.0 Universal", license_text)
        self.assertEqual(sha256((APP / row["license_path"]).read_bytes()), row["license_sha256"])
        for used_by in row["used_by"]:
            self.assertIn(used_by, {e["id"] for e in self.data["engines"]})

    def mutated(self, change):
        data = copy.deepcopy(self.data)
        change(data)
        return fm_audio.check_engines(data)

    def has(self, problems, text):
        return any(text in p for p in problems)

    def test_an_image_that_changed_by_a_byte_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(sha256="1" * 64)), "sha256"))

    def test_a_script_that_changed_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(generator_sha256="2" * 64)), "generator"))

    def test_a_size_that_is_not_the_roms_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(size=8191)), "size"))

    def test_a_license_that_is_not_cc0_or_is_one_the_viewer_does_not_take_in_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(license="CC-BY-NC-4.0")), "license"))

    def test_a_license_text_that_changed_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(license_sha256="3" * 64)), "license"))

    def test_a_row_without_the_files_it_names_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(path="rhythm/none.bin")), "path"))
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(generator="rhythm/none.py")), "generator"))

    def test_a_path_that_leaves_the_directory_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(path="../engines.json")), "path"))
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(bundle_path="../x.bin")), "bundle_path"))

    def test_an_engine_that_is_not_there_is_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"][0].update(used_by=["nothing"])), "used_by"))

    def test_two_rows_of_one_id_or_one_file_are_refused(self):
        self.assertTrue(self.has(self.mutated(lambda d: d["samples"].append(copy.deepcopy(d["samples"][0]))), "id"))


class Notices(unittest.TestCase):
    def test_the_notice_names_the_image_its_license_and_how_it_was_made(self):
        data = fm_audio.load_engines()
        text, doc = fm_audio.render_notices(data)
        row = engines_row()
        self.assertIn(row["title"], text)
        self.assertIn("CC0-1.0", text)
        self.assertIn("CC0 1.0 Universal", text)
        self.assertIn(row["generator"], text)
        self.assertIn(row["sha256"], text)
        self.assertEqual([s["id"] for s in doc["samples"]], ["rhythm-rom"])
        self.assertEqual(doc["samples"][0]["license"], "CC0-1.0")
        self.assertEqual(doc["samples"][0]["license_text"], "licenses/CC0-1.0-rhythm-rom.txt")

    def test_the_notices_in_the_repository_are_the_ones_engines_json_makes(self):
        text, doc = fm_audio.render_notices(fm_audio.load_engines())
        self.assertEqual(fm_audio.NOTICES_TXT.read_text(encoding="utf-8"), text)
        self.assertEqual(fm_audio.NOTICES_JSON.read_text(encoding="utf-8"), fm_audio.notices_json_text(doc))

    def test_the_part_of_the_notice_about_pmd_is_not_touched_by_the_new_section(self):
        # The new section sits after the upstreams and before the runtime parts; the upstream sections stay as they were.
        text, _ = fm_audio.render_notices(fm_audio.load_engines())
        self.assertLess(text.index("98fmplayer\n"), text.index("リズム音源の代替サンプル"))
        self.assertLess(text.index("リズム音源の代替サンプル"), text.index("Emscripten 4.0.10 の実行時の部品\n"))


def fixture_class():
    return load("test_fm_audio_for_rhythm", ROOT / "scripts/tests/test_fm_audio.py").Fixture


class Bundle(unittest.TestCase):
    """The tool puts the image in the bundle and in the source bundle, and the checks see it go missing or change."""

    def setUp(self):
        self.fx = self.make(engines=1)

    def make(self, engines, used_by="fake-engine"):
        fx = fixture_class()(self, engines=engines)
        apps = fx.apps
        (apps / "rhythm").mkdir()
        shutil.copyfile(SYNTH_PATH, apps / "rhythm/synth.py")
        shutil.copyfile(IMAGE_PATH, apps / "rhythm/ym2608-rhythm-cc0.bin")
        license_row = engines_row()
        shutil.copyfile(APP / license_row["license_path"], apps / "licenses/CC0-1.0-rhythm-rom.txt")
        row = copy.deepcopy(license_row)
        row["generator_sha256"] = sha256((apps / "rhythm/synth.py").read_bytes())
        row["used_by"] = [used_by]
        fx.data["samples"] = [row]
        fx.write_engines()
        fx.assemble()
        return fx

    def problems(self, data=None):
        return self.fx.problems(data)

    def has(self, problems, text):
        return any(text in p for p in problems)

    def test_the_fixture_is_clean_and_holds_the_image_where_the_row_says(self):
        self.assertEqual(fm_audio.check_engines(self.fx.data, self.fx.apps), [])
        self.assertEqual(self.problems(), [])
        copy_in_bundle = self.fx.bundle / "samples/ym2608-rhythm-cc0.bin"
        self.assertEqual(copy_in_bundle.read_bytes(), IMAGE_PATH.read_bytes())
        self.assertTrue((self.fx.bundle / "licenses/CC0-1.0-rhythm-rom.txt").is_file())
        index = json.loads((self.fx.bundle / fm_audio.BUNDLE_INDEX).read_text())
        self.assertIn("samples/ym2608-rhythm-cc0.bin", index["files"])
        self.assertEqual(index["samples"][0]["sha256"], engines_row()["sha256"])

    def test_the_source_bundle_has_the_script_the_image_and_the_license(self):
        for rel in ("rhythm/synth.py", "rhythm/ym2608-rhythm-cc0.bin", "licenses/CC0-1.0-rhythm-rom.txt"):
            self.assertTrue((self.fx.source_apps / rel).is_file(), rel)

    def test_an_image_taken_out_of_the_bundle_is_found(self):
        (self.fx.bundle / "samples/ym2608-rhythm-cc0.bin").unlink()
        self.assertTrue(self.has(self.problems(), "samples/ym2608-rhythm-cc0.bin"))

    def test_an_image_that_changed_in_the_bundle_is_found_even_when_the_index_is_made_to_agree(self):
        path = self.fx.bundle / "samples/ym2608-rhythm-cc0.bin"
        data = bytearray(path.read_bytes())
        data[100] ^= 1
        path.write_bytes(bytes(data))
        index_path = self.fx.bundle / fm_audio.BUNDLE_INDEX
        index = json.loads(index_path.read_text())
        index["files"]["samples/ym2608-rhythm-cc0.bin"] = fm_audio.file_entry(path)
        index["samples"][0]["sha256"] = sha256(bytes(data))
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "engines.json"))

    def test_an_image_that_changed_in_the_bundle_is_found_when_only_the_file_list_of_the_index_agrees(self):
        # the index's own row for the sample still says what engines.json says; the file is another and the list of files was made to match it
        path = self.fx.bundle / "samples/ym2608-rhythm-cc0.bin"
        data = bytearray(path.read_bytes())
        data[200] ^= 1
        path.write_bytes(bytes(data))
        index_path = self.fx.bundle / fm_audio.BUNDLE_INDEX
        index = json.loads(index_path.read_text())
        index["files"]["samples/ym2608-rhythm-cc0.bin"] = fm_audio.file_entry(path)
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "束のサンプル samples/ym2608-rhythm-cc0.bin"))

    def test_a_sample_row_of_the_index_that_says_another_sha256_is_found(self):
        # the file and the list of files are right; the index's own row for the sample says something else
        index_path = self.fx.bundle / fm_audio.BUNDLE_INDEX
        index = json.loads(index_path.read_text())
        index["samples"][0]["sha256"] = "0" * 64
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "束の目録のサンプル samples/ym2608-rhythm-cc0.bin の sha256"))

    def test_a_license_text_changed_in_the_source_bundle_is_found_when_the_index_agrees(self):
        path = self.fx.source_apps / "licenses/CC0-1.0-rhythm-rom.txt"
        path.write_text(path.read_text() + "\nAn added line.\n")
        index_path = self.fx.sources / fm_audio.SOURCES_INDEX
        index = json.loads(index_path.read_text())
        index["files"]["apps/fm-audio/licenses/CC0-1.0-rhythm-rom.txt"] = fm_audio.file_entry(path)
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "ソースの束の licenses/CC0-1.0-rhythm-rom.txt"))

    def test_a_license_text_that_is_not_under_licenses_is_refused(self):
        # a file that exists and has the sha256 the row says, but is not in licenses/
        data = copy.deepcopy(self.fx.data)
        data["samples"][0]["license_path"] = "rhythm/synth.py"
        data["samples"][0]["license_sha256"] = sha256((self.fx.apps / "rhythm/synth.py").read_bytes())
        self.assertTrue(self.has(fm_audio.check_engines(data, self.fx.apps), "license_path のライセンス文がありません"))

    def test_a_path_that_reaches_outside_through_a_link_is_refused(self):
        # a link inside apps/fm-audio to a file outside it (with the same bytes, so that nothing else is wrong)
        outside = self.fx.dir / "outside.bin"
        outside.write_bytes(IMAGE_PATH.read_bytes())
        os.symlink(outside, self.fx.apps / "rhythm/escape.bin")
        data = copy.deepcopy(self.fx.data)
        data["samples"][0]["path"] = "rhythm/escape.bin"
        self.assertTrue(self.has(fm_audio.check_engines(data, self.fx.apps), "path のファイルがありません"))

    def test_a_license_text_taken_out_of_the_bundle_is_found(self):
        (self.fx.bundle / "licenses/CC0-1.0-rhythm-rom.txt").unlink()
        self.assertTrue(self.has(self.problems(), "CC0-1.0-rhythm-rom.txt"))

    def test_a_script_taken_out_of_the_source_bundle_is_found(self):
        (self.fx.source_apps / "rhythm/synth.py").unlink()
        self.assertTrue(self.has(self.problems(), "rhythm/synth.py"))

    def test_an_image_changed_in_the_source_bundle_is_found(self):
        path = self.fx.source_apps / "rhythm/ym2608-rhythm-cc0.bin"
        data = bytearray(path.read_bytes())
        data[5] ^= 1
        path.write_bytes(bytes(data))
        index_path = self.fx.sources / fm_audio.SOURCES_INDEX
        index = json.loads(index_path.read_text())
        index["files"]["apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin"] = fm_audio.file_entry(path)
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "rhythm/ym2608-rhythm-cc0.bin"))

    def test_a_bundle_with_a_sample_the_row_does_not_name_is_found(self):
        stray = self.fx.bundle / "samples/extra.bin"
        stray.write_bytes(b"x")
        index_path = self.fx.bundle / fm_audio.BUNDLE_INDEX
        index = json.loads(index_path.read_text())
        index["files"]["samples/extra.bin"] = fm_audio.file_entry(stray)
        index_path.write_text(json.dumps(index))
        self.assertTrue(self.has(self.problems(), "samples/extra.bin"))

    def test_a_partial_build_of_an_engine_that_does_not_use_the_image_leaves_it_out(self):
        # used_by names the engines the image goes with; a build of other engines does not carry it.
        fx = self.make(engines=2, used_by="second-engine")
        fx.assemble(ids=["fake-engine"])
        self.assertFalse((fx.bundle / "samples/ym2608-rhythm-cc0.bin").exists())
        self.assertEqual(fx.problems(only=["fake-engine"]), [])
        fx.assemble(ids=["second-engine"])
        self.assertTrue((fx.bundle / "samples/ym2608-rhythm-cc0.bin").exists())
        self.assertEqual(fx.problems(only=["second-engine"]), [])


class TheBuiltBundle(unittest.TestCase):
    @unittest.skipUnless((fm_audio.BUNDLE / fm_audio.BUNDLE_INDEX).exists(), "the bundle is not built (scripts/fm-audio/build.sh)")
    def test_the_bundle_carries_the_image_the_script_makes(self):
        path = fm_audio.BUNDLE / "samples/ym2608-rhythm-cc0.bin"
        self.assertEqual(path.read_bytes(), image_made())


if __name__ == "__main__":
    unittest.main()
