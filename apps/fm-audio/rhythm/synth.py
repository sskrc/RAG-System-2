#!/usr/bin/env python3
"""A rhythm sound of our own for the YM2608: six drums, written as an image of the chip's rhythm ROM.

    python3 -I apps/fm-audio/rhythm/synth.py --out apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin
    python3 -I apps/fm-audio/rhythm/synth.py --report          # the numbers of the encoding, the sha256

CC0-1.0. To the extent possible under law, the authors of RAG-System have dedicated all copyright and
related rights to this script and to the image it writes to the public domain worldwide (Creative Commons
CC0 1.0 Universal, https://creativecommons.org/publicdomain/zero/1.0/).

Nothing of the real chip's ROM is in here, and nothing of it is read: the script reads no file and no
argument but the name of the file it writes (the tests look at that: scripts/tests/test_fm_audio_rhythm.py).
Every waveform is made from arithmetic: a sine from a polynomial, noise from a 32-bit generator with a
seed that is written below, decays from a repeated multiplication, filters of one pole. All of it is integer
arithmetic, so the bytes are the same on every machine and every Python (no floating-point rounding can
change one). The record fm-music-viewer-f4-2026-11-14.md has the table of parameters and the reasoning.

What an image is. The YM2608 plays its six rhythm sounds (bass drum, snare, top cymbal, hi-hat, tom, rim
shot) from a ROM of 8192 bytes. Each byte holds two 4-bit ADPCM-A codes, the high half first; the six
sounds follow one another, with these start addresses (the ones libopna, the emulator of the engine, reads
with): BD 0x0000, SD 0x01c0, TOP 0x0440, HH 0x1b80, TOM 0x1d00, RIM 0x1f80. A sound ends where the next
starts (libopna leaves the last byte of a sound unread). The decoder starts every sound with the sum at 0 and
the step at 0: a 12-bit sum, a table of 49 steps, a step that moves by -1 -1 -1 -1 +2 +5 +7 +9. The emulator plays
BD, SD, TOP and HH with every sample repeated 3 times, TOM and RIM 6 times, to reach 55467 Hz. So a
sound has 2 * (bytes) nibbles of room, and a waveform has to be made at 18489 Hz (55467 / 3) or 9244 Hz
(55467 / 6): that is where the lengths of the drums come from.

The encoder is a beam search over the states of the decoder (the sum, the step): for every sample it tries
all 16 codes from every state it holds, and keeps the BEAM states with the least squared error. It was
written for this script from the algorithm above; no code of any emulator or driver is in it.
"""
import argparse
import hashlib
import math
import sys
from dataclasses import dataclass
from pathlib import Path

ROM_SIZE = 0x2000
OUTPUT_RATE = 55467

# ---------------------------------------------------------------- the chip's ADPCM-A

# The table of 49 steps and the way the step moves: the published parameters of the YM2608's ADPCM-A.
STEPS = [
    16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157,
    173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
    1166, 1282, 1411, 1552,
]
STEP_INC = [-1, -1, -1, -1, 2, 5, 7, 9]


def wrap12(value: int) -> int:
    """The 12-bit sum of the chip: it wraps, it does not saturate."""
    return ((value + 2048) & 4095) - 2048


def next_state(acc: int, step: int, nibble: int) -> tuple[int, int]:
    diff = (((nibble & 7) << 1 | 1) * STEPS[step]) >> 3
    acc = wrap12(acc - diff if nibble & 8 else acc + diff)
    step = min(48, max(0, step + STEP_INC[nibble & 7]))
    return acc, step


def decode_nibbles(nibbles) -> list[int]:
    """Sums (12-bit, signed) after each code, from the start state (0, 0)."""
    acc, step, out = 0, 0, []
    for nibble in nibbles:
        acc, step = next_state(acc, step, nibble)
        out.append(acc)
    return out


def walk_steps(nibbles) -> list[int]:
    """The step before each code and after the last."""
    acc, step, out = 0, 0, [0]
    for nibble in nibbles:
        acc, step = next_state(acc, step, nibble)
        out.append(step)
    return out


def unpack_nibbles(data: bytes) -> list[int]:
    out = []
    for byte in data:
        out += [byte >> 4, byte & 15]
    return out


