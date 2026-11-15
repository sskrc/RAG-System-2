"""A register trace: the writes a driver makes to the YM2608, (frame, register, value), and what to do with one.

The text format is the one libopna-tool.c and ymfm-tool.cpp read:

    fm-rtrace 1
    # clock 7987200
    # frames 1664010
    <frame> <register hex> <value hex>        one per line, frames never going back

A write at frame t is applied before frame t is made. A frame is one sample of the FM part: 7987200 / 144 =
55466.67 Hz (libopna calls it 55467). Registers 0x000-0x0ff are the first bank of the chip, 0x100-0x1ff the second.

Everything here is plain Python (standard library only); the numbers come from analyze.py.
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field

CLOCK = 7987200
RATE = CLOCK / 144.0  # the chip's FM rate, the rate of a frame

# The register map of the YM2608, as the two cores read it.
SSG = range(0x00, 0x10)
RHYTHM = range(0x10, 0x20)
ADPCM_B = range(0x100, 0x111)


def part_of(reg: int) -> str:
    """Which part of the chip a register belongs to: ssg, rhythm, adpcm_b, fm (the rest, the timers included)."""
    if reg in SSG:
        return "ssg"
    if reg in RHYTHM:
        return "rhythm"
    if reg in ADPCM_B:
        return "adpcm_b"
    return "fm"


@dataclass
class Trace:
    frames: int
    records: list[tuple[int, int, int]] = field(default_factory=list)
    comments: dict[str, str] = field(default_factory=dict)

    def add(self, frame: int, reg: int, val: int) -> None:
        self.records.append((int(frame), int(reg), int(val) & 0xFF))

    def text(self) -> str:
        out = ["fm-rtrace 1", f"# clock {CLOCK}", f"# frames {self.frames}"]
        out += [f"# {k} {v}" for k, v in self.comments.items() if k not in ("clock", "frames")]
        out += [f"{t} {r:x} {v:x}" for t, r, v in self.records]
        return "\n".join(out) + "\n"

    def sha256(self) -> str:
        return hashlib.sha256(self.text().encode()).hexdigest()

    def copy(self) -> "Trace":
        return Trace(self.frames, list(self.records), dict(self.comments))


def parse(text: str) -> Trace:
    lines = text.splitlines()
    if not lines or not lines[0].startswith("fm-rtrace 1"):
        raise ValueError("not a trace")
    trace = Trace(frames=0)
    last = 0
    for line in lines[1:]:
        if not line:
            continue
        if line.startswith("#"):
            parts = line[1:].split(None, 1)
            if len(parts) == 2:
                trace.comments[parts[0]] = parts[1]
            continue
        t, r, v = line.split()
        t, r, v = int(t), int(r, 16), int(v, 16)
        if t < last:
            raise ValueError(f"the trace goes back at frame {t}")
        last = t
        trace.records.append((t, r, v))
    trace.frames = int(trace.comments.get("frames", last))
    return trace


def load(path: str) -> Trace:
    with open(path, encoding="utf-8") as f:
        return parse(f.read())


def save(trace: Trace, path: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        f.write(trace.text())


# ---- filters: what a mute mask does, done to the trace so that both cores get the same one --------------------

def keep_parts(trace: Trace, parts: set[str]) -> Trace:
    """Only the writes of the given parts (and the writes the sound of an FM part needs, when 'fm' is among them)."""
    out = Trace(trace.frames, [], dict(trace.comments))
    for t, r, v in trace.records:
        if part_of(r) in parts:
            out.records.append((t, r, v))
    return out


def fm_channel_of_keyon(val: int) -> int | None:
    """The channel (0-5) a write of register 0x28 turns on or off, or None for the value that names none."""
    c = val & 3
    if c == 3:
        return None
    return c + (3 if val & 4 else 0)


def only_fm_channel(trace: Trace, channel: int) -> Trace:
    """Everything, but the key-on bits of the other five channels are taken away (they never sound)."""
    out = Trace(trace.frames, [], dict(trace.comments))
    for t, r, v in trace.records:
        if r == 0x28:
            ch = fm_channel_of_keyon(v)
            if ch is not None and ch != channel:
                v &= 0x0F
        out.records.append((t, r, v))
    return out


def only_rhythm(trace: Trace, drum_mask: int) -> Trace:
    """The rhythm part, the drums of drum_mask only (bit d is drum d: BD SD TOP HH TOM RIM)."""
    out = Trace(trace.frames, [], dict(trace.comments))
    for t, r, v in trace.records:
        if r == 0x10:
            keep = v & drum_mask & 0x3F
            if not keep:
                continue
            v = (v & 0x80) | keep
        elif r not in RHYTHM:
            continue
        out.records.append((t, r, v))
    return out


def strip_lfo(trace: Trace) -> Trace:
    """What the chip would hear if it had no hardware LFO: register 0x22 forced to 0, the PMS/AMS bits of 0xb4-0xb6
    (and 0x1b4-0x1b6) cleared, the AM-enable bit (bit 7) of 0x60-0x6f (0x160-0x16f) cleared."""
    out = Trace(trace.frames, [], dict(trace.comments))
    for t, r, v in trace.records:
        low = r & 0xFF
        if r == 0x22:
            v = 0
        elif 0xB4 <= low <= 0xB6 and r < 0x200:
            v &= 0xC0
        elif 0x60 <= low <= 0x6F and r < 0x200:
            v &= 0x7F
        out.records.append((t, r, v))
    return out


def strip_ssg_eg(trace: Trace) -> Trace:
    """Registers 0x90-0x9f (0x190-0x19f) forced to 0 (SSG-EG off)."""
    out = Trace(trace.frames, [], dict(trace.comments))
    for t, r, v in trace.records:
        if 0x90 <= (r & 0xFF) <= 0x9F and r < 0x200:
            v = 0
        out.records.append((t, r, v))
    return out


def slice_frames(trace: Trace, start: int, end: int) -> Trace:
    """The writes before `end`, the frame range being measured later: a trace cannot be cut in the middle (the state is
    in the chip), so only the end is cut; the caller measures [start, end)."""
    out = Trace(min(end, trace.frames), [], dict(trace.comments))
    for t, r, v in trace.records:
        if t < end:
            out.records.append((t, r, v))
    return out


# ---- what a trace uses (for the frequency of features in a song) -----------------------------------------------

def features(trace: Trace) -> dict[str, int]:
    """How often a song asks for each thing the chip can do. A count of writes that matter, not of all writes."""
    n: dict[str, int] = {}

    def bump(key: str, k: int = 1) -> None:
        n[key] = n.get(key, 0) + k

    lfo_on = False
    am_ops = set()
    pms_ams = {}
    for t, r, v in trace.records:
        low, hi = r & 0xFF, r >> 8
        bump("writes")
        if r == 0x22:
            if v & 8:
                bump("lfo_on_writes")
            lfo_on = bool(v & 8)
        elif r == 0x28:
            ch = fm_channel_of_keyon(v)
            if ch is not None and (v & 0xF0):
                bump("fm_keyon")
                if lfo_on:
                    bump("fm_keyon_with_lfo_on")
                if pms_ams.get(ch, 0) & 0x07:
                    bump("fm_keyon_with_pms")
                if pms_ams.get(ch, 0) & 0x30:
                    bump("fm_keyon_with_ams")
        elif 0xB4 <= low <= 0xB6 and r < 0x200:
            pms_ams[low - 0xB4 + 3 * hi] = v & 0x37
            if v & 0x07:
                bump("pms_nonzero_writes")
            if v & 0x30:
                bump("ams_nonzero_writes")
        elif 0x60 <= low <= 0x6F and r < 0x200 and (low & 3) != 3:
            if v & 0x80:
                bump("am_enable_writes")
        elif 0x90 <= low <= 0x9F and r < 0x200 and (low & 3) != 3:
            if v & 0x0F:
                bump("ssg_eg_nonzero_writes")
        elif r == 0x27:
            # bits 7-6: 00 normal, 01 channel 3 with a frequency for each operator, 10 CSM (the timer A keys it on), 11 both
            if v & 0x40:
                bump("ch3_special_writes")
            if v & 0x80:
                bump("ch3_csm_writes")
        elif r in (0x2D, 0x2E, 0x2F):
            bump("prescaler_writes")
        elif r < 0x10:
            if r in (0x0D,):
                bump("ssg_env_shape_writes")
            if r in (0x00, 0x01, 0x02, 0x03, 0x04, 0x05):
                bump("ssg_tone_period_writes")
            if r == 0x06:
                bump("ssg_noise_period_writes")
            if r in (0x08, 0x09, 0x0A) and v & 0x10:
                bump("ssg_env_volume_writes")
        elif r == 0x10:
            if v & 0x3F and not v & 0x80:
                bump("rhythm_keyon")
        elif r == 0x100 and v & 0x80:
            bump("adpcm_b_start")
        elif r == 0x108:
            bump("adpcm_b_data_writes")
    return n
