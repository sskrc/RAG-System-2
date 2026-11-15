"""Register-level scenes: traces written by hand (by this script) to ask the two cores one question each.

A scene is a Trace plus its segments: (label, start frame, end frame). Every segment sets up what it needs at its first
frame, keys a note on a little after, off before the end, and leaves the chip quiet for the next one. The numbers are
measured per segment (analyze.compare with seg=(start, end)).

Everything here is deterministic arithmetic: the same call gives the same trace, byte for byte (the tests hash them).
"""
from __future__ import annotations

from dataclasses import dataclass, field

from rtrace import Trace

# Operator offsets in the registers 0x30-0x9f: operator 1, 2, 3, 4 are +0, +8, +4, +12 (the order the chip has, and
# the driver writes: the file of PMD lists them 1, 3, 2, 4).
OP_OFF = (0x00, 0x08, 0x04, 0x0C)

# Which operators carry (are heard) in each algorithm (1-based), and the modulation graph is the chip's.
CARRIERS = {0: (4,), 1: (4,), 2: (4,), 3: (4,), 4: (2, 4), 5: (2, 3, 4), 6: (2, 3, 4), 7: (1, 2, 3, 4)}


@dataclass
class Scene:
    trace: Trace = field(default_factory=lambda: Trace(0))
    segments: list[tuple[str, int, int]] = field(default_factory=list)
    t: int = 0
    rom: bool = False  # the scene needs the rhythm ROM

    def w(self, reg: int, val: int, at: int | None = None) -> None:
        self.trace.add(self.t if at is None else at, reg, val)

    def begin(self, label: str, length: int):
        """Starts a segment here; returns its start frame. The end is set by end()."""
        self._open = (label, self.t, length)
        return self.t

    def end(self) -> None:
        label, start, length = self._open
        self.segments.append((label, start, start + length))
        self.t = start + length
        self.trace.frames = self.t


def fm_regs(ch: int) -> tuple[int, int]:
    """(bank offset, channel number within the bank): channels 0-2 are in the first bank, 3-5 in the second."""
    return (0x100 if ch >= 3 else 0), ch % 3


def keyon_val(ch: int, ops_mask: int = 0xF) -> int:
    return (ops_mask << 4) | (ch % 3) | (4 if ch >= 3 else 0)


def set_op(sc: Scene, ch: int, op: int, *, dt=0, ml=1, tl=127, ks=0, ar=31, am=0, dr=0, sr=0, sl=0, rr=15, ssgeg=0) -> None:
    bank, c = fm_regs(ch)
    o = OP_OFF[op - 1] + c
    sc.w(bank + 0x30 + o, ((dt & 7) << 4) | (ml & 15))
    sc.w(bank + 0x40 + o, tl & 127)
    sc.w(bank + 0x50 + o, ((ks & 3) << 6) | (ar & 31))
    sc.w(bank + 0x60 + o, ((am & 1) << 7) | (dr & 31))
    sc.w(bank + 0x70 + o, sr & 31)
    sc.w(bank + 0x80 + o, ((sl & 15) << 4) | (rr & 15))
    sc.w(bank + 0x90 + o, ssgeg & 15)


def set_chan(sc: Scene, ch: int, alg: int, fb: int, pan: int = 3, pms: int = 0, ams: int = 0) -> None:
    bank, c = fm_regs(ch)
    sc.w(bank + 0xB0 + c, ((fb & 7) << 3) | (alg & 7))
    sc.w(bank + 0xB4 + c, ((pan & 3) << 6) | ((ams & 3) << 4) | (pms & 7))


def set_freq(sc: Scene, ch: int, blk: int, fnum: int) -> None:
    bank, c = fm_regs(ch)
    sc.w(bank + 0xA4 + c, ((blk & 7) << 3) | ((fnum >> 8) & 7))
    sc.w(bank + 0xA0 + c, fnum & 0xFF)


def note(sc: Scene, ch: int, on: int, off: int) -> None:
    sc.w(0x28, keyon_val(ch), sc.t + on)
    sc.w(0x28, keyon_val(ch, 0), sc.t + off)


def sine_carrier(sc: Scene, ch: int, **kw) -> None:
    """Algorithm 7, only operator 4 sounds (the three others are at the lowest level)."""
    for op in (1, 2, 3):
        set_op(sc, ch, op, tl=127)
    set_op(sc, ch, 4, **kw)
    set_chan(sc, ch, 7, 0)


# ---- the scenes ---------------------------------------------------------------------------------------------------