def pack_nibbles(nibbles) -> bytes:
    if len(nibbles) % 2:
        raise ValueError("an odd number of nibbles")
    return bytes(nibbles[i] << 4 | nibbles[i + 1] for i in range(0, len(nibbles), 2))


BEAM = 16


def encode_nibbles(target, beam: int = BEAM) -> list[int]:
    """The codes whose decoding is closest (least squares) to the target, found by a beam search."""
    states = [(0, 0, 0)]  # (cost, acc, step); sorted
    back = []  # per sample: for each state kept, (index of the state it came from, the code)
    for x in target:
        found = {}
        for index, (cost, acc, step) in enumerate(states):
            for nibble in range(16):
                a, s = next_state(acc, step, nibble)
                c = cost + (x - a) * (x - a)
                key = (a, s)
                if key not in found or c < found[key][0]:
                    found[key] = (c, index, nibble)
        kept = sorted(found.items(), key=lambda item: (item[1][0], item[0]))[:beam]
        states = [(c, a, s) for (a, s), (c, _, _) in kept]
        back.append([(index, nibble) for _, (_, index, nibble) in kept])
    # the best final state, then back along the way it came
    nibbles = []
    index = 0
    for column in reversed(back):
        index, nibble = column[index]
        nibbles.append(nibble)
    nibbles.reverse()
    return nibbles


def snr_db(target, decoded) -> float:
    signal = sum(x * x for x in target)
    noise = sum((x - y) * (x - y) for x, y in zip(target, decoded))
    if noise == 0:
        return 200.0
    return 10 * math.log10(max(signal, 1) / noise)


def zero_crossing_hz(samples, rate: int) -> float:
    """A rough centre of the spectrum: the zero crossings of the waveform in a second."""
    crossings = sum(1 for a, b in zip(samples, samples[1:]) if (a < 0) != (b < 0))
    return crossings * rate / (2 * len(samples))


# ---------------------------------------------------------------- the tools of a waveform (integers only)

MASK32 = 0xFFFFFFFF

# sin(pi/2 * x) on [0, 1] by a polynomial of odd powers that is exact at 0 (slope pi/2) and at 1 (value 1,
# slope 0): x * (A + x^2 * (B + x^2 * C)), A = pi/2, C = A - 3/2, B = 5/2 - 2A; written in Q14.
SIN_A, SIN_B, SIN_C = 25736, -10512, 1160


def sin_q14(phase: int) -> int:
    """The sine of a phase (a full turn is 2**32), in Q14 (-16384 .. 16384)."""
    phase &= MASK32
    quarter = phase >> 30
    x = (phase >> 15) & 0x7FFF
    if quarter & 1:
        x = 32768 - x
    x2 = (x * x) >> 15
    inner = SIN_A + ((x2 * (SIN_B + ((x2 * SIN_C) >> 15))) >> 15)
    value = min(16384, (x * inner) >> 15)
    return -value if quarter & 2 else value


NOISE_SEED = 0x2545F491


class Noise:
    """xorshift32: a 16-bit signed noise sample at a time."""

    def __init__(self, seed: int):
        self.x = (seed & MASK32) or 1

    def next(self) -> int:
        x = self.x
        x ^= (x << 13) & MASK32
        x ^= x >> 17
        x ^= (x << 5) & MASK32
        self.x = x
        return ((x >> 8) & 0xFFFF) - 32768


class Decay:
    """An exponential decay in Q24: every sample is the one before, times (1 - 1/tau)."""

    def __init__(self, tau_samples: int):
        self.k = 65536 - 65536 // max(2, tau_samples)
        self.e = 1 << 24

    def next(self) -> int:
        value = self.e
        self.e = (self.e * self.k) >> 16
        return value


def samples_of(rate: int, milliseconds: int) -> int:
    return rate * milliseconds // 1000


def pole(fc: int, rate: int) -> int:
    """The coefficient (Q16) of a one-pole filter for a corner near fc: x/(1+x), x = 2 pi fc / rate."""
    x = 2 * 314159 * fc * 65536 // (100000 * rate)
    return x * 65536 // (65536 + x)


