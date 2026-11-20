"""Makes the small songs of the register-log engine's tests (VGM, VGZ, S98, GYM, DRO) from the registers they write. Each is a few hundred bytes, made here so the
test says what is in them: `python3 -I make_fixtures.py <out-dir>` writes the same bytes every time (gzip is written with mtime 0).
"""
import gzip
import struct
import sys
import zlib
from pathlib import Path


def u32(v):
    return struct.pack("<I", v)


def u16(v):
    return struct.pack("<H", v)


# ---- what the chips are told (a note on each)

def opn_note(w, port=0, ch=0, fnum=0x28D, block=4, alg=7):
    """w(port, reg, val). A sine on the channel `ch` (0..2 of the port): only the first operator is audible."""
    for k, tl in zip(range(4), (0x20, 0x7F, 0x7F, 0x7F)):
        w(port, 0x30 + ch + 4 * k, 0x01)
        w(port, 0x40 + ch + 4 * k, tl)
        w(port, 0x50 + ch + 4 * k, 0x1F)
        w(port, 0x60 + ch + 4 * k, 0x00)
        w(port, 0x70 + ch + 4 * k, 0x00)
        w(port, 0x80 + ch + 4 * k, 0x0F)
        w(port, 0x90 + ch + 4 * k, 0x00)
    w(port, 0xB0 + ch, alg)
    w(port, 0xB4 + ch, 0xC0)
    w(port, 0xA4 + ch, (block << 3) | (fnum >> 8))
    w(port, 0xA0 + ch, fnum & 0xFF)


def opm_note(w, ch=0):
    for k, tl in zip(range(4), (0x20, 0x7F, 0x7F, 0x7F)):
        w(0, 0x40 + ch + 8 * k, 0x01)
        w(0, 0x60 + ch + 8 * k, tl)
        w(0, 0x80 + ch + 8 * k, 0x1F)
        w(0, 0xA0 + ch + 8 * k, 0x00)
        w(0, 0xC0 + ch + 8 * k, 0x00)
        w(0, 0xE0 + ch + 8 * k, 0x0F)
    w(0, 0x20 + ch, 0xC7)
    w(0, 0x28 + ch, 0x4A)  # A4 at 3.579545 MHz
    w(0, 0x30 + ch, 0x00)
    w(0, 0x08, 0x78 | ch)


def opl_note(w, port=0, ch=0):
    mod = (0, 1, 2, 8, 9, 10, 16, 17, 18)[ch]
    car = mod + 3
    w(port, 0x01, 0x20)
    w(port, 0x20 + mod, 0x21)
    w(port, 0x20 + car, 0x21)
    w(port, 0x40 + mod, 0x3F)
    w(port, 0x40 + car, 0x08)
    w(port, 0x60 + mod, 0xF0)
    w(port, 0x60 + car, 0xF0)
    w(port, 0x80 + mod, 0x0F)
    w(port, 0x80 + car, 0x0F)
    w(port, 0xC0 + ch, 0x31)
    w(port, 0xA0 + ch, 0x41)
    w(port, 0xB0 + ch, 0x32)  # key on, block 4, fnum 0x241 >> 8 = 2


def opll_note(w, ch=0):
    w(0, 0x30 + ch, 0x10)  # instrument 1, volume 0
    w(0, 0x10 + ch, 0x91)
    w(0, 0x20 + ch, 0x18)  # key on, block 4, fnum hi 0


def ssg_note(w, base=0, vol=0x0F, period=254):
    w(0, base + 0, period & 0xFF)
    w(0, base + 1, period >> 8)
    w(0, base + 7, 0x38)
    w(0, base + 8, vol)


def sn_note(out, stereo=None):
    if stereo is not None:
        out(0x4F, stereo)
    out(0x50, 0x90)
    out(0x50, 0x8E)
    out(0x50, 0x0F)


# ---- VGM

def gd3(track="Song", game="Game", system="System", author="Author", date="2026", conv="conv", notes="notes", track_jp="", game_jp="", system_jp="", author_jp=""):
    strings = [track, track_jp, game, game_jp, system, system_jp, author, author_jp, date, conv, notes]
    body = b"".join(s.encode("utf-16-le") + b"\0\0" for s in strings)
    return b"Gd3 " + u32(0x100) + u32(len(body)) + body