SEG = 16384  # a segment of the short scenes: 0.295 s
FNUM_A4 = 0x26A  # block 4: 261 Hz at ML 1 (what the carrier plays at)


def fm_alg_sweep() -> Scene:
    """Every algorithm, feedback 0 and 5, a moderate patch (modulators at TL 24: the modulation index is a few radians)."""
    sc = Scene()
    for alg in range(8):
        for fb in (0, 5):
            sc.begin(f"alg{alg}-fb{fb}", SEG)
            for op in (1, 2, 3, 4):
                carrier = op in CARRIERS[alg]
                set_op(sc, 0, op, ml=(1, 2, 1, 1)[op - 1], tl=20 if carrier else 24, ar=31, dr=10, sr=2, sl=4, rr=8)
            set_chan(sc, 0, alg, fb)
            set_freq(sc, 0, 4, FNUM_A4)
            note(sc, 0, 128, 11000)
            sc.end()
    return sc


def fm_alg_hard() -> Scene:
    """The patch of LOFI3's first channel (algorithm 0, feedback 7, three operators at TL 0): a modulation so deep that
    the waveform is noise-like. Sample-exact agreement is not expected; the levels and the spectrum are. (The carrier's
    attack rate is 18 here: LOFI3 has 1, which takes half a minute to rise, and nothing would be heard.)"""
    sc = Scene()
    for fb in (0, 3, 7):
        sc.begin(f"lofi3ch1-fb{fb}", SEG)
        for op, (ml, tl, ar, sr, sl, rr, ks) in enumerate(
                [(6, 0, 31, 3, 8, 4, 0), (3, 0, 31, 0, 0, 0, 0), (3, 0, 31, 4, 11, 4, 0), (0, 13, 18, 6, 15, 3, 2)], start=1):
            set_op(sc, 0, op, ml=ml, tl=tl, ar=ar, sr=sr, sl=sl, rr=rr, ks=ks, dr=0)
        set_chan(sc, 0, 0, fb)
        set_freq(sc, 0, 4, 0x26A)
        note(sc, 0, 128, 12000)
        sc.end()
    return sc


def fm_env() -> Scene:
    """The envelope of one sine carrier: attack, decay, sustain and release rates, and key scaling."""
    sc = Scene()
    cases = []
    for ar in (4, 8, 12, 16, 20, 24, 28, 31):
        cases.append((f"ar{ar}", dict(ar=ar, dr=0, sr=0, sl=0, rr=15)))
    for dr in (4, 8, 12, 16, 20, 24, 28, 31):
        cases.append((f"dr{dr}", dict(ar=31, dr=dr, sr=0, sl=15, rr=15)))
    for sr in (4, 8, 12, 16, 20, 24, 28, 31):
        cases.append((f"sr{sr}", dict(ar=31, dr=31, sr=sr, sl=2, rr=15)))
    for rr in (1, 3, 5, 7, 9, 11, 13, 15):
        cases.append((f"rr{rr}", dict(ar=31, dr=0, sr=0, sl=0, rr=rr)))
    for sl in (1, 3, 5, 8, 11, 14, 15):
        cases.append((f"sl{sl}", dict(ar=31, dr=14, sr=8, sl=sl, rr=15)))
    for ks in (0, 1, 2, 3):
        for blk in (1, 4, 7):
            cases.append((f"ks{ks}-blk{blk}", dict(ar=14, dr=12, sr=8, sl=6, rr=9, ks=ks, blk=blk)))
    for label, kw in cases:
        blk = kw.pop("blk", 4)
        sc.begin(label, 40000)
        sine_carrier(sc, 0, ml=1, tl=0, **kw)
        set_freq(sc, 0, blk, FNUM_A4 if blk >= 4 else FNUM_A4 | 0x100)
        note(sc, 0, 100, 24000)
        sc.end()
    return sc


def fm_pitch() -> Scene:
    """ML 0-15 and DT 0-7 at two pitches: the frequency of the carrier (the peaks of the spectrum)."""
    sc = Scene()
    for blk, fnum in ((3, 0x500), (6, 0x400)):
        for ml in (0, 1, 2, 3, 7, 15):
            for dt in range(8):
                sc.begin(f"blk{blk}-ml{ml}-dt{dt}", 4096)
                sine_carrier(sc, 0, ml=ml, dt=dt, tl=0, ar=31, dr=0, sr=0, sl=0, rr=15)
                set_freq(sc, 0, blk, fnum)
                note(sc, 0, 64, 3800)
                sc.end()
    return sc


