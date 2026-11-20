"""Compares the register-log engine's chips with other emulators' (reference.sh makes their sound; native/harness pcm or the WASM makes the engine's):

    python3 -I scripts/fm-audio/vgm-test/reference.py REF_DIR ENGINE_PCM_DIR

REF_DIR holds sn.raw, ay.raw, opn2-nuked.raw, opn2-ymfm.raw (reference.sh); ENGINE_PCM_DIR holds ref-sn.raw and ref-ay.raw: the first second of the
fixtures ref-sn.vgm and ref-ay.vgm as the engine plays them (harness pcm --frames 44100), stereo int16. What is checked:
  YM2612   ymfm against Nuked-OPN2 at the chip's own rate: the correlation of the two waves (the lag that fits best, 8 samples at the most; the levels
           are a constant factor apart and are printed, not checked)
  SN76489  the two tones' frequencies and their level against each other, against emu76489 (a different emulator: the levels of a tone are the table's,
           so only the ratio of two tones is compared)
  AY8910   the same for the tones of the fixture, against emu2149
Prints a line for each and exits 1 when a check fails.
"""
import sys
from pathlib import Path

import numpy as np

SAMPLE_RATE = 44100


def load(path, stereo):
    a = np.fromfile(path, dtype="<i2").astype(float)
    return a.reshape(-1, 2).mean(1) if stereo else a


def amplitude(signal, freq):
    n = np.arange(len(signal))
    w = np.hanning(len(signal))
    z = np.sum(signal * w * np.exp(-2j * np.pi * freq / SAMPLE_RATE * n))
    return abs(z) * 2 / w.sum()


def best_freq(signal, guess, span=20):
    freqs = np.arange(guess - span, guess + span, 0.25)
    return freqs[int(np.argmax([amplitude(signal, f) for f in freqs]))]


def main(ref_dir, engine_dir):
    ref, eng = Path(ref_dir), Path(engine_dir)
    ok = True

    def check(name, passed, detail):
        nonlocal ok
        ok &= bool(passed)
        print(("ok   " if passed else "FAIL ") + name + ": " + detail)

    nuked = load(ref / "opn2-nuked.raw", False)[3000:]
    ymfm = load(ref / "opn2-ymfm.raw", False)[3000:]
    best = max(
        (float(np.corrcoef(nuked[8:-8], np.roll(ymfm, lag)[8:-8])[0, 1]), lag) for lag in range(-8, 9)
    )
    ratio = 20 * np.log10(np.sqrt((ymfm**2).mean()) / np.sqrt((nuked**2).mean()))
    # the shape is compared, not the level: Nuked-OPN2 gives the 9-bit output of a YM3438's DAC and ymfm the 14-bit sum, which are a constant factor apart
    check("YM2612: ymfm against Nuked-OPN2 (the shape of the wave)", best[0] > 0.99, f"correlation {best[0]:.4f} at a lag of {best[1]}, ymfm's level is {ratio:+.2f} dB of Nuked's")

    # SN76489: tones of 254 (440.4 Hz) and 168 (665.8 Hz); the second is 4 steps of 2 dB below the first
    f1, f2 = 3579545 / 32 / 254, 3579545 / 32 / 168
    for name, ref_file, eng_file in (("SN76489", "sn.raw", "ref-sn.raw"),):
        r = load(ref / ref_file, False)[4000:36000]
        e = load(eng / eng_file, True)[4000:36000]
        for label, f in (("tone 1", f1), ("tone 2", f2)):
            fr, fe = best_freq(r, f), best_freq(e, f)
            check(f"{name} {label} frequency", abs(fr - fe) <= 0.5 and abs(fe - f) <= 1.5, f"engine {fe:.2f} Hz, emu76489 {fr:.2f} Hz, the clock says {f:.2f} Hz")
        dr = 20 * np.log10(amplitude(r, f2) / amplitude(r, f1))
        de = 20 * np.log10(amplitude(e, f2) / amplitude(e, f1))
        check(f"{name} level of tone 2 against tone 1", abs(dr - de) < 1.0, f"engine {de:+.2f} dB, emu76489 {dr:+.2f} dB")
        h = lambda s, f: 20 * np.log10(amplitude(s, 3 * f) / amplitude(s, f))
        check(f"{name} third harmonic of tone 1", abs(h(r, f1) - h(e, f1)) < 1.5, f"engine {h(e, f1):+.2f} dB, emu76489 {h(r, f1):+.2f} dB")

    # AY-3-8910: tones of 254 (440.3 Hz, volume 15) and 200 (559.9, volume 10)
    a1, a2 = 1789773 / 16 / 254, 1789773 / 16 / 200
    r = load(ref / "ay.raw", False)[4000:36000]
    e = load(eng / "ref-ay.raw", True)[4000:36000]
    for label, f in (("tone A", a1), ("tone B", a2)):
        fr, fe = best_freq(r, f), best_freq(e, f)
        check(f"AY8910 {label} frequency", abs(fr - fe) <= 0.5 and abs(fe - f) <= 1.5, f"engine {fe:.2f} Hz, emu2149 {fr:.2f} Hz, the clock says {f:.2f} Hz")
    dr = 20 * np.log10(amplitude(r, a2) / amplitude(r, a1))
    de = 20 * np.log10(amplitude(e, a2) / amplitude(e, a1))
    check("AY8910 level of tone B against tone A (5 volume steps)", abs(dr - de) < 3.0, f"engine {de:+.2f} dB, emu2149 {dr:+.2f} dB")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:3]))
