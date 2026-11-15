"""Scenes of YM2151 register writes for comparing the two OPM cores (opm-tool.c): the traces are records of 6 bytes
(u32 sample time at 62500 Hz, register, value). Each scene sets up a channel (or eight), keys it on, and keys it off, with the
writes spaced by 40 samples so that neither core's write time matters. Not music: a condition each, the way the OPN comparison's
scenes (scripts/fm-audio/chip-compare/scenes.py) are."""
import struct

RATE = 62500
SCENE_SAMPLES = 100000  # 1.6 s
KON_AT = 4000
KOFF_AT = 62500

OPS = (0, 8, 16, 24)  # the registers' slot offsets: M1 M2 C1 C2 (operators 1 3 2 4)


def reg(ch, base, slot):
    return base + ch + OPS[slot]


def setup(ch=0, alg=7, fb=0, ops=None, kc=0x4a, kf=0, lr=3, pms=0, ams=0, extra=()):
    """The writes of a tone: ops is four dicts (tl ar d1r d2r d1l rr ks mul dt1 dt2 ame); the unlisted are a plain organ."""
    writes = [(0x20 + ch, (lr << 6) | (fb << 3) | alg), (0x28 + ch, kc), (0x30 + ch, kf << 2), (0x38 + ch, (pms << 4) | ams)]
    default = dict(tl=127, ar=31, d1r=0, d2r=0, d1l=0, rr=7, ks=0, mul=1, dt1=0, dt2=0, ame=0)
    carriers = {0: (3,), 1: (3,), 2: (3,), 3: (3,), 4: (2, 3), 5: (1, 2, 3), 6: (1, 2, 3), 7: (0, 1, 2, 3)}[alg]
    for s in range(4):
        o = dict(default)
        if s in carriers:
            o['tl'] = 0
        o.update((ops or [{}] * 4)[s])
        writes += [
            (reg(ch, 0x40, s), (o['dt1'] << 4) | o['mul']), (reg(ch, 0x60, s), o['tl']), (reg(ch, 0x80, s), (o['ks'] << 6) | o['ar']),
            (reg(ch, 0xa0, s), (o['ame'] << 7) | o['d1r']), (reg(ch, 0xc0, s), (o['dt2'] << 6) | o['d2r']), (reg(ch, 0xe0, s), (o['d1l'] << 4) | o['rr']),
        ]
    return writes + list(extra)


def scene(name, groups):
    """groups: lists of writes (the setup of each channel); keyed on together at KON_AT (mask 0x78 | channel), off at KOFF_AT."""
    trace, t = [], 100
    for group in groups:
        for r, v in group:
            trace.append((t, r, v & 255))
            t += 40
    channels = sorted({r - 0x20 for g in groups for r, _ in g if 0x20 <= r < 0x28})
    for ch in channels:
        trace.append((KON_AT + 40 * ch, 0x08, 0x78 | ch))
    for ch in channels:
        trace.append((KOFF_AT + 40 * ch, 0x08, ch))
    return name, sorted(trace, key=lambda x: x[0])


def scenes():
    out = [
        scene('sine', [setup()]),
        scene('sine-high', [setup(kc=0x7e)]),
        scene('sine-low', [setup(kc=0x04)]),
        scene('mul-dt', [setup(ops=[{}, {}, {}, dict(mul=3, dt1=3, dt2=2)])]),
    ]
    for alg in range(8):
        ops = [dict(tl=30, mul=3, d1r=6, d1l=3), dict(tl=40, mul=5, d1r=8, d1l=4, dt1=1), dict(tl=20, mul=2, d1r=5, d1l=2), dict(tl=0, mul=1, d1r=3, d2r=2, d1l=2, rr=8, dt2=1)]
        out.append(scene(f'alg{alg}-fb4', [setup(alg=alg, fb=4, ops=ops)]))
    out.append(scene('fb7', [setup(alg=0, fb=7, ops=[dict(tl=20), dict(tl=127), dict(tl=127), dict(tl=0)])]))
    for ar in (4, 8, 12, 20, 28):
        out.append(scene(f'attack-{ar}', [setup(ops=[{}, {}, {}, dict(ar=ar, d1r=10, d1l=5, rr=9)])]))
    for d in (6, 14, 22, 31):
        out.append(scene(f'decay-{d}', [setup(ops=[{}, {}, {}, dict(d1r=d, d1l=7, d2r=min(d, 20), rr=5)])]))
    for rr in (1, 5, 10, 15):
        out.append(scene(f'release-{rr}', [setup(ops=[{}, {}, {}, dict(rr=rr)])]))
    out.append(scene('keyscale', [setup(kc=0x7a, ops=[{}, {}, {}, dict(ks=3, ar=14, d1r=12, d1l=6)])]))
    for wave in range(4):
        for pms, ams in ((5, 0), (0, 3), (7, 3)):
            ex = [(0x18, 0xa0), (0x19, 0x80 | 0x40), (0x19, 0x7f), (0x1b, wave)]
            out.append(scene(f'lfo-w{wave}-pms{pms}-ams{ams}', [setup(pms=pms, ams=ams, ops=[{}, {}, {}, dict(ame=1 if ams else 0)], extra=ex)]))
    out.append(scene('lfo-slow', [setup(pms=4, ams=0, extra=[(0x18, 0x20), (0x19, 0xff), (0x1b, 0)])]))
    for nfrq in (0, 10, 20, 31):
        out.append(scene(f'noise-{nfrq}', [setup(ch=7, alg=7, ops=[{}, {}, {}, dict(ar=31, d1r=0)], extra=[(0x0f, 0x80 | nfrq)])]))
    voices = [setup(ch=c, alg=c, kc=0x4a + c * 3, ops=[dict(tl=26, mul=1 + c % 4), dict(tl=34, mul=2), dict(tl=22, mul=3), dict(tl=int(c * 3), mul=1, d1r=4, d1l=3)], lr=(1, 2, 3)[c % 3]) for c in range(8)]
    out.append(scene('eight-channels', voices))
    return out


def write_trace(path, trace):
    with open(path, 'wb') as f:
        for t, r, v in trace:
            f.write(struct.pack('<IBB', t, r, v))
