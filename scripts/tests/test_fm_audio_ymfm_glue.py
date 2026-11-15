"""The ymfm chip core of the PMD engine, built natively (fm-music-viewer-f2e3-2026-11-15.md): the engine's own wrapper.c and
ymfm_host.cpp with gcc/g++ against the pinned upstreams, driven by scripts/fm-audio/pmd-test/native/harness.c.

What it shows:

* the sound of the ymfm core, with the SSG of libopna or of ymfm, is the sound ymfm makes of the register writes the engine made:
  the writes are recorded with their times (harness pcm --trace) and played into ymfm::ym2608 by the ymfm tool of
  scripts/fm-audio/chip-compare (--trace-unit output), outside the engine: the bytes are the same;
* the native build and the WASM make the same PCM: the hashes of golden-ymfm.json (made by the WASM) are the native PCM's;
* the libopna core is 98fmplayer's, byte for byte (the reference port's WAV, and golden.json);
* the engine survives a few hundred damaged songs on every core (the long runs, with ASan and UBSan, are made by hand:
  harness.c has the fuzz).

It builds with gcc and g++ and needs the upstream tarballs in the cache (scripts/fm-audio/fm_audio.py fetch) and node (to make
one song of our own with song-builder.mjs). Without them it is skipped, and says why.

    python3 -I -m unittest discover -s scripts/tests

The builds and PCM go under FM_AUDIO_TEST_WORK (default ~/.cache/fm-audio-tests: the disk, not /tmp, which may be memory).
"""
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
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("fm_audio", ROOT / "scripts/fm-audio/fm_audio.py")
fm_audio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fm_audio)

APP = ROOT / "apps/fm-audio"
PMD = APP / "pmd"
COMMON = APP / "common"
TEST = ROOT / "scripts/fm-audio/pmd-test"
FIXTURES = TEST / "fixtures"
ROM = APP / "rhythm/ym2608-rhythm-cc0.bin"
TOOL_SOURCE = ROOT / "scripts/fm-audio/chip-compare/ymfm-tool.cpp"
RATE = 55467
REFERENCE_WAV_10S = "df9b33c2211c9d3c05f1edb7a9f7fcde6000bf4381c175f88ea71e0c09f61f26"

REASON = ""
BUILD = None


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def reason_to_skip():
    for tool in ("gcc", "g++", "node", "patch"):
        if not shutil.which(tool):
            return f"{tool} is missing"
    data = fm_audio.load_engines()
    for name in ("98fmplayer", "ymfm"):
        tarball = fm_audio.CACHE / fm_audio.tarball_name(name, data["upstreams"][name])
        if not tarball.exists():
            return f"the tarball of {name} is not in the cache (scripts/fm-audio/fm_audio.py fetch)"
    return ""


def run(args, **kwargs):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, check=True, **kwargs)


def build(work):
    """Unpacks the upstreams (the patch applied) and builds the harness and the ymfm tool; returns the paths."""
    data = fm_audio.load_engines()
    up = work / "up"
    for name in ("98fmplayer", "ymfm"):
        target = up / name
        target.mkdir(parents=True)
        with tarfile.open(fm_audio.CACHE / fm_audio.tarball_name(name, data["upstreams"][name])) as tar:
            tar.extractall(target, filter="data")
        (inner,) = list(target.iterdir())
        for item in inner.iterdir():
            shutil.move(str(item), str(target / item.name))
        inner.rmdir()
    for patch in data["upstreams"]["98fmplayer"]["patches"]:
        run(["patch", "-p1", "-d", up / "98fmplayer", "-i", APP / patch["path"]])
    fm, ym = up / "98fmplayer", up / "ymfm/src"
    native = TEST / "native"
    c_flags = ["-O2", "-std=gnu11", "-DLIBOPNA_ENABLE_LEVELDATA", "-DFM98_TEST_HOOKS", "-Wall", "-Wno-unknown-attributes", "-fno-fast-math",
               f"-I{fm}", f"-I{PMD}", f"-I{COMMON}", f"-I{native}"]
    x_flags = ["-O2", "-std=c++17", "-Wall", "-ffp-contract=off", "-fno-fast-math", "-fno-exceptions", "-fno-rtti", f"-I{ym}", f"-I{COMMON}"]
    c_sources = [PMD / "wrapper.c", COMMON / "fm98_common.c", native / "harness.c", *(fm / p for p in (
        "common/fmplayer_work_opna.c", "fmdriver/fmdriver_common.c", "fmdriver/fmdriver_pmd.c", "fmdriver/ppz8.c", "libopna/opna.c",
        "libopna/opnafm.c", "libopna/opnaadpcm.c", "libopna/opnadrum.c", "libopna/opnassg.c", "libopna/opnassg-sinc-c.c",
        "libopna/opnatimer.c", "tonedata/tonedata.c"))]
    # the sources of ymfm the engine builds (ymfm_host.cpp includes ymfm_opn.cpp itself)
    x_sources = [COMMON / "ymfm_host.cpp", ym / "ymfm_ssg.cpp", ym / "ymfm_adpcm.cpp"]
    objects = work / "obj"
    objects.mkdir()
    jobs = []
    for i, source in enumerate(c_sources):
        jobs.append(["gcc", *c_flags, "-c", source, "-o", objects / f"c{i}.o"])
    for i, source in enumerate(x_sources):
        jobs.append(["g++", *x_flags, "-c", source, "-o", objects / f"x{i}.o"])
    # the tool: ymfm's own files (ymfm_opn.cpp built on its own) and the tool
    tool_objects = []
    for i, source in enumerate([TOOL_SOURCE, ym / "ymfm_opn.cpp", ym / "ymfm_ssg.cpp", ym / "ymfm_adpcm.cpp"]):
        jobs.append(["g++", *x_flags, "-c", source, "-o", objects / f"t{i}.o"])
        tool_objects.append(objects / f"t{i}.o")
    with ThreadPoolExecutor(max_workers=4) as pool:
        for future in [pool.submit(run, job) for job in jobs]:
            future.result()
    harness = work / "harness"
    tool = work / "ymfm-tool"
    run(["g++", "-O2", "-o", harness, *sorted(objects.glob("c*.o")), *sorted(objects.glob("x*.o")), "-lm"])
    run(["g++", "-O2", "-o", tool, *tool_objects, "-lm"])
    return {"harness": harness, "tool": tool, "work": work}