def fm_lfo() -> Scene:
    """The hardware LFO: register 0x22 (on, 8 frequencies), PMS (0-7: vibrato depth) and AMS (0-3: tremolo depth) of
    0xb4, and the AM-enable bit of the operators (0x60 bit 7). Each setting twice is not needed: the same trace is
    played again with the LFO taken out (rtrace.strip_lfo), by the runner."""
    sc = Scene()
    cases = []
    for f in (1, 4, 7):
        for pms in range(8):
            cases.append((f"pms{pms}-f{f}", f, pms, 0))
    for f in (1, 4, 7):
        for ams in range(4):
            cases.append((f"ams{ams}-f{f}", f, 0, ams))
    for label, f, pms, ams in cases:
        sc.begin(label, 40000)
        sine_carrier(sc, 0, ml=1, tl=0, ar=31, dr=0, sr=0, sl=0, rr=15, am=1)
        # a sine at 1.4 kHz (blk 5, ML 2) shows both a vibrato (sidebands) and a tremolo (the envelope) clearly
        set_op(sc, 0, 4, ml=2, tl=0, ar=31, dr=0, sr=0, sl=0, rr=15, am=1)
        set_chan(sc, 0, 7, 0, pms=pms, ams=ams)
        set_freq(sc, 0, 4, FNUM_A4)
        sc.w(0x22, 0x08 | f)
        note(sc, 0, 100, 36000)
        sc.w(0x22, 0x00, sc.t + 39000)
        sc.end()
    return sc


def fm_ssgeg() -> Scene:
    """SSG-EG: the modes 8-15 of register 0x90 on a carrier whose envelope is slow enough to see the loops, and 0 (off)."""
    sc = Scene()
    for mode in (0, 8, 9, 10, 11, 12, 13, 14, 15):
        sc.begin(f"ssgeg{mode}", 60000)
        sine_carrier(sc, 0, ml=1, tl=0, ar=31, dr=14, sr=10, sl=6, rr=9, ssgeg=mode)
        set_freq(sc, 0, 4, FNUM_A4)
        note(sc, 0, 100, 45000)
        sc.end()
    return sc


def fm_ch3() -> Scene:
    """Channel 3's special mode (register 0x27 = 0x40): four operators of one channel at four frequencies, all carriers."""
    sc = Scene()
    sc.begin("ch3-normal", SEG)
    for op in (1, 2, 3, 4):
        set_op(sc, 2, op, ml=1, tl=20, ar=31, dr=0, sr=0, sl=0, rr=15)
    set_chan(sc, 2, 7, 0)
    set_freq(sc, 2, 4, FNUM_A4)
    note(sc, 2, 100, 12000)
    sc.end()
    sc.begin("ch3-special", 2 * SEG)
    sc.w(0x27, 0x40)
    for op in (1, 2, 3, 4):
        set_op(sc, 2, op, ml=1, tl=20, ar=31, dr=0, sr=0, sl=0, rr=15)
    set_chan(sc, 2, 7, 0)
    # three extra frequencies (the registers 0xa8-0xaa and 0xac-0xae: high byte first), the fourth operator uses 0xa6/0xa2
    for i, (blk, fnum) in enumerate(((4, 0x26A), (4, 0x2D0), (5, 0x2A0))):
        sc.w(0xAC + i, (blk << 3) | (fnum >> 8))
        sc.w(0xA8 + i, fnum & 0xFF)
    set_freq(sc, 2, 3, 0x600)
    note(sc, 2, 100, 20000)
    sc.w(0x27, 0x00, sc.t + 2 * SEG - 100)
    sc.end()
    return sc


def fm_pan() -> Scene:
    """The left/right bits of 0xb4 for each algorithm that has two outputs (4-7) and one that has one (7)."""
    sc = Scene()
    for alg in (0, 4, 7):
        for pan, name in ((1, "L"), (2, "R"), (3, "LR")):
            sc.begin(f"alg{alg}-{name}", 8192)
            for op in (1, 2, 3, 4):
                set_op(sc, 0, op, ml=1, tl=22, ar=31, dr=0, sr=0, sl=0, rr=15)
            set_chan(sc, 0, alg, 3, pan=pan)
            set_freq(sc, 0, 4, FNUM_A4)
            note(sc, 0, 100, 6000)
            sc.end()
    return sc


