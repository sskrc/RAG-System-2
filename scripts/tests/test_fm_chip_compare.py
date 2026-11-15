"""The chip comparison of fm-audio (scripts/fm-audio/chip-compare, fm-music-viewer-f2e1-2026-11-14.md).

What is tested without a build: the trace format and its filters (the mute masks done to a trace), the scenes (the same
bytes every time, the same as the file of expected numbers says), the numbers (analyze.py, when NumPy is there).
What is tested when the two tools are built (`chipcompare.py prepare`, in $FM_CHIP_COMPARE_WORK or ~/.cache/fm-chip-compare): that
the driver on libopna-tool makes the PCM of the project's golden.json, that ymfm plays the rhythm ROM image as libopna
does, and that a few cases give the numbers of expected/summary.json. Without the tools those tests are skipped.
"""
import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
TOOL = ROOT / "scripts/fm-audio/chip-compare"
sys.path.insert(0, str(TOOL))

import rtrace  # noqa: E402
import scenes  # noqa: E402

spec = importlib.util.spec_from_file_location("chipcompare", TOOL / "chipcompare.py")
chipcompare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chipcompare)

try:
    import numpy as np
    import analyze
except ImportError:  # the tools of the numbers need NumPy and nothing else does
    np = None

EXPECTED = json.loads((TOOL / "expected/summary.json").read_text())
EXPECTED_NUKED = json.loads((TOOL / "expected/nuked-summary.json").read_text())
TOOLS_BUILT = all(p.exists() for p in (*chipcompare.tool_paths(), chipcompare.nuked_tool_path()))
SKIP_NUMPY = "NumPy is not installed: the numbers of analyze.py are not tested (apt install python3-numpy)"
SKIP_TOOLS = "the three tools are not built: python3 scripts/fm-audio/chip-compare/chipcompare.py prepare (gcc, g++, the pinned upstreams)"
# CI (`python3 -m unittest discover -s scripts/tests`) has neither NumPy nor the tools: say so, once, where the log shows it
if np is None or not TOOLS_BUILT:
    print("test_fm_chip_compare: " + "; ".join(x for x in (SKIP_NUMPY if np is None else "", SKIP_TOOLS if not TOOLS_BUILT else "") if x)
          + " -- those tests are SKIPPED, not passed (docs/fm-audio.md, 「手で流す」)", file=sys.stderr)


def small_trace() -> rtrace.Trace:
    t = rtrace.Trace(1000)
    for frame, reg, val in [
        (0, 0x22, 0x0B), (0, 0xB4, 0xF5), (0, 0x61, 0x9F), (0, 0x90, 0x08), (0, 0x07, 0x38), (0, 0x10, 0x03),
        (10, 0x28, 0xF0), (10, 0x28, 0xF1), (10, 0x28, 0xF4), (20, 0x108, 0x55), (30, 0x10, 0x82), (40, 0x27, 0x40),
    ]:
        t.add(frame, reg, val)
    return t