def build_vgm(clocks, body, loop_at=None, version=0x171, gd3_tag=None, total=None):
    """body: bytes of commands (0x66 is added here). loop_at: offset in body where the loop starts."""
    stream = body + b"\x66"
    hdr = bytearray(0x100)
    hdr[0:4] = b"Vgm "
    hdr[8:12] = u32(version)
    hdr[0x34:0x38] = u32(0x100 - 0x34)
    for off, v in clocks.items():
        hdr[off:off + 4] = u32(v)
    if loop_at is not None:
        hdr[0x1C:0x20] = u32(0x100 + loop_at - 0x1C)
    out = bytes(hdr) + stream
    if gd3_tag is not None:
        hdr[0x14:0x18] = u32(len(out) - 0x14)
        out = bytes(hdr) + stream + gd3_tag
    hdr[4:8] = u32(len(out) - 4)
    if total is not None:
        hdr[0x18:0x1C] = u32(total)
    return bytes(hdr) + out[0x100:]


def cmds():
    chunks = []

    class C:
        def add(self, *bs):
            chunks.append(bytes(bs))

        def raw(self, b):
            chunks.append(b)

        def wait(self, n):
            while n > 0:
                m = min(n, 0xFFFF)
                chunks.append(b"\x61" + u16(m))
                n -= m

        def bytes(self):
            return b"".join(chunks)

        def pos(self):
            return sum(len(c) for c in chunks)
    return C()


def vgm_ym2612_sn():
    c = cmds()
    opn_note(lambda p, r, v: c.add(0x52 + p, r, v))
    sn_note(lambda cmd, v: c.add(cmd, v))
    c.add(0x52, 0x28, 0xF0)
    loop = c.pos()
    c.wait(22050)
    c.add(0x52, 0x28, 0x00)
    c.wait(11025)
    c.add(0x50, 0x9F)
    return build_vgm({0x0C: 3579545, 0x2C: 7670454}, c.bytes(), loop_at=loop, gd3_tag=gd3("Test song", "Test game", "Mega Drive", "Nobody", track_jp="テスト"), total=22050 + 11025)


def vgm_dual_sn_ay():
    c = cmds()
    c.add(0x50, 0x90); c.add(0x50, 0x8E); c.add(0x50, 0x0F)
    c.add(0x30, 0x90); c.add(0x30, 0x8D); c.add(0x30, 0x0F)  # the second PSG: a different tone
    for r, v in ((0, 0xFE), (1, 0), (7, 0x38), (8, 0x0F)):
        c.add(0xA0, r, v)
    for r, v in ((0, 0xFE), (1, 0), (7, 0x38), (8, 0x0F)):
        c.add(0xA0, 0x80 | r, v)
    c.wait(22050)
    return build_vgm({0x0C: 3579545 | 0x40000000, 0x74: 1789773 | 0x40000000}, c.bytes())