def lowpass(xs, coefficient: int) -> list[int]:
    y, out = 0, []
    for x in xs:
        y += ((x - y) * coefficient) >> 16
        out.append(y)
    return out


def highpass(xs, coefficient: int) -> list[int]:
    return [x - low for x, low in zip(xs, lowpass(xs, coefficient))]


def white(count: int, seed: int) -> list[int]:
    noise = Noise(seed)
    return [noise.next() for _ in range(count)]


def sweep_phase_inc(freq_q8: int, rate: int) -> int:
    return (freq_q8 << 32) // (rate * 256)


def decaying_sine(count: int, rate: int, hz_start: int, hz_end: int, sweep_ms: int, tau_ms: int) -> list[int]:
    """A sine that falls from hz_start to hz_end (the gap closes with a time constant of sweep_ms), in Q14
    times a decay (Q24 / 2**24): the result is in the range of a 16-bit sample."""
    amp, glide = Decay(samples_of(rate, tau_ms)), Decay(samples_of(rate, sweep_ms))
    phase, out = 0, []
    for _ in range(count):
        freq_q8 = (hz_end << 8) + (((hz_start - hz_end) << 8) * glide.next() >> 24)
        phase = (phase + sweep_phase_inc(freq_q8, rate)) & MASK32
        out.append((sin_q14(phase) * 2 * amp.next()) >> 24)
    return out


def tone(count: int, rate: int, hz: int, tau_ms: int) -> list[int]:
    return decaying_sine(count, rate, hz, hz, 1, tau_ms)


def decayed(xs, tau_ms: int, rate: int) -> list[int]:
    decay = Decay(samples_of(rate, tau_ms))
    return [(x * decay.next()) >> 24 for x in xs]


def mix(*parts) -> list[int]:
    return [sum(values) for values in zip(*parts)]


