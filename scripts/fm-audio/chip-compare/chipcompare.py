#!/usr/bin/env python3
"""F2e-1: play the same register trace into libopna and ymfm and measure the difference.

    python3 -I scripts/fm-audio/chip-compare/chipcompare.py prepare      # unpack the two pinned upstreams, patch, build the two tools
    python3 -I scripts/fm-audio/chip-compare/chipcompare.py selftest     # the tools agree with the project's golden PCM and the F4 ROM check
    python3 -I scripts/fm-audio/chip-compare/chipcompare.py run [--case NAME ...] [--out FILE]
    python3 -I scripts/fm-audio/chip-compare/chipcompare.py check        # run everything and compare with expected/summary.json
    python3 -I scripts/fm-audio/chip-compare/chipcompare.py cases        # the names of the cases

The big things (the unpacked upstreams, the two programs, the PCM) live in a work directory on disk, never in the
tree and never in /tmp (which is RAM on the machine this was written on): $FM_CHIP_COMPARE_WORK or ~/.cache/fm-chip-compare.
What goes into the tree is small: this script, the C and C++ of the two cores' hosts (libopna-tool.c, ymfm-tool.cpp),
the scenes and songs, the analysis, and expected/summary.json (hashes of the PCM and the numbers).

What the sources are: the tarballs of 98fmplayer and ymfm pinned in apps/fm-audio/engines.json (read from
apps/fm-audio/.cache/upstream, or from the source bundle's copy of it), checked against their sha256, and 98fmplayer is
patched with apps/fm-audio/patches/98fmplayer-safety.patch, as scripts/fm-audio/build-in-container.sh does. Nothing of
either upstream is copied into the tree.

A case is a trace and what to measure on it. A song is run through 98fmplayer's PMD driver on libopna (libopna-tool dump),
which writes down the register writes the driver makes; a scene is a trace made by scenes.py. The same trace goes to
both cores (libopna-tool render, ymfm-tool). A 'stem' is the trace with the other parts taken away (a mute mask done to
the trace, so that both cores get the same thing): fm, ssg, rhythm, adpcm_b, and each FM channel alone.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE))

import rtrace  # noqa: E402
import scenes  # noqa: E402

APP = ROOT / "apps/fm-audio"
FIXTURES = ROOT / "scripts/fm-audio/pmd-test/fixtures"
ROM_IMAGE = APP / "rhythm/ym2608-rhythm-cc0.bin"
EXPECTED = HERE / "expected/summary.json"
EXPECTED_NUKED = HERE / "expected/nuked-summary.json"
NUKED = json.loads((HERE / "nuked.json").read_text())
WORK = Path(os.environ.get("FM_CHIP_COMPARE_WORK", Path.home() / ".cache/fm-chip-compare"))
RATE = 55467  # frames per second, as PMD and the project's golden count them
# ymfm's time for a register write, in its output samples (8 master clocks = 1 us): the chip is busy 32 x 6 clocks after a
# write (fm-music-viewer-f2e1-2026-11-14.md, "Time inside a frame"). 0 plays the trace as written, every write of a frame at once.
YMFM_WRITE_GAP = int(os.environ.get("FM_CHIP_COMPARE_GAP", "24"))
# ymfm's SSG is louder than libopna's by 13.98 dB (a constant, measured on the 'pmd-ssg' case with gain 1: its units are its own,
# the level of the PC-9801-86 board is libopna's). The runs use this gain so that the shapes of the two SSGs are compared at
# one level; the 'gain1' runs of the SSG cases are the native one.
YMFM_SSG_GAIN = float(os.environ.get("FM_CHIP_COMPARE_SSG_GAIN", "0.2"))

GCC_FLAGS = ["-O2", "-std=gnu11", "-DLIBOPNA_ENABLE_LEVELDATA", "-Wall", "-fno-fast-math"]
GXX_FLAGS = ["-O2", "-std=c++17", "-Wall", "-ffp-contract=off", "-fno-fast-math"]
LIBOPNA_SOURCES = [
    "common/fmplayer_work_opna.c", "fmdriver/fmdriver_common.c", "fmdriver/fmdriver_pmd.c", "fmdriver/ppz8.c",
    "libopna/opna.c", "libopna/opnafm.c", "libopna/opnaadpcm.c", "libopna/opnadrum.c", "libopna/opnassg.c",
    "libopna/opnassg-sinc-c.c", "libopna/opnatimer.c", "tonedata/tonedata.c",
]
YMFM_SOURCES = ["src/ymfm_opn.cpp", "src/ymfm_adpcm.cpp", "src/ymfm_ssg.cpp"]
NUKED_SOURCES = ["ym3438.c"]
# Nuked's time for a write, in its cycles (master clock / 6): 32 cycles = 192 master clocks = 24 us, ymfm-tool's gap
NUKED_WRITE_GAP = int(os.environ.get("FM_CHIP_COMPARE_NUKED_GAP", "32"))
# Nuked's output is a 9-bit DAC summed over 24 cycles (each channel in 3 of 4): this gain makes a full-level sine the size of libopna's
NUKED_GAIN = 16.0 / 3.0


# ---- the two upstreams and the two tools -------------------------------------------------------------------------

def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def engines() -> dict:
    return json.loads((APP / "engines.json").read_text())


def tarball_path(up: dict, name: str) -> Path:
    base = f"{name}-{up['commit'][:12]}.tar.gz"
    for d in (APP / ".cache/upstream", APP / "sources/apps/fm-audio/.cache/upstream"):
        if (d / base).exists():
            return d / base
    raise SystemExit(f"{base} is not in apps/fm-audio/.cache/upstream (python3 scripts/fm-audio/fm_audio.py fetch fetches it)")


def prepare_upstream(name: str) -> Path:
    up = engines()["upstreams"][name]
    tar = tarball_path(up, name)
    if sha256_file(tar) != up["sha256"]:
        raise SystemExit(f"{tar}: the sha256 is not the pinned one")
    dest = WORK / "up" / name
    stamp = dest / ".prepared"
    patch_hashes = [p["sha256"] for p in up.get("patches", [])]
    want = json.dumps({"sha256": up["sha256"], "patches": patch_hashes})
    if stamp.exists() and stamp.read_text() == want:
        return dest
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with tarfile.open(tar) as t:
        for m in t.getmembers():
            parts = Path(m.name).parts[1:]  # the tarball has one directory
            if not parts or m.islnk() or m.issym() or ".." in parts:
                continue
            m.name = str(Path(*parts))
            t.extract(m, dest, filter="data")
    for p in up.get("patches", []):
        patch = APP / p["path"]
        if sha256_file(patch) != p["sha256"]:
            raise SystemExit(f"{patch}: not the pinned patch")
        subprocess.run(["patch", "-p1", "-s", "-d", str(dest), "-i", str(patch)], check=True)
    stamp.write_text(want)
    return dest


def tool_paths() -> tuple[Path, Path]:
    return WORK / "build/libopna-tool", WORK / "build/ymfm-tool"


def nuked_tool_path() -> Path:
    return WORK / "build/nuked-tool"


def prepare_nuked() -> Path:
    """The pinned Nuked-OPN2 (nuked.json), downloaded once into the work directory and checked (sha256 of the tarball and of
    the license text) before it is unpacked. It is not in the tree: the tool holds the commit and the hashes, as for ymfm."""
    import urllib.request
    dl = WORK / "dl"
    dl.mkdir(parents=True, exist_ok=True)
    tar = dl / f"Nuked-OPN2-{NUKED['commit'][:12]}.tar.gz"
    if not tar.exists():
        with urllib.request.urlopen(NUKED["tarball_url"], timeout=60) as r:
            tar.write_bytes(r.read())
    if sha256_file(tar) != NUKED["sha256"]:
        tar.unlink()
        raise SystemExit("Nuked-OPN2: the tarball is not the pinned one")
    dest = WORK / "up/Nuked-OPN2"
    stamp = dest / ".prepared"
    if stamp.exists() and stamp.read_text() == NUKED["sha256"]:
        return dest
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with tarfile.open(tar) as t:
        for m in t.getmembers():
            parts = Path(m.name).parts[1:]
            if not parts or m.islnk() or m.issym() or ".." in parts:
                continue
            m.name = str(Path(*parts))
            t.extract(m, dest, filter="data")
    if sha256_file(dest / NUKED["license_file"]) != NUKED["license_sha256"]:
        raise SystemExit("Nuked-OPN2: the license text is not the pinned one")
    stamp.write_text(NUKED["sha256"])
    return dest


def prepare() -> None:
    fm = prepare_upstream("98fmplayer")
    ym = prepare_upstream("ymfm")
    (WORK / "build").mkdir(parents=True, exist_ok=True)
    libopna, ymfm = tool_paths()
    subprocess.run(["gcc", *GCC_FLAGS, f"-I{fm}", "-o", str(libopna), str(HERE / "libopna-tool.c"),
                    *[str(fm / s) for s in LIBOPNA_SOURCES], "-lm"], check=True)
    subprocess.run(["g++", *GXX_FLAGS, f"-I{ym / 'src'}", "-o", str(ymfm), str(HERE / "ymfm-tool.cpp"),
                    *[str(ym / s) for s in YMFM_SOURCES]], check=True)
    nk = prepare_nuked()
    subprocess.run(["gcc", "-O2", "-std=gnu11", "-Wall", "-fno-fast-math", f"-I{nk}", "-o", str(nuked_tool_path()), str(HERE / "nuked-tool.c"),
                    *[str(nk / s) for s in NUKED_SOURCES], "-lm"], check=True)
    print(f"built {libopna}, {ymfm} and {nuked_tool_path()}")


# ---- running the tools --------------------------------------------------------------------------------------------

def sha_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def run_tool(cmd: list[str]) -> None:
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def render_both(trace: rtrace.Trace, name: str, rom: bool, ssg_gain: float | None = None) -> tuple[bytes, bytes]:
    """The PCM (int16 stereo, frames x 4 bytes) of libopna and of ymfm for a trace."""
    libopna, ymfm = tool_paths()
    out = WORK / "out"
    out.mkdir(parents=True, exist_ok=True)
    tpath, pa, pb = out / f"{name}.rtrace", out / f"{name}.libopna.pcm", out / f"{name}.ymfm.pcm"
    rtrace.save(trace, str(tpath))
    extra = ["--rom", str(ROM_IMAGE)] if rom else []
    run_tool([str(libopna), "render", str(tpath), "--frames", str(trace.frames), "--pcm", str(pa), *extra])
    run_tool([str(ymfm), str(tpath), "--frames", str(trace.frames), "--pcm", str(pb), "--write-gap", str(YMFM_WRITE_GAP),
              "--ssg-gain", str(YMFM_SSG_GAIN if ssg_gain is None else ssg_gain), *extra])
    a, b = pa.read_bytes(), pb.read_bytes()
    for p in (tpath, pa, pb):
        p.unlink()
    return a, b


def pcm_array(raw: bytes):
    import numpy as np
    return np.frombuffer(raw, dtype="<i2").reshape(-1, 2)


# ---- cases --------------------------------------------------------------------------------------------------------

class Case:
    """A trace, how to make it, and what to measure."""

    def __init__(self, name: str, kind: str, **kw):
        self.name, self.kind = name, kind
        self.kw = kw

    def make(self) -> tuple[rtrace.Trace, list[tuple[str, int, int]], bool, dict]:
        """(trace, segments, needs ROM, info about how it was made)."""
        if self.kind == "scene":
            sc = scenes.SCENES[self.name]()
            sc.trace.records.sort(key=lambda r: r[0])  # stable: the order within a frame is kept
            return sc.trace, sc.segments, sc.rom, {}
        song = self.kw["song"]
        libopna, _ = tool_paths()
        out = WORK / "out"
        out.mkdir(parents=True, exist_ok=True)
        tpath, ppath = out / f"{self.name}.dump.rtrace", out / f"{self.name}.dump.pcm"
        cmd = [str(libopna), "dump", str(song), "--seconds", str(self.kw["seconds"]), "--trace", str(tpath), "--pcm", str(ppath)]
        if self.kw.get("ppc"):
            cmd += ["--ppc", str(self.kw["ppc"])]
        if self.kw.get("rom"):
            cmd += ["--rom", str(ROM_IMAGE)]
        run_tool(cmd)
        trace = rtrace.load(str(tpath))
        trace.comments.pop("source", None)  # a path of this machine
        info = {"driver_pcm_sha256": sha_bytes(ppath.read_bytes())}
        tpath.unlink()
        ppath.unlink()
        return trace, [], bool(self.kw.get("rom")), info


def songs_dir() -> Path:
    d = WORK / "songs"
    subprocess.run(["node", str(HERE / "songs.mjs"), str(d)], check=True, stdout=subprocess.DEVNULL)
    return d


def all_cases() -> list[Case]:
    cases = [
        Case("lofi3", "song", song=FIXTURES / "LOFI3.M2", seconds=30, stems="fm"),
        Case("lofi5", "song", song=FIXTURES / "LOFI5.M2", seconds=20, rom=True, stems="fm+rhythm"),
        Case("pmd-hlfo", "song", song="hlfo", seconds=8, stems="fm", variants=["nolfo"]),
        Case("pmd-ssgeg", "song", song="ssgeg", seconds=8, stems="fm", variants=["noeg"]),
        Case("pmd-ssg", "song", song="ssg", seconds=8, stems="ssg", variants=["gain1"]),
        Case("pmd-adpcm", "song", song="adpcm", seconds=6, ppc=FIXTURES / "TESTPPC.PPC", stems="adpcm"),
    ]
    variants = {"fm-lfo": ["nolfo"], "fm-ssgeg": ["noeg"], "ssg-tone": ["gain1"], "ssg-env": ["gain1"]}
    for n in scenes.SCENES:
        cases.append(Case(n, "scene", variants=variants.get(n, [])))
    return cases


# name -> (what is done to the trace, the gain of ymfm's SSG or None for the usual one, whether the run is also measured
# against the same core without the feature: the 'self' numbers)
VARIANTS = {
    "nolfo": (rtrace.strip_lfo, None, True),
    "noeg": (rtrace.strip_ssg_eg, None, True),
    "gain1": (lambda t: t, 1.0, False),
}


def stems_of(case: Case, trace: rtrace.Trace) -> dict[str, rtrace.Trace]:
    """name -> trace. 'all' always; a song also gets the parts it uses, each FM channel that is keyed alone."""
    stems = {"all": trace}
    spec = case.kw.get("stems", "")
    if "fm" in spec:
        stems["fm"] = rtrace.keep_parts(trace, {"fm"})
        used = sorted({rtrace.fm_channel_of_keyon(v) for t, r, v in trace.records if r == 0x28 and v & 0xF0} - {None})
        for ch in used:
            stems[f"fm-ch{ch + 1}"] = rtrace.only_fm_channel(rtrace.keep_parts(trace, {"fm"}), ch)
    if "ssg" in spec:
        stems["ssg"] = rtrace.keep_parts(trace, {"ssg"})
    if "rhythm" in spec:
        stems["rhythm"] = rtrace.keep_parts(trace, {"rhythm"})
    if "adpcm" in spec:
        stems["adpcm_b"] = rtrace.keep_parts(trace, {"adpcm_b"})
    return stems


def aggregate(segments: dict) -> dict:
    """The middle and the ends of the per-segment numbers, for reading a scene at a glance."""
    import statistics

    def col(key):
        return [w[key] for w in segments.values() if w.get(key) is not None]

    out = {}
    for key in ("level_db", "blk_corr_med", "env_corr", "env_db", "band_rms_db"):
        v = col(key)
        if v:
            out[key] = {"min": round(min(v), 4), "median": round(statistics.median(v), 4), "max": round(max(v), 4), "n": len(v)}
    return out


def measure(case: Case, only_stems: set[str] | None = None) -> dict:
    import analyze
    if case.kind == "song" and isinstance(case.kw["song"], str):
        case.kw["song"] = songs_dir() / f"{case.kw['song']}.m"
    trace, segments, rom, info = case.make()
    result: dict = {"trace_sha256": trace.sha256(), "frames": trace.frames, "writes": len(trace.records),
                    "features": rtrace.features(trace), **info, "runs": {}}
    if segments:
        result["segments"] = [s[0] for s in segments]

    def seg_metrics(aa, bb):
        out = {}
        for label, s, e in segments:
            w = analyze.compare(aa, bb, (s, e))
            w.pop("peaks_a", None)
            w.pop("peaks_b", None)
            out[label] = w
        return out

    for stem_name, stem in stems_of(case, trace).items():
        if only_stems and stem_name not in only_stems:
            continue
        base = None
        for variant in [None, *case.kw.get("variants", [])]:
            transform, gain, with_self = (None, None, False) if variant is None else VARIANTS[variant]
            t = stem if transform is None else transform(stem)
            key = stem_name if variant is None else f"{stem_name}+{variant}"
            a, b = render_both(t, f"{case.name}.{key}".replace("/", "_"), rom, gain)
            aa, bb = pcm_array(a), pcm_array(b)
            run = {"libopna_pcm_sha256": sha_bytes(a), "ymfm_pcm_sha256": sha_bytes(b), "whole": analyze.compare(aa, bb)}
            if segments:
                run["segments"] = seg_metrics(aa, bb)
                run["aggregate"] = aggregate(run["segments"])
            if variant is None:
                base = (aa, bb)
            elif with_self:
                # each core against itself: the LFO (or the SSG-EG) taken out of the trace
                run["self"] = {"libopna_with_vs_without": analyze.compare(base[0], aa),
                               "ymfm_with_vs_without": analyze.compare(base[1], bb)}
                if segments:
                    run["self_segments"] = {
                        label: {"libopna": analyze.compare(base[0], aa, (s, e)), "ymfm": analyze.compare(base[1], bb, (s, e))}
                        for label, s, e in segments}
                    for v in run["self_segments"].values():
                        for core in v.values():
                            core.pop("peaks_a", None)
                            core.pop("peaks_b", None)
            result["runs"][key] = run
    return result


# ---- three cores, the FM part: Nuked-OPN2 is the reference --------------------------------------------------------------

def render_nuked(trace: rtrace.Trace, name: str) -> bytes:
    out = WORK / "out"
    out.mkdir(parents=True, exist_ok=True)
    tpath, pn = out / f"{name}.rtrace", out / f"{name}.nuked.pcm"
    rtrace.save(trace, str(tpath))
    run_tool([str(nuked_tool_path()), str(tpath), "--frames", str(trace.frames), "--pcm", str(pn),
              "--write-gap", str(NUKED_WRITE_GAP), "--gain", str(NUKED_GAIN)])
    n = pn.read_bytes()
    tpath.unlink()
    pn.unlink()
    return n


# the metrics in which a smaller number is nearer (the absolute value for the level), and the one in which a larger one is
NEAR_LOW = ("level_db", "band_rms_db", "env_db", "blk_resid_db_med")
NEAR_HIGH = ("blk_corr_med", "env_corr")
# two numbers closer than this are a tie (the 9-bit DAC of the reference is a floor under what can be told apart)
TIE = {"level_db": 0.1, "band_rms_db": 0.3, "env_db": 0.1, "blk_resid_db_med": 1.5, "blk_corr_med": 0.002, "env_corr": 0.002}


def closeness(segments_a: dict, segments_b: dict) -> dict:
    """For each metric, in how many segments libopna (a) is nearer to Nuked, ymfm (b) is, or neither is by more than TIE."""
    out = {}
    for key in (*NEAR_LOW, *NEAR_HIGH):
        wins = {"libopna": 0, "ymfm": 0, "tie": 0}
        for label, wa in segments_a.items():
            wb = segments_b[label]
            if wa.get(key) is None or wb.get(key) is None:
                continue
            x, y = (abs(wa[key]), abs(wb[key])) if key == "level_db" else (wa[key], wb[key])
            if abs(x - y) <= TIE[key]:
                wins["tie"] += 1
            elif (x < y) if key in NEAR_LOW else (x > y):
                wins["libopna"] += 1
            else:
                wins["ymfm"] += 1
        out[key] = wins
    return out


def nuked_cases() -> list[Case]:
    """The cases that have an FM part, with the stems that are FM alone."""
    keep = ("lofi3", "lofi5", "pmd-hlfo", "pmd-ssgeg", "fm-alg-sweep", "fm-alg-hard", "fm-env", "fm-pitch", "fm-lfo", "fm-ssgeg", "fm-ch3", "fm-pan")
    return [c for c in all_cases() if c.name in keep]


def measure_nuked(case: Case) -> dict:
    import analyze
    if case.kind == "song" and isinstance(case.kw["song"], str):
        case.kw["song"] = songs_dir() / f"{case.kw['song']}.m"
    trace, segments, _rom, _info = case.make()
    result: dict = {"trace_sha256": trace.sha256(), "frames": trace.frames, "runs": {}}
    stems = {k: v for k, v in stems_of(case, trace).items() if k == "fm" or k.startswith("fm-ch") or (case.kind == "scene" and k == "all")}
    for stem_name, stem in stems.items():
        if case.kind == "song":
            stem = rtrace.keep_parts(stem, {"fm"})
        a, b = render_both(stem, f"{case.name}.{stem_name}.n", False)
        n = render_nuked(stem, f"{case.name}.{stem_name}.n")
        aa, bb, nn = pcm_array(a), pcm_array(b), pcm_array(n)
        run = {"nuked_pcm_sha256": sha_bytes(n),
               "libopna_vs_nuked": analyze.compare(nn, aa), "ymfm_vs_nuked": analyze.compare(nn, bb),
               "libopna_vs_ymfm": analyze.compare(aa, bb)}
        for k in ("libopna_vs_nuked", "ymfm_vs_nuked", "libopna_vs_ymfm"):
            run[k].pop("peaks_a", None)
            run[k].pop("peaks_b", None)
        if segments:
            sa, sb = {}, {}
            for label, s, e in segments:
                wa, wb = analyze.compare(nn, aa, (s, e)), analyze.compare(nn, bb, (s, e))
                for w in (wa, wb):
                    w.pop("peaks_a", None)
                    w.pop("peaks_b", None)
                sa[label], sb[label] = wa, wb
            run["segments"] = {"libopna_vs_nuked": sa, "ymfm_vs_nuked": sb}
            run["closeness"] = closeness(sa, sb)
        result["runs"][stem_name] = run
    return result


def run_nuked(names: list[str] | None = None) -> dict:
    out = {"meta": {**meta_nuked()}, "cases": {}}
    for case in nuked_cases():
        if names and case.name not in names:
            continue
        out["cases"][case.name] = measure_nuked(case)
        print(f"  {case.name} (Nuked)", file=sys.stderr)
    return out


def meta_nuked() -> dict:
    return {"nuked_opn2": NUKED["commit"], "98fmplayer": engines()["upstreams"]["98fmplayer"]["commit"],
            "ymfm": engines()["upstreams"]["ymfm"]["commit"], "nuked_chip": "YM3438 (ym3438_mode_readmode)",
            "nuked_write_gap_cycles": NUKED_WRITE_GAP, "nuked_gain": NUKED_GAIN, "ymfm_write_gap_output_samples": YMFM_WRITE_GAP,
            "songs": song_hashes(), "frame_rate": "7987200/144"}


def ssg_env_probe() -> dict:
    """Why the fast SSG envelopes of 'ssg-env' decay in different times in the two cores. The mixer is set so that neither tone
    nor noise is on: the output is the envelope's level alone, and libopna is put in its YMF288 mode (no high-pass, so that
    the level is kept; its other mode takes the DC away, ymfm's output is positive-only and the runs of 'ssg-env' take it away
    with a moving average: the two do not take away the same). For four shapes the frame at which the level first falls under
    2% of its largest, in each core, and the correlation of the two levels: the steps come at the same times (the frames
    differ by 1-2%), and the levels (the tables that turn a step into an amplitude) differ."""
    import numpy as np
    out = {}
    for shape in (0x8, 0x9, 0xA, 0xC):
        sc = scenes.Scene()
        sc.begin("e", 60000)
        sc.w(0x07, 0b00111111)
        sc.w(0x08, 0x10)
        sc.w(0x0B, 0x00)
        sc.w(0x0C, 0x03)
        sc.w(0x0D, shape, sc.t + 100)
        sc.end()
        t = sc.trace
        t.records.sort(key=lambda r: r[0])
        libopna, ymfm = tool_paths()
        d = WORK / "out"
        d.mkdir(parents=True, exist_ok=True)
        rtrace.save(t, str(d / "probe.rtrace"))
        run_tool([str(libopna), "render", str(d / "probe.rtrace"), "--frames", "60000", "--pcm", str(d / "probe.l.pcm"), "--ssg-ymf288"])
        run_tool([str(ymfm), str(d / "probe.rtrace"), "--frames", "60000", "--pcm", str(d / "probe.y.pcm"),
                  "--write-gap", str(YMFM_WRITE_GAP), "--ssg-gain", "1"])
        a = np.fromfile(d / "probe.l.pcm", "<i2").reshape(-1, 2)[:, 0].astype(float)
        b = np.fromfile(d / "probe.y.pcm", "<i2").reshape(-1, 2)[:, 0].astype(float)
        for f in ("probe.rtrace", "probe.l.pcm", "probe.y.pcm"):
            (d / f).unlink()
        fa = int(np.argmax(a[3000:] < a.max() * 0.02)) + 3000
        fb = int(np.argmax(b[3000:] < b.max() * 0.02)) + 3000
        out[f"shape{shape:x}"] = {"frame_under_2pct_libopna": fa, "frame_under_2pct_ymfm": fb,
                                  "level_corr": round(float(np.corrcoef(a, b)[0, 1]), 3)}
    return out


def run_cases(names: list[str] | None) -> dict:
    out = {"meta": meta(), "cases": {}}
    for case in all_cases():
        if names and case.name not in names:
            continue
        out["cases"][case.name] = measure(case)
        print(f"  {case.name}: {len(out['cases'][case.name]['runs'])} runs", file=sys.stderr)
    if not names:
        out["ssg_env_probe"] = ssg_env_probe()
    return out


def versions() -> dict:
    """The tools the PCM hashes and numbers of expected/*.json were made with (they are of the SSG path (sin, sqrt, lrint) and of
    FFT: another compiler, libm or NumPy may change the last bits; `check --metrics-only` compares the numbers alone)."""
    def first_line(cmd):
        try:
            return subprocess.run(cmd, capture_output=True, text=True, check=True).stdout.splitlines()[0]
        except (OSError, subprocess.CalledProcessError, IndexError):
            return "not found"
    import platform
    out = {"gcc": first_line(["gcc", "--version"]), "g++": first_line(["g++", "--version"]), "node": first_line(["node", "--version"]),
           "python": platform.python_version(), "libc": " ".join(platform.libc_ver()), "machine": platform.machine()}
    try:
        import numpy
        out["numpy"] = numpy.__version__
    except ImportError:
        out["numpy"] = "not installed"
    return out


def song_hashes() -> dict:
    d = songs_dir()
    return {n: sha_bytes((d / f"{n}.m").read_bytes()) for n in ("hlfo", "ssgeg", "ssg", "adpcm")}


def meta() -> dict:
    e = engines()["upstreams"]
    return {
        "songs": song_hashes(),
        "98fmplayer": e["98fmplayer"]["commit"], "ymfm": e["ymfm"]["commit"],
        "rhythm_rom_sha256": sha256_file(ROM_IMAGE), "frame_rate": "7987200/144",
        "ymfm_fidelity": "OPN_FIDELITY_MAX", "ymfm_write_gap_output_samples": YMFM_WRITE_GAP, "ymfm_ssg_gain": YMFM_SSG_GAIN, "ssg_filter": "kaiser-sinc cutoff 24 kHz beta 9 half 128 raw taps",
    }


# ---- self test: the tools are what they claim ---------------------------------------------------------------------

def selftest() -> int:
    """1. The driver on libopna-tool makes the PCM of the project's golden.json (LOFI3 30 s, LOFI5 20 s) and a trace played
    back into libopna alone makes the same PCM again. 2. ymfm plays the rhythm ROM image: every drum is the decoded ROM,
    and TOM and RIM are twice as long as BD..HH (F4's check). Returns the number of failures."""
    libopna, ymfm = tool_paths()
    golden = json.loads((ROOT / "scripts/fm-audio/pmd-test/golden.json").read_text())
    failures = 0

    def check(ok: bool, what: str) -> None:
        nonlocal failures
        print(("ok   " if ok else "FAIL ") + what)
        failures += 0 if ok else 1

    out = WORK / "out"
    out.mkdir(parents=True, exist_ok=True)
    for song, seconds, key in (("LOFI3.M2", 30, "lofi3-30s"), ("LOFI5.M2", 20, "lofi5-20s")):
        t, p = out / "self.rtrace", out / "self.pcm"
        run_tool([str(libopna), "dump", str(FIXTURES / song), "--seconds", str(seconds), "--trace", str(t), "--pcm", str(p)])
        check(sha_bytes(p.read_bytes()) == golden[key], f"{song}: the driver on libopna-tool is the golden PCM ({key})")
        frames = round(seconds * RATE)
        p2 = out / "self2.pcm"
        run_tool([str(libopna), "render", str(t), "--frames", str(frames), "--pcm", str(p2)])
        check(p2.read_bytes() == p.read_bytes(), f"{song}: the trace played into libopna alone is the same PCM")
        for f in (t, p, p2):
            f.unlink()
    # rhythm: ymfm against the ROM image decoded by an ADPCM-A decoder written from the chip's definition
    import analyze
    sc = scenes.rhythm()
    sc.trace.records.sort(key=lambda r: r[0])
    a, b = render_both(sc.trace, "self-rhythm", True)
    aa, bb = pcm_array(a), pcm_array(b)
    starts = {"BD": 0x0000, "SD": 0x01C0, "TOP": 0x0440, "HH": 0x1B80, "TOM": 0x1D00, "RIM": 0x1F80}
    ends = {"BD": 0x01C0, "SD": 0x0440, "TOP": 0x1B80, "HH": 0x1D00, "TOM": 0x1F80, "RIM": 0x2000}
    rom = ROM_IMAGE.read_bytes()
    extents = {}
    for label, s, e in sc.segments:
        if not label.startswith("drum-"):
            continue
        name = label[5:]
        ref = adpcm_a_decode(rom[starts[name]:ends[name]])
        rep = 6 if name in ("TOM", "RIM") else 3
        expected_len = len(ref) * rep
        for tag, arr in (("libopna", aa), ("ymfm", bb)):
            seg = arr[s:e, 0].astype(int)
            nz = [i for i, v in enumerate(seg) if v]
            extents[(name, tag)] = (nz[0], nz[-1] + 1) if nz else (0, 0)
        c = analyze.compare(aa, bb, (s, e))
        check(c["corr_lag"] is not None and c["corr_lag"] > 0.999 and abs(c["peak_a"] - c["peak_b"]) <= 0.001 * c["peak_a"],
              f"rhythm {name}: ymfm and libopna agree (corr {c['corr_lag']}, residual {c['resid_db']} dB, peaks {c['peak_a']}/{c['peak_b']})")
        lo, hi = extents[(name, "ymfm")]
        check(abs((hi - lo) - expected_len) <= 8 or abs(hi - 64 - expected_len) <= 8,
              f"rhythm {name}: ymfm sounds {hi - lo} frames, the ROM decodes to {expected_len}")
    bd, tom = extents[("BD", "ymfm")], extents[("TOM", "ymfm")]
    per_byte = ((bd[1] - bd[0]) / (ends["BD"] - starts["BD"]), (tom[1] - tom[0]) / (ends["TOM"] - starts["TOM"]))
    check(abs(per_byte[1] / per_byte[0] - 2.0) < 0.02, f"rhythm: TOM takes twice as many frames per ROM byte as BD in ymfm ({per_byte[1]:.2f} against {per_byte[0]:.2f})")
    return failures


def adpcm_a_decode(data: bytes) -> list[int]:
    """The 12-bit samples of an ADPCM-A stream (high nibble first), written from the chip's definition: a sum that wraps
    at 12 bits, a table of 49 steps, a step index that moves by -1 -1 -1 -1 +2 +5 +7 +9."""
    steps = [16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173,
             190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552]
    inc = [-1, -1, -1, -1, 2, 5, 7, 9]
    acc, step, out = 0, 0, []
    for byte in data:
        for nib in (byte >> 4, byte & 15):
            diff = ((((nib & 7) << 1) | 1) * steps[step]) >> 3
            acc += -diff if nib & 8 else diff
            step = min(48, max(0, step + inc[nib & 7]))
            v = acc & 0xFFF
            out.append(v - 0x1000 if v >= 0x800 else v)
    return out


# ---- check against the expected file --------------------------------------------------------------------------------

# How far a number may move before `check` calls it a difference. The numbers are rounded when they are written (2 digits for dB, 4 for
# a correlation, 1 for Hz and ms); a library that differs in the last bit of a float can turn a rounded number over by one unit, and
# no more. Integers (peaks, counts, frames) and hashes are exact.
def tolerance(path: str) -> float:
    key = path.rsplit("/", 1)[-1]
    if "corr" in key:
        return 0.0006
    if key.endswith("_db") or "_db_" in key or key in ("lag", "blk_lag_med"):
        return 0.011 if key not in ("lag", "blk_lag_med") else 0.0
    if key.startswith(("centroid", "t90", "decay_ms", "dc_")):
        return 0.11
    if key.startswith(("rms_", "nuked_gain")):
        return 0.011
    return 0.0006


def diff(path: str, a, b, out: list[str], metrics_only: bool = False) -> None:
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                out.append(f"{path}/{k}: only in {'expected' if k in a else 'actual'}")
            else:
                diff(f"{path}/{k}", a[k], b[k], out, metrics_only)
    elif isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for i, (x, y) in enumerate(zip(a, b)):
            diff(f"{path}[{i}]", x, y, out, metrics_only)
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool):
        if isinstance(a, int) and isinstance(b, int):
            if a != b:
                out.append(f"{path}: {a} != {b}")
        elif abs(a - b) > tolerance(path):
            out.append(f"{path}: {a} != {b}")
    elif a != b:
        if metrics_only and path.endswith("pcm_sha256"):
            return  # another CPU or libm may make other bytes of the SSG path (sin, sqrt, lrint); the numbers are compared
        out.append(f"{path}: {a!r} != {b!r}")


def check(metrics_only: bool = False) -> int:
    expected = json.loads(EXPECTED.read_text())
    actual = run_cases(None)
    problems: list[str] = []
    diff("", expected, actual, problems, metrics_only)
    for p in problems[:50]:
        print("DIFF", p)
    print(f"{len(problems)} differences")
    return 1 if problems else 0


def check3(metrics_only: bool = False) -> int:
    expected = json.loads(EXPECTED_NUKED.read_text())
    actual = run_nuked()
    problems: list[str] = []
    diff("", expected, actual, problems, metrics_only)
    for p in problems[:50]:
        print("DIFF", p)
    print(f"{len(problems)} differences")
    return 1 if problems else 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("prepare")
    sub.add_parser("selftest")
    for name in ("check", "check3"):
        c = sub.add_parser(name)
        c.add_argument("--metrics-only", action="store_true", help="do not call a different PCM hash a difference (another CPU or libm)")
    sub.add_parser("cases")
    sub.add_parser("versions")
    r3 = sub.add_parser("run3")
    r3.add_argument("--out")
    r3.add_argument("--case", action="append")
    r = sub.add_parser("run")
    r.add_argument("--case", action="append")
    r.add_argument("--out")
    args = ap.parse_args(argv)
    if args.cmd == "prepare":
        prepare()
        return 0
    if args.cmd == "cases":
        print("\n".join(c.name for c in all_cases()))
        return 0
    if args.cmd == "selftest":
        return 1 if selftest() else 0
    if args.cmd == "check":
        return check(args.metrics_only)
    if args.cmd == "check3":
        return check3(args.metrics_only)
    if args.cmd == "versions":
        print(json.dumps(versions(), indent=1))
        return 0
    if args.cmd == "run3":
        text = json.dumps(run_nuked(args.case), indent=1, sort_keys=True) + "\n"
        if args.out:
            Path(args.out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.out).write_text(text)
        else:
            sys.stdout.write(text)
        return 0
    result = run_cases(args.case)
    text = json.dumps(result, indent=1, sort_keys=True) + "\n"
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
