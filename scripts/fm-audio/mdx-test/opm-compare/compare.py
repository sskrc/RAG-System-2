"""Renders the scenes (and traces of songs) through both OPM cores with opm-tool and prints the numbers of
scripts/fm-audio/chip-compare/analyze.py (the two cores are A = mdxmini's own, B = Nuked-OPM). Needs NumPy.
  compare.py TOOL WORKDIR [--trace TRACE FRAMES ...]
TOOL is the opm-compare build of opm-tool (native/build.sh opm-compare OUT: it holds mdxmini's own YM2151 emulator, read from the pinned tarball in a cache, as core A; a
measurement tool only: the engine does not use that emulator). FM_AUDIO_UPDATE_SUMMARY=1 writes the numbers to expected/summary.json. Not a test of CI: the numbers
are a measurement (fm-music-viewer-f6-2026-11-15.md), and a core that changes changes them.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'chip-compare'))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze  # noqa: E402
import opm_scenes as scenes  # noqa: E402

analyze.RATE = float(scenes.RATE)
KEYS = ['level_db', 'blk_corr_med', 'blk_corr_p10', 'blk_resid_db_med', 'band_rms_db', 'band_max_db', 'env_corr', 'env_db', 'peaks_match', 't90_a', 't90_b', 'decay_ms_a', 'decay_ms_b']


def render(tool, core, trace, samples, out):
    subprocess.run([tool, core, str(trace), str(samples), str(out)], check=True)
    return np.fromfile(out, dtype='<i2').reshape(-1, 2)


def run(tool, work, traces):
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    rows = {}
    for name, trace in scenes.scenes():
        path = work / f'{name}.bin'
        scenes.write_trace(path, trace)
        traces.append((name, path, scenes.SCENE_SAMPLES))
    for name, path, samples in traces:
        a = render(tool, 'mame', path, samples, work / f'{name}.mame.raw')
        b = render(tool, 'nuked', path, samples, work / f'{name}.nuked.raw')
        n = min(len(a), len(b))
        result = analyze.compare(a[:n], b[:n], (0, n))
        rows[name] = {k: result.get(k) for k in KEYS}
        print(name, json.dumps(rows[name]), flush=True)
    return rows


if __name__ == '__main__':
    tool, work = sys.argv[1], sys.argv[2]
    extra = []
    # a trace of the engine's own (harness trace: NAME.raw.trace), as many frames as the trace says it made: --trace FILE FRAMES
    args = sys.argv[3:]
    while args:
        if args[0] != '--trace' or len(args) < 3:
            raise SystemExit(__doc__)
        extra.append((Path(args[1]).name.split('.')[0], Path(args[1]), int(args[2])))
        args = args[3:]
    rows = run(tool, work, extra)
    out = Path(__file__).resolve().parent / 'expected' / 'summary.json'
    if os.environ.get('FM_AUDIO_UPDATE_SUMMARY') == '1':
        out.parent.mkdir(exist_ok=True)
        out.write_text(json.dumps(rows, indent=1, sort_keys=True) + '\n')
        print('wrote', out)