def ssg_tone() -> Scene:
    """Amplitude 1-15 at one period, then ten periods at amplitude 12, then the mixer (tone, noise, both)."""
    sc = Scene()
    for vol in range(1, 16):
        sc.begin(f"vol{vol}", 6000)
        sc.w(0x00, 0x00)
        sc.w(0x01, 0x01)  # period 0x100: 7987200 / 64 / 256 = 487 Hz
        sc.w(0x07, 0b00111110)  # tone A on, noise off, the others off
        sc.w(0x08, vol)
        sc.w(0x08, 0, sc.t + 5500)
        sc.end()
    for period in (2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 4095):
        sc.begin(f"period{period}", 6000)
        sc.w(0x00, period & 0xFF)
        sc.w(0x01, period >> 8)
        sc.w(0x07, 0b00111110)
        sc.w(0x08, 12)
        sc.w(0x08, 0, sc.t + 5500)
        sc.end()
    for name, mixer in (("tone", 0b00111110), ("noise", 0b00110111), ("both", 0b00110110)):
        sc.begin(f"mix-{name}", 8000)
        sc.w(0x00, 0x80)
        sc.w(0x01, 0x00)
        sc.w(0x06, 8)
        sc.w(0x07, mixer)
        sc.w(0x08, 12)
        sc.w(0x08, 0, sc.t + 7500)
        sc.end()
    for noise in (1, 2, 4, 8, 16, 31):
        sc.begin(f"noise{noise}", 8000)
        sc.w(0x06, noise)
        sc.w(0x07, 0b00110111)
        sc.w(0x08, 12)
        sc.w(0x08, 0, sc.t + 7500)
        sc.end()
    sc.begin("chord", 12000)
    for i, p in enumerate((0x1FC, 0x190, 0x150)):
        sc.w(2 * i, p & 0xFF)
        sc.w(2 * i + 1, p >> 8)
    sc.w(0x07, 0b00111000)
    for i in range(3):
        sc.w(0x08 + i, 11)
    for i in range(3):
        sc.w(0x08 + i, 0, sc.t + 11000)
    sc.end()
    return sc


def ssg_env() -> Scene:
    """The envelope generator: the 8 shapes (0x08-0x0f) with a fast and a slow period."""
    sc = Scene()
    for period in (0x0300, 0x1800):
        for shape in range(8, 16):
            sc.begin(f"env{shape:x}-p{period:x}", 60000)
            sc.w(0x00, 0x40)
            sc.w(0x01, 0x00)
            sc.w(0x07, 0b00111110)
            sc.w(0x08, 0x10)  # the envelope sets the level
            sc.w(0x0B, period & 0xFF)
            sc.w(0x0C, period >> 8)
            sc.w(0x0D, shape, sc.t + 100)
            sc.w(0x08, 0, sc.t + 59000)
            sc.end()
    return sc


def rhythm() -> Scene:
    """The six drums (the ROM image of the project), then levels, total levels and pans."""
    sc = Scene(rom=True)
    sc.begin("setup", 100)
    for d in range(6):
        sc.w(0x18 + d, 0xC0 | 31)
    sc.w(0x11, 0x3F)
    sc.end()
    names = ("BD", "SD", "TOP", "HH", "TOM", "RIM")
    for d in range(6):
        sc.begin(f"drum-{names[d]}", 40000)
        sc.w(0x10, 1 << d, sc.t + 64)
        sc.end()
    for lvl in (31, 24, 16, 8, 0):
        sc.begin(f"BD-level{lvl}", 12000)
        sc.w(0x18, 0xC0 | lvl)
        sc.w(0x10, 1, sc.t + 64)
        sc.end()
    sc.w(0x18, 0xC0 | 31)
    for tl in (0x3F, 0x30, 0x20, 0x10, 0x00):
        sc.begin(f"SD-total{tl}", 12000)
        sc.w(0x11, tl)
        sc.w(0x10, 2, sc.t + 64)
        sc.end()
    sc.w(0x11, 0x3F)
    for pan, name in ((1, "L"), (2, "R")):
        sc.begin(f"BD-pan{name}", 12000)
        sc.w(0x18, (pan << 6) | 31)
        sc.w(0x10, 1, sc.t + 64)
        sc.end()
    sc.begin("all-at-once", 40000)
    sc.w(0x18, 0xC0 | 31)
    sc.w(0x10, 0x3F, sc.t + 64)
    sc.end()
    return sc


# ---- ADPCM-B ---------------------------------------------------------------------------------------------------

ADPCM_B_STEP_INC = (57, 57, 57, 57, 77, 102, 128, 153)