class TraceTests(unittest.TestCase):
    def test_roundtrip_and_hash(self):
        t = small_trace()
        t.comments["source"] = "x"
        again = rtrace.parse(t.text())
        self.assertEqual(again.records, t.records)
        self.assertEqual(again.frames, 1000)
        self.assertEqual(again.sha256(), t.sha256())
        self.assertEqual(t.text().splitlines()[0], "fm-rtrace 1")

    def test_a_trace_cannot_go_back_in_time(self):
        with self.assertRaises(ValueError):
            rtrace.parse("fm-rtrace 1\n# frames 10\n5 22 1\n4 22 1\n")
        with self.assertRaises(ValueError):
            rtrace.parse("not a trace\n")

    def test_parts(self):
        t = small_trace()
        self.assertEqual({r for _, r, _ in rtrace.keep_parts(t, {"ssg"}).records}, {0x07})
        self.assertEqual({r for _, r, _ in rtrace.keep_parts(t, {"rhythm"}).records}, {0x10})
        self.assertEqual({r for _, r, _ in rtrace.keep_parts(t, {"adpcm_b"}).records}, {0x108})
        fm = {r for _, r, _ in rtrace.keep_parts(t, {"fm"}).records}
        self.assertEqual(fm, {0x22, 0xB4, 0x61, 0x90, 0x28, 0x27})
        self.assertEqual(rtrace.part_of(0x110), "adpcm_b")
        self.assertEqual(rtrace.part_of(0x111), "fm")
        self.assertEqual(rtrace.part_of(0x0F), "ssg")
        self.assertEqual(rtrace.part_of(0x20), "fm")

    def test_one_fm_channel_alone(self):
        t = small_trace()
        # 0xf0 is channel 0 (0), 0xf1 channel 1, 0xf4 channel 3 (bit 2): with channel 1 left, the others lose their key-on bits
        solo = rtrace.only_fm_channel(t, 1)
        keys = [v for _, r, v in solo.records if r == 0x28]
        self.assertEqual(keys, [0x00, 0xF1, 0x04])
        self.assertEqual([v for _, r, v in solo.records if r != 0x28], [v for _, r, v in t.records if r != 0x28])
        self.assertIsNone(rtrace.fm_channel_of_keyon(0xF3))
        self.assertEqual(rtrace.fm_channel_of_keyon(0xF6), 5)

    def test_one_drum_alone(self):
        t = small_trace()
        only_sd = rtrace.only_rhythm(t, 0b10)
        self.assertEqual(only_sd.records, [(0, 0x10, 0x02), (30, 0x10, 0x82)])
        self.assertEqual(rtrace.only_rhythm(t, 0b100).records, [])

    def test_the_lfo_and_the_ssg_eg_taken_out(self):
        t = small_trace()
        nolfo = {(f, r): v for f, r, v in rtrace.strip_lfo(t).records}
        self.assertEqual(nolfo[(0, 0x22)], 0x00)
        self.assertEqual(nolfo[(0, 0xB4)], 0xC0)  # the pan is left, PMS and AMS are not
        self.assertEqual(nolfo[(0, 0x61)], 0x1F)  # the AM-enable bit
        self.assertEqual(nolfo[(0, 0x90)], 0x08)  # the SSG-EG is not the LFO's
        noeg = {(f, r): v for f, r, v in rtrace.strip_ssg_eg(t).records}
        self.assertEqual(noeg[(0, 0x90)], 0x00)
        self.assertEqual(noeg[(0, 0x22)], 0x0B)

    def test_features(self):
        f = rtrace.features(small_trace())
        self.assertEqual(f["lfo_on_writes"], 1)
        self.assertEqual(f["pms_nonzero_writes"], 1)
        self.assertEqual(f["ams_nonzero_writes"], 1)
        self.assertEqual(f["am_enable_writes"], 1)
        self.assertEqual(f["ssg_eg_nonzero_writes"], 1)
        self.assertEqual(f["fm_keyon"], 3)
        self.assertEqual(f["fm_keyon_with_lfo_on"], 3)
        self.assertEqual(f["ch3_special_writes"], 1)
        self.assertEqual(f["rhythm_keyon"], 1)  # 0x82 is a dump, not a key-on
        self.assertEqual(f["adpcm_b_data_writes"], 1)