def setUpModule():
    global REASON, BUILD, _temp
    REASON = reason_to_skip()
    if REASON:
        print(f"test_fm_audio_ymfm_glue: skipped, {REASON}", file=sys.stderr)
        return
    # on the disk (/tmp may be memory): FM_AUDIO_TEST_WORK, default ~/.cache/fm-audio-tests
    base = Path(os.environ.get("FM_AUDIO_TEST_WORK") or Path.home() / ".cache/fm-audio-tests")
    base.mkdir(parents=True, exist_ok=True)
    _temp = tempfile.TemporaryDirectory(prefix="fm-glue-", dir=base)
    try:
        BUILD = build(Path(_temp.name))
    except subprocess.CalledProcessError as error:
        REASON = f"the native build failed: {error.stderr[-1500:]}"
        print(f"test_fm_audio_ymfm_glue: {REASON}", file=sys.stderr)


def tearDownModule():
    if BUILD is not None:
        _temp.cleanup()


class Native(unittest.TestCase):
    def setUp(self):
        if BUILD is None:
            self.skipTest(REASON or "no native build")
        self.work = Path(tempfile.mkdtemp(prefix="case-", dir=BUILD["work"]))

    def pcm(self, song, seconds, *, chip, ssg=0, rom=None, trace=False, extra=()):
        out = self.work / f"{Path(song).stem}-{chip}{ssg}.pcm"
        args = [BUILD["harness"], "pcm", "--song", song, "--frames", round(seconds * RATE), "--out", out, "--chip", chip, "--ssg", ssg]
        if rom:
            args += ["--rom", rom]
        if trace:
            args += ["--trace", self.work / "trace.txt"]
        run(args + list(extra))
        return out

    def tool(self, trace, frames, out, *, rom=None, ssg_gain="0.2"):
        args = [BUILD["tool"], trace, "--frames", frames, "--pcm", out, "--ssg-gain", ssg_gain, "--trace-unit", "output"]
        if rom:
            args += ["--rom", rom]
        run(args)

    def tiny_song(self):
        """A song of our own that has FM, SSG and a tone (the one of pmd-engine.test.mjs), made by song-builder.mjs."""
        path = self.work / "tiny.m"
        script = (
            f"import fs from 'node:fs'; import * as B from '{TEST / 'song-builder.mjs'}';"
            "const s = B.buildSong({ parts: {"
            " A: [...B.tempo(0xc0), ...B.tone(1), ...B.volume(100), ...B.loopMark(), ...B.note(4, B.C, 24), ...B.note(4, B.E, 24), ...B.note(4, B.G, 24), ...B.rest(24), ...B.end()],"
            " G: [...B.loopMark(), ...B.note(4, B.C, 24), ...B.rest(24), ...B.end()] },"
            " tones: [B.toneBytes(1, 7, 0, B.SINE_OPS)], text: { title: 'Tiny' } });"
            f"fs.writeFileSync('{path}', s);"
        )
        run(["node", "--input-type=module", "-e", script])
        return path

    def assert_same_as_tool(self, song, seconds, *, chip=1, ssg=0, rom=None):
        engine = self.pcm(song, seconds, chip=chip, ssg=ssg, rom=rom, trace=True)
        # the tool makes the SSG of ymfm at the gain that equals libopna's; with libopna's SSG the engine's PCM has that SSG in it, which the tool
        # does not make: those songs have none (LOFI3, LOFI5) or are compared with ymfm's own SSG
        frames = engine.stat().st_size // 4
        replay = self.work / "replay.pcm"
        self.tool(self.work / "trace.txt", frames + 64, replay, rom=rom)
        a, b = engine.read_bytes(), replay.read_bytes()[: engine.stat().st_size]
        self.assertEqual(len(a), len(b))
        self.assertEqual(a, b, "the engine's PCM is not what ymfm makes of the writes the engine made")

    # ---- the ymfm core is ymfm

    def test_lofi3_is_what_ymfm_makes_of_the_writes_the_engine_made(self):
        self.assert_same_as_tool(FIXTURES / "LOFI3.M2", 12, ssg=0)

    def test_lofi5_with_the_rhythm_image_is_what_ymfm_makes_of_them_too_adpcm_a_included(self):
        self.assert_same_as_tool(FIXTURES / "LOFI5.M2", 20, ssg=0, rom=ROM)

    def test_with_ymfms_ssg_the_sound_is_ymfms_down_to_the_last_sample(self):
        self.assert_same_as_tool(self.tiny_song(), 5, ssg=1)

    def test_the_scenes_of_the_chip_comparison_are_the_same_in_the_engines_host_and_in_ymfm(self):
        # The register scenes of F2e-1 (LFO, SSG-EG, channel 3's four frequencies, ADPCM-A with the rhythm image, ADPCM-B from 256 KiB of RAM, the
        # SSG, every algorithm, envelope and pitch) are played into the engine's own ymfm host (harness replay: the time of a write is the host's)
        # and into ymfm by the tool of chip-compare (--write-gap 24): the PCM is the same, to the byte.
        compare = str(ROOT / "scripts/fm-audio/chip-compare")
        sys.path.insert(0, compare)
        try:
            import scenes
        finally:
            sys.path.remove(compare)
        for name, make in scenes.SCENES.items():
            with self.subTest(scene=name):
                scene = make()
                trace = self.work / f"{name}.trace"
                trace.write_text(scene.trace.text(), encoding="utf-8")
                frames = scene.trace.frames
                engine = self.work / f"{name}-engine.pcm"
                replay = self.work / f"{name}-tool.pcm"
                args = [BUILD["harness"], "replay", "--trace", trace, "--frames", frames, "--out", engine]
                rom_args = ["--rom", ROM] if scene.rom else []
                run(args + rom_args)
                run([BUILD["tool"], trace, "--frames", frames, "--pcm", replay, "--ssg-gain", "0.2", "--write-gap", "24"] + rom_args)
                self.assertEqual(engine.stat().st_size, frames * 4)
                self.assertEqual(sha256(engine), sha256(replay), name)

    # ---- the native build and the WASM are one thing

    def test_the_native_pcm_is_the_one_the_wasm_made_the_golden_of_the_ymfm_core(self):
        golden = json.loads((TEST / "golden-ymfm.json").read_text(encoding="utf-8"))
        for ssg, name in ((0, "ymfm"), (1, "ymfm-ssg")):
            pcm = self.pcm(FIXTURES / "LOFI3.M2", 30, chip=1, ssg=ssg)
            self.assertEqual(sha256(pcm), golden[name]["lofi3-30s"], name)
        pcm = self.pcm(FIXTURES / "LOFI5.M2", 20, chip=1, ssg=0)
        self.assertEqual(sha256(pcm), golden["ymfm"]["lofi5-20s"])
        pcm = self.pcm(self.tiny_song(), 3, chip=1, ssg=1)
        self.assertEqual(sha256(pcm), golden["ymfm-ssg"]["tiny-song-3s"])
        pcm = self.pcm(self.tiny_song(), 3, chip=1, ssg=0)
        self.assertEqual(sha256(pcm), golden["ymfm"]["tiny-song-3s"])

    # ---- the libopna core is 98fmplayer's

    def test_the_libopna_core_makes_the_bytes_of_the_reference_port_and_of_the_golden(self):
        pcm = self.pcm(FIXTURES / "LOFI3.M2", 30, chip=0)
        golden = json.loads((TEST / "golden.json").read_text(encoding="utf-8"))
        self.assertEqual(sha256(pcm), golden["lofi3-30s"])
        first = self.work / "first-10s.pcm"
        first.write_bytes(pcm.read_bytes()[: round(10 * RATE) * 4])
        self.assertEqual(sha256(first), REFERENCE_WAV_10S)

    # ---- a block of any size is the same sound

    def test_the_size_of_the_blocks_changes_nothing(self):
        hashes = {sha256(self.pcm(FIXTURES / "LOFI5.M2", 6, chip=1, ssg=ssg, rom=ROM, extra=["--block", block])) for ssg in (0,) for block in ("1000", "4096", "16384")}
        self.assertEqual(len(hashes), 1)

    # ---- a short fuzz with the plain build: the engine comes back from damaged songs on every core

    def test_a_few_hundred_damaged_songs_on_every_core(self):
        result = run([BUILD["harness"], "fuzz", "--seed", "7", "--count", "300", "--seeds", f"{FIXTURES / 'LOFI3.M2'},{FIXTURES / 'LOFI5.M2'}"], timeout=300)
        self.assertIn("cases", result.stdout)
        self.assertIn("songs loaded", result.stdout)


if __name__ == "__main__":
    unittest.main()