def scaled(xs, numerator: int, denominator: int = 1000) -> list[int]:
    return [x * numerator // denominator for x in xs]


def fade_out(xs, length: int) -> list[int]:
    """A straight fall to zero over the last `length` samples: a sound that stops short would click."""
    n = len(xs)
    return [x * (n - 1 - i) // length if i >= n - length else x for i, x in enumerate(xs)]


def attack(xs, length: int) -> list[int]:
    return [x * (i + 1) // (length + 1) if i < length else x for i, x in enumerate(xs)]


def to_peak(xs, peak: int) -> list[int]:
    """The sound at a peak of `peak` in the 12-bit range of the decoder."""
    top = max(1, max(abs(x) for x in xs))
    return [x * peak // top for x in xs]


# ---------------------------------------------------------------- the six drums
# Time is in milliseconds and frequency in Hz in the parameters; a sample count comes from the rate of the
# drum. The numbers are the ones of the record (fm-music-viewer-f4-2026-11-14.md); they are a taste, tuned by
# ear later (the level of each drum against the FM voices, F13).


def bass_drum(count: int, rate: int) -> list[int]:
    body = decaying_sine(count, rate, hz_start=190, hz_end=48, sweep_ms=9, tau_ms=14)
    click = decayed(highpass(white(count, NOISE_SEED + 0), pole(900, rate)), 1, rate)
    return fade_out(attack(to_peak(mix(body, scaled(click, 130, 1000)), 1900), 3), 96)


def snare_drum(count: int, rate: int) -> list[int]:
    body = decaying_sine(count, rate, hz_start=225, hz_end=170, sweep_ms=12, tau_ms=13)
    rattle = decayed(highpass(white(count, NOISE_SEED + 1), pole(900, rate)), 15, rate)
    return fade_out(attack(to_peak(mix(scaled(body, 450), rattle), 1850), 2), 160)


CYMBAL_PARTIALS = (3350, 4310, 5170, 6290, 7480, 8630)


def top_cymbal(count: int, rate: int) -> list[int]:
    shimmer = highpass(highpass(white(count, NOISE_SEED + 2), pole(2800, rate)), pole(2800, rate))
    wash = mix(scaled(decayed(shimmer, 30, rate), 560), scaled(decayed(shimmer, 190, rate), 440))
    partials = mix(*[scaled(tone(count, rate, hz, 150), 70, 1000) for hz in CYMBAL_PARTIALS])
    return fade_out(attack(to_peak(mix(wash, partials), 1500), 3), 1500)


def hi_hat(count: int, rate: int) -> list[int]:
    hiss = highpass(highpass(white(count, NOISE_SEED + 3), pole(5200, rate)), pole(5200, rate))
    ring = mix(scaled(tone(count, rate, 6900, 4), 60, 1000), scaled(tone(count, rate, 8100, 4), 45, 1000))
    return fade_out(attack(to_peak(mix(decayed(hiss, 5, rate), ring), 1400), 2), 128)


def tom(count: int, rate: int) -> list[int]:
    body = decaying_sine(count, rate, hz_start=215, hz_end=112, sweep_ms=45, tau_ms=38)
    click = decayed(highpass(white(count, NOISE_SEED + 4), pole(900, rate)), 2, rate)
    return fade_out(attack(to_peak(mix(body, scaled(click, 60, 1000)), 1850), 2), 256)


def rim_shot(count: int, rate: int) -> list[int]:
    ring = mix(tone(count, rate, 1000, 3), scaled(tone(count, rate, 1700, 3), 600, 1000))
    click = decayed(white(count, NOISE_SEED + 5), 1, rate)
    return fade_out(attack(to_peak(mix(ring, scaled(click, 120, 1000)), 1750), 6), 40)


@dataclass(frozen=True)
class Region:
    name: str
    start: int
    end: int
    repeat: int  # how many times the emulator plays each sample, to reach 55467 Hz
    make: object

    @property
    def rate(self) -> int:
        return OUTPUT_RATE // self.repeat

    @property
    def nibbles(self) -> int:
        return (self.end - self.start) * 2


REGIONS = [
    Region("bd", 0x0000, 0x01C0, 3, bass_drum),
    Region("sd", 0x01C0, 0x0440, 3, snare_drum),
    Region("top", 0x0440, 0x1B80, 3, top_cymbal),
    Region("hh", 0x1B80, 0x1D00, 3, hi_hat),
    Region("tom", 0x1D00, 0x1F80, 6, tom),
    Region("rim", 0x1F80, 0x2000, 6, rim_shot),
]


def drum_targets() -> dict[str, list[int]]:
    """The waveform of each drum, as long as its region (every sample in -2048 .. 2047)."""
    targets = {}
    for region in REGIONS:
        wave = region.make(region.nibbles, region.rate)
        if len(wave) != region.nibbles or not all(-2048 <= x <= 2047 for x in wave):
            raise ValueError(f"{region.name}: the waveform does not fit its region")
        targets[region.name] = wave
    return targets


def build_image() -> bytes:
    targets = drum_targets()
    image = b"".join(pack_nibbles(encode_nibbles(targets[region.name])) for region in REGIONS)
    if len(image) != ROM_SIZE:
        raise ValueError(f"the image is {len(image)} bytes, not {ROM_SIZE}")
    return image


def report() -> str:
    targets = drum_targets()
    image = build_image()
    lines = [f"sha256 {hashlib.sha256(image).hexdigest()}  {len(image)} bytes"]
    for region in REGIONS:
        decoded = decode_nibbles(unpack_nibbles(image[region.start:region.end]))
        wave = targets[region.name]
        error = max(abs(a - b) for a, b in zip(wave, decoded))
        lines.append(
            f"{region.name:4} {region.start:#06x}-{region.end:#06x} {len(wave):6} samples at {region.rate} Hz "
            f"({len(wave) * 1000 / region.rate:6.1f} ms)  peak {max(abs(v) for v in decoded):4}  "
            f"snr {snr_db(wave, decoded):5.1f} dB  max error {error}"
        )
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", help="the file to write the 8192-byte image to")
    parser.add_argument("--report", action="store_true", help="print the sha256 and the numbers of the encoding")
    args = parser.parse_args(argv)
    if not args.out and not args.report:
        parser.error("--out or --report")
    if args.report:
        print(report())
    if args.out:
        Path(args.out).write_bytes(build_image())
    return 0


if __name__ == "__main__":
    sys.exit(main())