class SceneTests(unittest.TestCase):
    def test_every_scene_is_the_same_bytes_every_time_and_the_expected_ones(self):
        for name, build in scenes.SCENES.items():
            a, b = build(), build()
            a.trace.records.sort(key=lambda r: r[0])
            b.trace.records.sort(key=lambda r: r[0])
            self.assertEqual(a.trace.sha256(), b.trace.sha256(), name)
            self.assertEqual(a.trace.sha256(), EXPECTED["cases"][name]["trace_sha256"], f"{name} is not the scene the expected numbers are of")
            self.assertEqual(a.trace.frames, EXPECTED["cases"][name]["frames"], name)

    def test_the_segments_follow_one_another_and_the_writes_stay_inside(self):
        for name, build in scenes.SCENES.items():
            sc = build()
            end = 0
            for label, s, e in sc.segments:
                self.assertEqual(s, end, f"{name}/{label}")
                self.assertGreater(e, s)
                end = e
            self.assertEqual(end, sc.trace.frames, name)
            self.assertTrue(all(0 <= t < sc.trace.frames for t, _, _ in sc.trace.records), name)
            # time never goes back in a scene (the order the writes were made in is the order of the frames), but the
            # runner sorts anyway: what must hold is that sorting does not change the order within a frame
            ordered = sorted(sc.trace.records, key=lambda r: r[0])
            self.assertEqual([t for t, _, _ in ordered], sorted(t for t, _, _ in sc.trace.records))

    def test_the_scenes_ask_for_what_they_say(self):
        f = rtrace.features(scenes.fm_lfo().trace)
        self.assertGreater(f["lfo_on_writes"], 0)
        self.assertGreater(f["pms_nonzero_writes"], 0)
        self.assertGreater(f["ams_nonzero_writes"], 0)
        self.assertGreater(f["am_enable_writes"], 0)
        f = rtrace.features(scenes.fm_ssgeg().trace)
        self.assertGreater(f["ssg_eg_nonzero_writes"], 0)
        f = rtrace.features(scenes.fm_ch3().trace)
        self.assertEqual(f["ch3_special_writes"], 1)
        self.assertEqual(rtrace.features(scenes.rhythm().trace)["rhythm_keyon"], 19)  # 6 drums, 5 levels, 5 total levels, 2 pans, all at once
        # the stripped scene has none of it
        stripped = rtrace.features(rtrace.strip_lfo(scenes.fm_lfo().trace))
        self.assertNotIn("lfo_on_writes", stripped)
        self.assertNotIn("pms_nonzero_writes", stripped)
        self.assertNotIn("am_enable_writes", stripped)

    def test_channel_register_offsets(self):
        sc = scenes.Scene()
        scenes.set_op(sc, 4, 2, ml=3, tl=5)  # channel 5 (second bank, channel 1), operator 2 (+8)
        regs = {r for _, r, _ in sc.trace.records}
        self.assertIn(0x100 + 0x30 + 8 + 1, regs)
        self.assertIn(0x100 + 0x40 + 8 + 1, regs)
        self.assertEqual(scenes.keyon_val(4), 0xF5)
        self.assertEqual(scenes.keyon_val(2, 0), 0x02)


@unittest.skipIf(np is None, SKIP_NUMPY)
class AnalyzeTests(unittest.TestCase):
    def tone(self, n=60000, freq=440.0, amp=8000.0, delay=0, gain=1.0):
        t = np.arange(n + 64)
        x = amp * gain * np.sin(2 * np.pi * freq * (t - delay) / analyze.RATE) * np.exp(-t / 30000.0)
        x = x[64:64 + n].round().astype(np.int16)
        return np.stack([x, x], axis=1)

    def test_the_same_signal_agrees_and_a_louder_one_says_so(self):
        a = self.tone()
        c = analyze.compare(a, a.copy())
        self.assertEqual(c["level_db"], 0.0)
        self.assertGreater(c["corr0"], 0.9999)
        self.assertEqual(c["lag"], 0)
        self.assertEqual(c["band_rms_db"], 0.0)
        c = analyze.compare(a, self.tone(gain=2.0))
        self.assertAlmostEqual(c["level_db"], 6.02, places=1)
        self.assertGreater(c["corr_lag"], 0.9999)

    def test_a_late_signal_has_its_lag_and_the_blocks_find_it(self):
        a, b = self.tone(), self.tone(delay=5)
        c = analyze.compare(a, b)
        self.assertEqual(abs(c["lag"]), 5)
        self.assertGreater(c["blk_corr_med"], 0.999)
        self.assertEqual(abs(c["blk_lag_med"]), 5)

    def test_silence_is_said_and_the_dc_is_not_level(self):
        a = self.tone()
        silent = np.zeros_like(a)
        c = analyze.compare(a, silent)
        self.assertTrue(c["silent_b"])
        self.assertNotIn("corr0", c)
        both = analyze.compare(silent, silent)
        self.assertTrue(both["silent_a"] and both["silent_b"])
        shifted = (a.astype(np.int32) + 3000).astype(np.int16)  # a positive-only signal, like ymfm's SSG
        c = analyze.compare(a, shifted)
        self.assertAlmostEqual(c["level_db"], 0.0, places=1)
        self.assertAlmostEqual(c["dc_b"] - c["dc_a"], 3000.0, delta=1)

    def test_a_segment_is_the_frames_of_it(self):
        a = np.concatenate([self.tone(30000), self.tone(30000, gain=0.5)])
        loud, quiet = analyze.compare(a, a, (0, 30000)), analyze.compare(a, a, (30000, 60000))
        self.assertAlmostEqual(loud["rms_a"] / quiet["rms_a"], 2.0, places=1)

    def test_the_spectrum_finds_the_pitch_and_the_envelope_the_attack(self):
        c = analyze.compare(self.tone(freq=1000.0), self.tone(freq=1000.0))
        self.assertTrue(all(abs(f - 1000.0) < 20 for f in c["peaks_a"][:1] or [1000.0]))
        self.assertLess(abs(c["centroid_a"] - 1000.0), 60)
        self.assertEqual(c["peaks_match"], len(c["peaks_a"]))
        self.assertEqual(c["t90_a"], 0.0)