def vgm_pcm():
    """YM2612 with a data block of PCM, the DAC on, and 0x8n writes."""
    c = cmds()
    c.add(0x52, 0x2B, 0x80)
    data = bytes((128 + (100 if (i // 4) % 2 else -100)) & 0xFF for i in range(2048))
    c.raw(b"\x67\x66\x00" + u32(len(data)) + data)
    for _ in range(300):
        c.add(0x80 + 3)
    c.add(0xE0, 0, 0, 0, 0)
    for _ in range(100):
        c.add(0x81)
    # a stream of the same data at 44100 Hz (one write a frame)
    c.add(0x90, 0, 0x02, 0x00, 0x2A)
    c.add(0x91, 0, 0x00, 0x01, 0x00)
    c.raw(b"\x92\x00" + u32(22050))
    c.raw(b"\x93\x00" + u32(0) + b"\x01" + u32(1000))
    c.wait(22050)
    return build_vgm({0x2C: 7670454}, c.bytes())


def vgm_chip(clock_off, clock, writer):
    c = cmds()
    writer(c)
    c.wait(22050)
    return build_vgm({clock_off: clock}, c.bytes())


def vgm_opn():
    return vgm_chip(0x44, 3993600, lambda c: (opn_note(lambda p, r, v: c.add(0x55, r, v), ch=0), c.add(0x55, 0x28, 0xF0), ssg_note(lambda p, r, v: c.add(0x55, r, v))))


def vgm_opna():
    def w(c):
        opn_note(lambda p, r, v: c.add(0x56 + p, r, v), port=0, ch=0)
        opn_note(lambda p, r, v: c.add(0x56 + p, r, v), port=1, ch=1)
        c.add(0x56, 0x28, 0xF0)
        c.add(0x56, 0x28, 0xF5)
        ssg_note(lambda p, r, v: c.add(0x56, r, v))
        c.add(0x56, 0x11, 0x3F)  # rhythm total level
        c.add(0x56, 0x18, 0xDF)  # the bass drum: both ears, the loudest
        c.add(0x56, 0x10, 0x01)  # the bass drum
    return vgm_chip(0x48, 7987200, w)


def vgm_opnb():
    def w(c):
        rom = bytes((i * 7) & 0xFF for i in range(4096))
        c.raw(b"\x67\x66\x82" + u32(8 + len(rom)) + u32(len(rom)) + u32(0) + rom)
        opn_note(lambda p, r, v: c.add(0x58 + p, r, v), port=0, ch=1)
        c.add(0x58, 0x28, 0xF1)
        c.add(0x59, 0x00, 0x01)  # an ADPCM-A channel
    return vgm_chip(0x4C, 8000000, w)


def vgm_opm():
    return vgm_chip(0x30, 3579545, lambda c: opm_note(lambda p, r, v: c.add(0x54, r, v)))


def vgm_opll():
    return vgm_chip(0x10, 3579545, lambda c: opll_note(lambda p, r, v: c.add(0x51, r, v)))


def vgm_opl2():
    return vgm_chip(0x50, 3579545, lambda c: opl_note(lambda p, r, v: c.add(0x5A, r, v)))


def vgm_opl3():
    return vgm_chip(0x5C, 14318180, lambda c: (c.add(0x5F, 0x05, 0x01), opl_note(lambda p, r, v: c.add(0x5E + p, r, v), port=1, ch=0)))


def vgm_unsupported():
    """A Game Boy and a NES: chips that are not played (and an AY that is)."""
    c = cmds()
    for r, v in ((0, 0xFE), (1, 0), (7, 0x38), (8, 0x0F)):
        c.add(0xA0, r, v)
    c.add(0xB3, 0x16, 0x80)
    c.add(0xB4, 0x15, 0x0F)
    c.wait(11025)
    return build_vgm({0x74: 1789773, 0x80: 4194304, 0x84: 1789772}, c.bytes())


def vgm_ref_sn():
    """What reference.sh gives emu76489: two tones, the second a little quieter."""
    c = cmds()
    for b in (0x90, 0x8E, 0x0F, 0xB4, 0xA8, 0x0A):  # tone 1: 254, att 0; tone 2: 168 (0xA8 and 0x0A), att 4
        c.add(0x50, b)
    c.wait(44100)
    return build_vgm({0x0C: 3579545}, c.bytes())


def vgm_ref_ay():
    """What reference.sh gives emu2149: two tones, and a triangle envelope on the third."""
    c = cmds()
    for r, v in ((0, 0xFE), (1, 0), (2, 0xC8), (3, 0), (4, 0x40), (5, 0), (7, 0x38), (8, 0x0F), (9, 0x0A), (10, 0x10), (11, 0x00), (12, 0x04), (13, 0x0A)):
        c.add(0xA0, r, v)
    c.wait(44100)
    return build_vgm({0x74: 1789773}, c.bytes())


def vgm_ref_opn2():
    c = cmds()
    opn_note(lambda p, r, v: c.add(0x52 + p, r, v))
    c.add(0x52, 0x28, 0xF0)
    c.wait(44100)
    return build_vgm({0x2C: 7670454}, c.bytes())


# ---- S98 (version 3: two devices)

def s98_v3():
    body = cmds()
    # device 0 is the OPNA (commands 0 and 1), device 1 the OPM (commands 2)
    opn_note(lambda p, r, v: body.add(p, r, v), port=0, ch=0)
    body.add(0, 0x28, 0xF0)
    opm_note(lambda p, r, v: body.add(2, r, v))
    body.add(0xFE, 0x7E)  # 128 ticks
    body.add(0xFF)
    loop = body.pos()
    body.add(0xFE, 0xFE, 0x01)
    body.add(0xFD)
    devices = struct.pack("<IIII", 4, 7987200, 0, 0) + struct.pack("<IIII", 5, 3579545, 0, 0)
    tag = b"[S98]\ntitle=Test title\nartist=Someone\ngame=A game\n"
    dump_at = 0x20 + len(devices)
    data = body.bytes()
    tag_at = dump_at + len(data)
    head = b"S983" + u32(10) + u32(1000) + u32(0) + u32(tag_at) + u32(dump_at) + u32(dump_at + loop) + u32(2) + devices
    return head + data + tag


def s98_v1():
    body = cmds()
    opn_note(lambda p, r, v: body.add(p, r, v))
    body.add(0, 0x28, 0xF0)
    body.add(0xFE, 0xF4, 0x03)
    body.add(0xFD)
    dump_at = 0x20
    head = b"S980" + u32(10) + u32(1000) + u32(0) + u32(0) + u32(dump_at) + u32(0) + u32(0)
    return head + body.bytes()


# ---- GYM

def gym_raw():
    out = bytearray()

    def w(p, r, v):
        out.extend(bytes([1 + p, r, v]))
    opn_note(w)
    out.extend(bytes([1, 0x28, 0xF0]))
    out.extend(bytes([3, 0x90, 3, 0x8E, 3, 0x0F]))
    for _ in range(30):
        out.append(0)
    out.extend(bytes([1, 0x28, 0x00]))
    for _ in range(10):
        out.append(0)
    return bytes(out)


def gymx():
    raw = gym_raw()
    head = bytearray(0x1AC)
    head[0:4] = b"GYMX"
    for off, s in ((4, b"Song"), (0x24, b"Game"), (0x44, b"Pub"), (0x64, b"Gens"), (0x84, b"Dumper"), (0xA4, b"A comment")):
        head[off:off + len(s)] = s
    head[0x1A4:0x1A8] = u32(10)
    packed = zlib.compress(raw, 9)
    head[0x1A8:0x1AC] = u32(len(packed))  # the size of the rest of the file when it is zlib-compressed (the packed size)
    return bytes(head) + packed


# ---- DRO

def _escaped(out):
    return lambda p, r, v: out.extend(bytes([4, r, v]) if r <= 4 else bytes([r, v]))


def dro_v1(hw=0):
    out = bytearray()
    opl_note(_escaped(out))
    out.extend(bytes([1]) + u16(999))
    if hw == 2:
        out.append(3)  # the second chip
        opl_note(_escaped(out), ch=1)
        out.extend(bytes([0, 99]))
    out.extend(bytes([0, 9]))
    head = b"DBRAWOPL" + u16(0) + u16(1) + u32(1100) + u32(len(out)) + bytes([hw, 0, 0, 0])
    return head + bytes(out)


def dro_v2(hw=0):
    regs = (0x01, 0x20, 0x23, 0x40, 0x43, 0x60, 0x63, 0x80, 0x83, 0xC0, 0xA0, 0xB0, 0xBD)
    codemap = bytes(regs)
    idx = {r: i for i, r in enumerate(regs)}
    pairs = bytearray()
    short, long_ = 0x7E, 0x7F

    def w(chip, r, v):
        pairs.extend(bytes([idx[r] | (0x80 if chip else 0), v]))
    opl_note(lambda p, r, v: w(0, r, v))
    pairs.extend(bytes([long_, 3]))  # 1024 ms
    pairs.extend(bytes([short, 99]))
    head = b"DBRAWOPL" + u16(2) + u16(0) + u32(len(pairs) // 2) + u32(1124) + bytes([hw, 0, 0, short, long_, len(codemap)]) + codemap
    return head + bytes(pairs)


def vgz_bomb():
    """A gzip that unpacks to 30 MiB of zeros (it must be refused as too big): a few dozen KiB."""
    return gzip.compress(bytes(30 * 1024 * 1024), 9, mtime=0)


FILES = {
    "ref-sn.vgm": vgm_ref_sn,
    "ref-ay.vgm": vgm_ref_ay,
    "ref-opn2.vgm": vgm_ref_opn2,
    "ym2612-sn.vgm": vgm_ym2612_sn,
    "dual-sn-ay.vgm": vgm_dual_sn_ay,
    "pcm.vgm": vgm_pcm,
    "opn.vgm": vgm_opn,
    "opna.vgm": vgm_opna,
    "opnb.vgm": vgm_opnb,
    "opm.vgm": vgm_opm,
    "opll.vgm": vgm_opll,
    "opl2.vgm": vgm_opl2,
    "opl3.vgm": vgm_opl3,
    "unsupported.vgm": vgm_unsupported,
    "v3.s98": s98_v3,
    "v1.s98": s98_v1,
    "raw.gym": gym_raw,
    "x.gym": gymx,
    "opl2-v1.dro": lambda: dro_v1(0),
    "dual-v1.dro": lambda: dro_v1(2),
    "opl2-v2.dro": lambda: dro_v2(0),
}


def main(out_dir):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for name, make in FILES.items():
        (out / name).write_bytes(make())
    (out / "bomb.vgz").write_bytes(vgz_bomb())
    (out / "ym2612-sn.vgz").write_bytes(gzip.compress((out / "ym2612-sn.vgm").read_bytes(), 9, mtime=0))


if __name__ == "__main__":
    main(sys.argv[1])