def adpcm_b_encode(pcm: list[int]) -> bytes:
    """YM2608 ADPCM-B nibbles (high nibble first), one per sample, the code that is nearest to the sample: the decoder is
    the chip's (a step that moves by 57 57 57 57 77 102 128 153 / 64, between 127 and 24576)."""
    acc, step, nibbles = 0, 127, []
    for x in pcm:
        best = None
        for n in range(16):
            d = (((n & 7) << 1) | 1) * step // 8
            v = max(-32768, min(32767, acc - d if n & 8 else acc + d))
            if best is None or abs(x - v) < best[0]:
                best = (abs(x - v), n, v)
        _, n, acc = best
        step = max(127, min(24576, step * ADPCM_B_STEP_INC[n & 7] // 64))
        nibbles.append(n)
    if len(nibbles) % 2:
        nibbles.append(0)
    return bytes((nibbles[i] << 4) | nibbles[i + 1] for i in range(0, len(nibbles), 2))


def adpcm_b() -> Scene:
    """ADPCM-B played from four places of the 256 KiB RAM, the last three past 64 KiB (a core that reads only the first 64 KiB
    plays silence there): 2 KiB of a decaying sine at four pitches written to 0, 64, 128 and 192 KiB (a unit of the address is 32
    bytes), then played at three speeds, two volumes, on the left and the right, and repeated. The sequence of writes
    is the one PMD's driver makes (the trace of pmd-adpcm)."""
    import math
    sc = Scene()
    units = (0x0000, 0x0800, 0x1000, 0x1800)
    sc.begin("load", 40000)
    sc.w(0x10C, 0xFF)
    sc.w(0x10D, 0xFF)
    sc.w(0x100, 0x01)
    sc.w(0x110, 0x13)
    sc.w(0x110, 0x80)
    for i, start in enumerate(units):
        rate = 0x4000 / 65536 * 7987200 / 144
        pcm = [round(14000 * math.exp(-n / 3000.0) * math.sin(2 * math.pi * 330 * (i + 1) * n / rate)) for n in range(4096)]
        data = adpcm_b_encode(pcm)
        end = start + len(data) // 32 - 1
        # the start and the end first, then the control register (0x60: record into the external memory) latches them
        sc.w(0x101, 0x02)
        sc.w(0x102, start & 0xFF)
        sc.w(0x103, start >> 8)
        sc.w(0x104, end & 0xFF)
        sc.w(0x105, end >> 8)
        sc.w(0x100, 0x60)
        for b in data:
            sc.w(0x108, b)
    sc.w(0x110, 0x0C)
    sc.w(0x100, 0x01)
    sc.end()

    def play(label, region, delta=0x4000, vol=0xC8, pan=0xC0, repeat=False, length=26000):
        sc.begin(label, length)
        start = units[region]
        end = start + 64 - 1
        sc.w(0x10B, vol)
        sc.w(0x109, delta & 0xFF)
        sc.w(0x10A, delta >> 8)
        sc.w(0x101, 0x02)
        sc.w(0x100, 0x21)
        sc.w(0x102, start & 0xFF)
        sc.w(0x103, start >> 8)
        sc.w(0x104, end & 0xFF)
        sc.w(0x105, end >> 8)
        sc.w(0x100, 0xB0 if repeat else 0xA0)
        sc.w(0x101, pan | 0x02)
        if repeat:
            sc.w(0x100, 0x01, sc.t + length - 500)
        sc.end()

    for r in range(4):
        play(f"r{r}", r)
    play("r1-repeat", 1, repeat=True, length=60000)
    play("r2-delta2000", 2, delta=0x2000, length=50000)
    play("r2-delta6000", 2, delta=0x6000, length=20000)
    play("r1-vol40", 1, vol=0x40)
    play("r1-volff", 1, vol=0xFF)
    play("r3-L", 3, pan=0x80)
    play("r3-R", 3, pan=0x40)
    return sc


SCENES = {
    "fm-alg-sweep": fm_alg_sweep,
    "fm-alg-hard": fm_alg_hard,
    "fm-env": fm_env,
    "fm-pitch": fm_pitch,
    "fm-lfo": fm_lfo,
    "fm-ssgeg": fm_ssgeg,
    "fm-ch3": fm_ch3,
    "fm-pan": fm_pan,
    "ssg-tone": ssg_tone,
    "ssg-env": ssg_env,
    "rhythm": rhythm,
    "adpcm-b": adpcm_b,
}