@unittest.skipIf(np is None, SKIP_NUMPY)
class AnalyzeMetricTests(unittest.TestCase):
    """Every number of analyze.compare against what it is for a signal whose answer is known."""

    N = 60000

    def sine(self, freq=1000.0, amp=8000.0, n=None, env=None):
        n = n or self.N
        t = np.arange(n)
        x = amp * np.sin(2 * np.pi * freq * t / analyze.RATE)
        if env is not None:
            x = x * env(t / analyze.RATE)
        x = x.round().astype(np.int16)
        return np.stack([x, x], axis=1)

    def test_stereo_balance(self):
        a = self.sine()
        b = a.copy()
        b[:, 1] //= 2
        c = analyze.compare(b, a)
        self.assertAlmostEqual(c["lr_db_a"], 6.02, delta=0.02)
        self.assertEqual(c["lr_db_b"], 0.0)

    def test_the_centroid_and_the_peak_of_a_sine(self):
        c = analyze.compare(self.sine(1000.0), self.sine(1000.0))
        self.assertAlmostEqual(c["centroid_a"], 1000.0, delta=40)
        self.assertEqual(c["peak_a"], 8000)
        self.assertAlmostEqual(c["peaks_a"][0], 1000.0, delta=15)
        c = analyze.compare(self.sine(1000.0), self.sine(3000.0))
        self.assertAlmostEqual(c["centroid_b"], 3000.0, delta=100)
        self.assertEqual(c["peaks_match"], 0)

    def test_bands_say_the_level_in_every_band(self):
        a = self.sine(1000.0) + self.sine(4000.0, 3000.0)
        b = (a.astype(np.int32) * 2).astype(np.int16)
        c = analyze.compare(a, b)
        self.assertAlmostEqual(c["band_rms_db"], 6.02, delta=0.05)
        self.assertAlmostEqual(c["band_max_db"], 6.02, delta=0.05)

    def test_envelope(self):
        a = self.sine(env=lambda t: np.exp(-t / 0.2))
        b = (a.astype(np.int32) * 2).astype(np.int16)
        c = analyze.compare(a, b)
        self.assertAlmostEqual(c["env_db"], 6.02, delta=0.05)
        self.assertGreater(c["env_corr"], 0.9999)
        # 10% of the peak after tau ln 10 = 0.4605 s (the envelope is in 10 ms hops)
        self.assertAlmostEqual(c["decay_ms_a"], 460.0, delta=20)
        self.assertEqual(c["t90_a"], 0.0)

    def test_attack(self):
        a = self.sine(n=90000, env=lambda t: np.minimum(1.0, t / 0.5))
        c = analyze.compare(a, a)
        self.assertAlmostEqual(c["t90_a"], 450.0, delta=25)  # 90% of a ramp that takes 0.5 s
        self.assertIsNone(c["decay_ms_a"])  # it never falls

    def test_the_residual_of_a_noisy_copy_and_of_a_scaled_one(self):
        rng = np.random.default_rng(1)
        a = self.sine(500.0, 10000.0)
        noise = rng.normal(0, 100.0, a.shape[0]).round().astype(np.int32)  # -40 dB of a (RMS 7071 against 100)
        b = np.stack([np.clip(a[:, 0] + noise, -32768, 32767), np.clip(a[:, 1] + noise, -32768, 32767)], axis=1).astype(np.int16)
        c = analyze.compare(a, b)
        self.assertAlmostEqual(c["blk_resid_db_med"], -37.0, delta=3)
        self.assertAlmostEqual(c["resid_db"], -37.0, delta=3)
        half = analyze.compare(a, (a // 2).astype(np.int16))
        self.assertLess(half["resid_db"], -40)
        self.assertAlmostEqual(half["level_db"], -6.02, delta=0.02)

    def test_the_worst_tenth_of_the_blocks(self):
        a = self.sine(500.0, 10000.0)
        b = a.copy()
        rng = np.random.default_rng(2)
        b[40000:50000] = rng.integers(-8000, 8000, (10000, 2))  # one sixth of the signal is not the signal
        c = analyze.compare(a, b)
        self.assertGreater(c["blk_corr_med"], 0.999)
        self.assertLess(c["blk_corr_p10"], 0.5)

    def test_a_band_is_a_third_of_an_octave_wide(self):
        # the bands of the comparison: centres 100 * 2^(k/3), each from c / 2^(1/6) to c * 2^(1/6): a power at 1100 Hz is in
        # the band of 1008 Hz (898-1131 Hz) and in no other; at 890 Hz in the band of 800 Hz (713-898)
        power = np.zeros(analyze.FFT // 2 + 1)
        for hz, centre in ((1100.0, 1008.0), (890.0, 800.0)):
            p = power.copy()
            p[round(hz * analyze.FFT / analyze.RATE)] = 1.0
            centres, bands = analyze._bands(p)
            hit = [c for c, b in zip(centres, bands) if b > 0]
            self.assertEqual(len(hit), 1)
            self.assertAlmostEqual(hit[0], centre, delta=1.0)

    def test_quiet_blocks_do_not_count_for_the_correlation(self):
        rng = np.random.default_rng(3)
        a = np.zeros((60000, 2), np.int16)
        a[:30000] = self.sine(500.0, 10000.0, 30000)
        b = a.copy()
        a[30000:] = rng.integers(-3, 4, (30000, 2))
        b[30000:] = rng.integers(-3, 4, (30000, 2))
        c = analyze.compare(a, b)
        self.assertGreater(c["blk_corr_p10"], 0.99)  # the second half is 70 dB down and is not a signal to follow

    def test_silence_and_equal_levels(self):
        a = self.sine()
        self.assertEqual(analyze.compare(a, a)["level_db"], 0.0)
        c = analyze.compare(a, np.zeros_like(a))
        self.assertIsNone(c["level_db"])
        self.assertEqual(c["peak_b"], 0)


class ComparisonLogicTests(unittest.TestCase):
    def test_closeness_counts_the_nearer_core_and_ties(self):
        a = {"x": {"level_db": 3.0, "blk_corr_med": 0.99, "env_corr": 0.5, "env_db": 5.0, "band_rms_db": 1.0, "blk_resid_db_med": -20.0},
             "y": {"level_db": -0.05, "blk_corr_med": 0.9990, "env_corr": 0.9, "env_db": 0.2, "band_rms_db": 0.5, "blk_resid_db_med": -30.0}}
        b = {"x": {"level_db": 0.0, "blk_corr_med": 0.999, "env_corr": 0.99, "env_db": 0.1, "band_rms_db": 0.4, "blk_resid_db_med": -40.0},
             "y": {"level_db": 0.0, "blk_corr_med": 0.9995, "env_corr": 0.9, "env_db": 0.25, "band_rms_db": 0.4, "blk_resid_db_med": -30.5}}
        c = chipcompare.closeness(a, b)
        self.assertEqual(c["level_db"], {"libopna": 0, "ymfm": 1, "tie": 1})  # x: 3.0 against 0.0; y: 0.05 against 0.0 is a tie
        self.assertEqual(c["blk_corr_med"], {"libopna": 0, "ymfm": 1, "tie": 1})
        self.assertEqual(c["env_corr"], {"libopna": 0, "ymfm": 1, "tie": 1})
        self.assertEqual(c["env_db"], {"libopna": 0, "ymfm": 1, "tie": 1})
        self.assertEqual(c["band_rms_db"], {"libopna": 0, "ymfm": 1, "tie": 1})
        self.assertEqual(c["blk_resid_db_med"], {"libopna": 0, "ymfm": 1, "tie": 1})
        # a number a core lacks (a silent segment) counts for neither
        a["x"]["level_db"] = None
        self.assertEqual(chipcompare.closeness(a, b)["level_db"], {"libopna": 0, "ymfm": 0, "tie": 1})

    def test_the_tolerance_of_the_check(self):
        problems: list[str] = []
        chipcompare.diff("", {"a": {"corr": 0.9990, "level_db": 1.00, "peak_a": 100, "x_pcm_sha256": "aa"}},
                         {"a": {"corr": 0.9994, "level_db": 1.01, "peak_a": 100, "x_pcm_sha256": "aa"}}, problems)
        self.assertEqual(problems, [])
        chipcompare.diff("", {"corr": 0.9990}, {"corr": 0.9997}, problems)  # a correlation moves by 0.0007: a difference
        chipcompare.diff("", {"level_db": 1.00}, {"level_db": 1.02}, problems)
        chipcompare.diff("", {"peak_a": 100}, {"peak_a": 101}, problems)  # an integer is exact
        chipcompare.diff("", {"x_pcm_sha256": "aa"}, {"x_pcm_sha256": "bb"}, problems)
        self.assertEqual(len(problems), 4)
        again: list[str] = []
        chipcompare.diff("", {"x_pcm_sha256": "aa"}, {"x_pcm_sha256": "bb"}, again, metrics_only=True)
        self.assertEqual(again, [])

    def test_the_pinned_nuked_is_pinned(self):
        n = chipcompare.NUKED
        self.assertEqual(len(n["commit"]), 40)
        self.assertEqual(len(n["sha256"]), 64)
        self.assertEqual(len(n["license_sha256"]), 64)
        self.assertEqual(n["license"], "LGPL-2.1-or-later")
        self.assertIn(n["commit"], n["tarball_url"])
        self.assertEqual(EXPECTED_NUKED["meta"]["nuked_opn2"], n["commit"])


class AdpcmADecoderTests(unittest.TestCase):
    def test_the_decoder_of_the_selftest(self):
        # the first nibbles of a stream: 0x7 adds (7*2+1) * 16 >> 3 = 30, the step moves by +9
        out = chipcompare.adpcm_a_decode(bytes([0x70]))
        self.assertEqual(out[0], 30)
        self.assertEqual(len(out), 2)
        # a negative code takes away; the sum wraps at 12 bits like the chip's
        self.assertEqual(chipcompare.adpcm_a_decode(bytes([0xF0]))[0], -30)
        wrap = chipcompare.adpcm_a_decode(bytes([0x77] * 400))
        self.assertTrue(all(-2048 <= v < 2048 for v in wrap))


@unittest.skipUnless(TOOLS_BUILT and np is not None, SKIP_TOOLS if not TOOLS_BUILT else SKIP_NUMPY)
class ToolTests(unittest.TestCase):
    def test_the_selftest_passes(self):
        self.assertEqual(chipcompare.selftest(), 0)

    def test_cases_are_the_expected_numbers(self):
        # FM (ch3, pan, SSG-EG), the rhythm, the SSG (a scene and the driver's), ADPCM-B (past 64 KiB, and PMD's)
        for name in ("fm-ch3", "fm-pan", "fm-ssgeg", "rhythm", "ssg-tone", "pmd-ssg", "adpcm-b", "pmd-adpcm"):
            case = next(c for c in chipcompare.all_cases() if c.name == name)
            got = chipcompare.measure(case)
            problems: list[str] = []
            chipcompare.diff(name, EXPECTED["cases"][name], got, problems, metrics_only=True)
            self.assertEqual(problems, [], name)
            # the libopna side is integer arithmetic: its bytes are the same on every machine
            for key, run in EXPECTED["cases"][name]["runs"].items():
                self.assertEqual(got["runs"][key]["libopna_pcm_sha256"], run["libopna_pcm_sha256"], f"{name}/{key}")

    def test_adpcm_b_plays_from_past_64_kib_in_both_cores(self):
        case = next(c for c in chipcompare.all_cases() if c.name == "adpcm-b")
        segs = chipcompare.measure(case)["runs"]["all"]["segments"]
        for label in ("r0", "r1", "r2", "r3", "r1-repeat", "r2-delta2000", "r3-L", "r3-R"):
            w = segs[label]
            self.assertGreater(w["peak_a"], 1000, label)  # a core that reads the first 64 KiB only is silent from r1 on
            self.assertGreater(w["peak_b"], 1000, label)
            self.assertLess(abs(w["level_db"]), 0.2, label)
            self.assertGreater(w["blk_corr_med"], 0.999, label)

    def test_nuked_plays_the_second_bank_too(self):
        # channel 5 is in the second bank (registers 0x100 and up, ports 2 and 3 of the OPN2): the same note on it and on channel 2
        sc = scenes.Scene()
        sc.begin("ch5", 16384)
        sc.w(0x29, 0x83)  # the OPNA: 6 channels (ymfm leaves channels 4-6 out until bit 7 of 0x29 is set; PMD writes 0x83)
        scenes.sine_carrier(sc, 4, ml=1, tl=0, ar=31, dr=0, sr=0, sl=0, rr=15)
        scenes.set_freq(sc, 4, 4, 0x26A)
        scenes.note(sc, 4, 100, 12000)
        sc.end()
        sc.trace.records.sort(key=lambda r: r[0])
        a, b = chipcompare.render_both(sc.trace, "t-n5", False)
        n = chipcompare.render_nuked(sc.trace, "t-n5")
        import struct
        peak = lambda raw: max(abs(v) for v in struct.unpack(f"<{sc.trace.frames * 2}h", raw))
        self.assertGreater(peak(a), 2000)
        self.assertGreater(peak(b), 2000)
        self.assertLess(abs(peak(n) - peak(a)) / peak(a), 0.03)

    def test_nuked_takes_only_the_fm_registers_and_sounds_like_the_others(self):
        sc = scenes.fm_ch3()
        sc.trace.records.sort(key=lambda r: r[0])
        label, s, e = sc.segments[0]
        a, b = chipcompare.render_both(sc.trace, "t-n1", False)
        n = chipcompare.render_nuked(sc.trace, "t-n1")
        self.assertEqual(len(n), sc.trace.frames * 4)
        peak = lambda raw: max(abs(v) for v in __import__("struct").unpack(f"<{(e - s) * 2}h", raw[s * 4:e * 4]))
        self.assertLess(abs(peak(n) - peak(a)) / peak(a), 0.03)  # the gain makes a full-level sine the size of libopna's
        # a trace of SSG, rhythm and ADPCM-B writes only: Nuked has none of those, and is silent
        ssg = rtrace.keep_parts(scenes.ssg_tone().trace, {"ssg"})
        self.assertEqual(set(chipcompare.render_nuked(ssg, "t-n2")), {0})

    def test_the_lfo_is_heard_by_nuked_and_ymfm_and_not_by_libopna(self):
        sc = scenes.fm_lfo()
        sc.trace.records.sort(key=lambda r: r[0])
        label, s, e = next(x for x in sc.segments if x[0] == "ams3-f4")
        n1 = chipcompare.render_nuked(sc.trace, "t-nl")
        n0 = chipcompare.render_nuked(rtrace.strip_lfo(sc.trace), "t-nl0")
        self.assertNotEqual(n1[s * 4:e * 4], n0[s * 4:e * 4])
        import analyze as an
        c = an.compare(chipcompare.pcm_array(n0), chipcompare.pcm_array(n1), (s, e))
        self.assertLess(c["level_db"], -3.0)  # AMS 3 takes the mean level down by about 4.5 dB

    def test_the_three_way_numbers(self):
        for name in ("fm-ch3", "fm-pan", "fm-lfo"):
            case = next(c for c in chipcompare.nuked_cases() if c.name == name)
            got = chipcompare.measure_nuked(case)
            problems: list[str] = []
            chipcompare.diff(name, EXPECTED_NUKED["cases"][name], got, problems, metrics_only=True)
            self.assertEqual(problems, [], name)
        # and what they say: with the LFO on, ymfm is nearer to Nuked than libopna is, in the envelope and the level
        c = EXPECTED_NUKED["cases"]["fm-lfo"]["runs"]["all"]["closeness"]
        self.assertGreater(c["env_db"]["ymfm"], 30)
        self.assertEqual(c["env_db"]["libopna"], 0)

    def test_the_same_trace_makes_the_same_pcm_twice(self):
        trace = scenes.fm_ch3().trace
        trace.records.sort(key=lambda r: r[0])
        a1, b1 = chipcompare.render_both(trace, "t-twice", False)
        a2, b2 = chipcompare.render_both(trace, "t-twice", False)
        self.assertEqual((a1, b1), (a2, b2))
        self.assertEqual(len(a1), trace.frames * 4)
        self.assertEqual(len(b1), trace.frames * 4)

    def test_libopna_ignores_the_lfo_and_ymfm_does_not(self):
        sc = scenes.fm_lfo()
        sc.trace.records.sort(key=lambda r: r[0])
        label, s, e = next(x for x in sc.segments if x[0] == "ams3-f4")
        stripped = rtrace.strip_lfo(sc.trace)
        a, b = chipcompare.render_both(sc.trace, "t-lfo", False)
        a0, b0 = chipcompare.render_both(stripped, "t-lfo0", False)
        self.assertEqual(a[s * 4:e * 4], a0[s * 4:e * 4], "libopna has no LFO: the same sound with and without it")
        self.assertNotEqual(b[s * 4:e * 4], b0[s * 4:e * 4], "ymfm has one")

    def test_a_key_off_and_a_key_on_in_one_frame(self):
        # A note that has died away (the decay takes it to nothing), a key-off and a key-on in one frame. libopna restarts it
        # whatever the time between the writes. ymfm does what the chip does: with no time between the two writes the key
        # never went off as far as it can tell, and nothing sounds (--write-gap 0); with the busy time of a real write
        # (the default of the runs) it restarts as libopna does.
        import struct

        sc = scenes.Scene()
        scenes.sine_carrier(sc, 0, ml=1, tl=0, ar=31, dr=24, sr=24, sl=15, rr=15)
        scenes.set_freq(sc, 0, 4, 0x26A)
        sc.w(0x28, 0xF0, 100)
        sc.w(0x28, 0x00, 10000)
        sc.w(0x28, 0xF0, 10000)
        sc.trace.frames = 20000
        sc.trace.records.sort(key=lambda r: r[0])

        def level(raw, lo, hi):
            return max(abs(v) for v in struct.unpack(f"<{(hi - lo) * 2}h", raw[lo * 4:hi * 4]))

        old = chipcompare.YMFM_WRITE_GAP
        try:
            chipcompare.YMFM_WRITE_GAP = 24
            a, b = chipcompare.render_both(sc.trace, "t-retrig", False)
            chipcompare.YMFM_WRITE_GAP = 0
            a0, b0 = chipcompare.render_both(sc.trace, "t-retrig0", False)
        finally:
            chipcompare.YMFM_WRITE_GAP = old
        self.assertEqual(level(a, 9000, 9100), 0)  # it had died
        self.assertGreater(level(a, 10100, 10300), 1000)
        self.assertGreater(level(b, 10100, 10300), 1000)
        self.assertEqual(a0, a, "libopna does not look at the gap")
        self.assertEqual(level(b0, 10100, 10300), 0)
        # Nuked, the gate-level model, does the same as ymfm: it looks at a key once per FM sample (24 of its cycles)
        old_n = chipcompare.NUKED_WRITE_GAP
        try:
            chipcompare.NUKED_WRITE_GAP = 32
            n = chipcompare.render_nuked(sc.trace, "t-retrig-n")
            chipcompare.NUKED_WRITE_GAP = 4
            n0 = chipcompare.render_nuked(sc.trace, "t-retrig-n0")
        finally:
            chipcompare.NUKED_WRITE_GAP = old_n
        self.assertEqual(level(n, 9000, 9100), 0)
        self.assertGreater(level(n, 10100, 10400), 1000)
        self.assertEqual(level(n0, 10100, 10400), 0)


if __name__ == "__main__":
    unittest.main()
