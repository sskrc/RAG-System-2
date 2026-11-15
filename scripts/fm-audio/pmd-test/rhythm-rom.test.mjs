// Tests of the rhythm sound of the PMD engine (fm-music-viewer-f4-2026-11-14.md): the image of the rhythm ROM we made
// (apps/fm-audio/rhythm, CC0) is given to the engine the way the page gives it, and the six drums come out as the
// image says; a ROM the user brings goes in by the same call and replaces it; a file that cannot be a ROM is refused
// and leaves what was there.
//
//   node --test scripts/fm-audio/pmd-test/rhythm-rom.test.mjs
//   FM_AUDIO_PMD_DIR=<a bundle's engines/pmd>      the build to test (default: the built bundle)
//   FM_AUDIO_RHYTHM_ROM=<an image>                 the image to test (default: apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin)
//   FM_AUDIO_PMD_CORE=libopna|ymfm|ymfm-ssg        the chip core to test (default ymfm)
//   FM_AUDIO_UPDATE_GOLDEN=1                       write the hashes of the core again (rhythm-golden.json for libopna, golden-ymfm.json)
//
// What is checked of the sound is not only a hash: each drum is found in the PCM of a song that plays them one by
// one, and it is the image decoded (by a decoder written here, from the published algorithm of the chip) and held
// for 3 or 6 output samples, to a correlation of 0.999 and more; so the engine reads the image where the layout says.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ERR, Pmd, SAMPLE_RATE, coreFromEnv, defaultDir, goldenStore } from './pmd-client.mjs';
import * as B from './song-builder.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const fixture = (name) => fs.readFileSync(path.join(here, 'fixtures', name));
const CORE = coreFromEnv();
const store = goldenStore(here, CORE, 'rhythm-golden.json');
// the hashes of the sound of the engine without a ROM, which the tests of the engine (pmd-engine.test.mjs) fix
const engineStore = goldenStore(here, CORE, 'golden.json');
const IMAGE = process.env.FM_AUDIO_RHYTHM_ROM || path.join(repo, 'apps/fm-audio/rhythm/ym2608-rhythm-cc0.bin');
const sha = (typed) => crypto.createHash('sha256').update(Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength)).digest('hex');
const updating = store.updating;

function checkGolden(name, hash) {
  store.put(name, hash);
  if (!updating) assert.equal(hash, store.get(name), `${name}: the PCM is not the golden one of the ${CORE} core`);
}

// The chip's ADPCM-A, from its published algorithm (12-bit sum, 49 steps, step moves -1 -1 -1 -1 +2 +5 +7 +9).
const STEPS = [16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157,
  173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552];
const STEP_INC = [-1, -1, -1, -1, 2, 5, 7, 9];
function decode(nibbles) {
  let acc = 0;
  let step = 0;
  const out = [];
  for (const n of nibbles) {
    const diff = (((n & 7) << 1 | 1) * STEPS[step]) >> 3;
    acc = (((n & 8 ? acc - diff : acc + diff) + 2048) & 4095) - 2048;
    step = Math.min(48, Math.max(0, step + STEP_INC[n & 7]));
    out.push(acc);
  }
  return out;
}
const nibblesOf = (bytes) => Array.from(bytes, (b) => [b >> 4, b & 15]).flat();

// where each drum is in the image (start, end of the region) and how many output samples one code lasts
const DRUMS = {
  bd: { bit: 0x01, start: 0x0000, end: 0x01c0, repeat: 3 },
  sd: { bit: 0x02, start: 0x01c0, end: 0x0440, repeat: 3 },
  top: { bit: 0x04, start: 0x0440, end: 0x1b80, repeat: 3 },
  hh: { bit: 0x08, start: 0x1b80, end: 0x1d00, repeat: 3 },
  tom: { bit: 0x10, start: 0x1d00, end: 0x1f80, repeat: 6 },
  rim: { bit: 0x20, start: 0x1f80, end: 0x2000, repeat: 6 },
};
const ORDER = ['bd', 'sd', 'hh', 'tom', 'rim', 'top']; // the top cymbal rings long, so it comes last

/** What the engine plays for a drum, from the image: the codes of its region but the last byte, decoded, each held for `repeat`. */
function reference(image, drum) {
  const { start, end, repeat } = DRUMS[drum];
  const sums = decode(nibblesOf(image.subarray(start, end)).slice(0, -2));
  return sums.flatMap((v) => Array(repeat).fill(v));
}

/** A song that plays the six drums one after the other, with silence between, on the FM1 part (the command 0xeb sets drums off). */
function drumSong() {
  const part = [...B.tempo(0xc0)];
  for (const name of ORDER) part.push(0xeb, DRUMS[name].bit, ...B.rest(48));
  part.push(...B.rest(48), ...B.end());
  return B.buildSong({ parts: { A: part }, text: { title: 'Six drums' } });
}

const mono = (pcm) => Float64Array.from({ length: pcm.length / 2 }, (_, i) => pcm[2 * i]);

/** The events of a mono signal: runs of sound separated by at least `gap` samples of near silence. */
function events(signal, gap = Math.floor(SAMPLE_RATE * 0.1), floor = 3) {
  const found = [];
  let last = -Infinity;
  for (let i = 0; i < signal.length; i++) {
    if (Math.abs(signal[i]) < floor) continue;
    if (i - last > gap) found.push({ start: i, end: i });
    found[found.length - 1].end = i;
    last = i;
  }
  return found;
}

/** Normalised correlation of `signal` from `at` with `ref`, searched over lags of -lag..lag samples; the best one. */
function bestCorrelation(signal, at, ref, lag = 300) {
  let best = { corr: -1, lag: 0, gain: 0 };
  for (let l = -lag; l <= lag; l++) {
    let dot = 0;
    let a = 0;
    let b = 0;
    for (let i = 0; i < ref.length; i++) {
      const x = signal[at + l + i] ?? 0;
      dot += x * ref[i];
      a += x * x;
      b += ref[i] * ref[i];
    }
    const corr = dot / Math.sqrt(a * b || 1);
    if (corr > best.corr) best = { corr, lag: l, gain: dot / (b || 1) };
  }
  return best;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
        const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
      }
    }
  }
}

/** The share of the energy of `signal` (a power of two long at most 16384, taken from its start) below `hz`. */
function energyShareBelow(signal, hz) {
  let n = 1;
  while (n * 2 <= Math.min(signal.length, 16384)) n *= 2;
  const re = Float64Array.from({ length: n }, (_, i) => signal[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))));
  const im = new Float64Array(n);
  fft(re, im);
  let below = 0;
  let total = 0;
  for (let k = 1; k < n / 2; k++) {
    const e = re[k] * re[k] + im[k] * im[k];
    total += e;
    if ((k * SAMPLE_RATE) / n < hz) below += e;
  }
  return below / total;
}

let p;
let image;
before(async () => {
  p = await Pmd.create();
  image = new Uint8Array(fs.readFileSync(IMAGE));
});
after(() => {
  if (updating) console.log(`rhythm golden of the ${CORE} core written (${store.flush()} hashes)`);
});

describe('the image we made', () => {
  it('is 8192 bytes, and the engine takes it', () => {
    assert.equal(image.length, 8192);
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
    assert.equal(p.setRhythmRom(image), ERR.OK);
    assert.equal(p.m._fm98_has_rhythm_rom(), 1);
    p.m._fm98_set_rhythm_rom(0, 0);
  });

  it('is the one pinned: the sha256 of engines.json (and of the bundle, when it is built)', () => {
    const data = JSON.parse(fs.readFileSync(path.join(repo, 'apps/fm-audio/engines.json'), 'utf8'));
    const row = data.samples.find((s) => s.id === 'rhythm-rom');
    if (!process.env.FM_AUDIO_RHYTHM_ROM) assert.equal(sha(image), row.sha256);
    const inBundle = path.join(defaultDir, '../../samples/ym2608-rhythm-cc0.bin');
    if (fs.existsSync(inBundle) && !process.env.FM_AUDIO_RHYTHM_ROM) assert.equal(sha(new Uint8Array(fs.readFileSync(inBundle))), row.sha256);
  });
});

describe('the six drums, one after the other', () => {
  let pcm;
  let found;
  before(() => {
    assert.equal(p.load(drumSong()), ERR.OK);
    assert.equal(p.setRhythmRom(image), ERR.OK);
    pcm = p.renderSeconds(9);
    found = events(mono(pcm));
  });

  it('is silent without a ROM', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    const silent = p.renderSeconds(9);
    assert.equal(silent.reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
    assert.notEqual(sha(silent), sha(pcm));
    p.setRhythmRom(image);
  });

  it('plays six sounds, with silence between', () => {
    assert.equal(found.length, 6, JSON.stringify(found));
    assert.ok(found.every((e) => e.end - e.start > 400), 'each sound is longer than 7 ms');
  });

  for (const [index, name] of ORDER.entries()) {
    it(`the ${name} is the image's, decoded, to a correlation of 0.999`, () => {
      const ref = reference(image, name);
      const event = found[index];
      const fit = bestCorrelation(mono(pcm), event.start, ref.slice(0, Math.min(ref.length, 4000)));
      assert.ok(fit.corr > 0.999, `${name}: correlation ${fit.corr.toFixed(4)} at lag ${fit.lag}`);
      assert.ok(fit.gain > 0.01, `${name}: gain ${fit.gain}`);
      // the whole sound, not only its start
      const whole = bestCorrelation(mono(pcm), event.start + fit.lag, ref, 4);
      assert.ok(whole.corr > 0.999, `${name}: the whole sound ${whole.corr.toFixed(4)}`);
      // measured: the engine plays exactly the decoded image at a gain of 1/2 (lag 0, correlation 1.0000)
      assert.equal(fit.lag, 0, `${name}: the sound starts where the key-on is`);
      assert.ok(Math.abs(fit.gain - 0.5) < 0.01, `${name}: gain ${fit.gain}`);
    });
  }

  it('has each drum at the length its region gives it', () => {
    for (const [index, name] of ORDER.entries()) {
      const want = reference(image, name).length;
      const got = found[index].end - found[index].start;
      // ymfm plays the last byte of a region as well (its end address is inclusive: two more codes, at most 12 samples)
      const slack = CORE === 'libopna' ? 0 : 12;
      assert.ok(got <= want + slack && got > want * 0.55, `${name}: ${got} of ${want} samples`);
    }
  });

  it('puts the low drums low and the hi-hat high', () => {
    // the sound of the drum, from its start: its own length with ymfm (the quiet tail that ymfm's quantization keeps above the
    // floor of events() is not part of what the spectrum is of), the 16384 samples after its start with libopna
    const at = (name) => {
      const start = found[ORDER.indexOf(name)].start;
      return mono(pcm).subarray(start, CORE === 'libopna' ? undefined : start + reference(image, name).length);
    };
    assert.ok(energyShareBelow(at('bd'), 500) > 0.6, 'the bass drum is below 500 Hz');
    assert.ok(energyShareBelow(at('hh'), 3000) < 0.15, 'the hi-hat is above 3 kHz');
    assert.ok(energyShareBelow(at('tom'), 600) > 0.6, 'the tom is low');
    assert.ok(energyShareBelow(at('top'), 2500) < 0.35, 'the top cymbal is bright');
    assert.ok(energyShareBelow(at('sd'), 300) < energyShareBelow(at('bd'), 300), 'the snare is brighter than the bass drum');
  });

  it('is the PCM that is fixed (golden)', () => {
    checkGolden('drum-song-9s-with-cc0-rom', sha(pcm));
  });
});

describe('a song with rhythm (LOFI5, CC0, Ian Johnson)', () => {
  it('is silent in the rhythm without a ROM, and sounds with the ROM we made', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(fixture('LOFI5.M2'));
    const silent = p.renderSeconds(24);
    p.load(fixture('LOFI5.M2'));
    assert.equal(p.setRhythmRom(image), ERR.OK);
    const loud = p.renderSeconds(24);
    checkGolden('lofi5-24s-with-cc0-rom', sha(loud));
    const from = 15 * SAMPLE_RATE * 2;
    const peak = (pcm) => pcm.subarray(from).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak(loud) > peak(silent), `${peak(loud)} against ${peak(silent)}`);
    assert.equal(sha(loud.subarray(0, 15 * SAMPLE_RATE * 2)), sha(silent.subarray(0, 15 * SAMPLE_RATE * 2)), 'before the first drum the two are the same');
    assert.notEqual(sha(loud), sha(silent));
    assert.ok(p.state().drums.some((d) => d.level > 0), 'a drum has a level');
  });

  it('is the engine the F2a tests fixed: the sound without a ROM is still the one of golden.json', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(fixture('LOFI5.M2'));
    assert.equal(sha(p.renderSeconds(20)), engineStore.get('lofi5-20s'));
  });
});

describe('a ROM the user brings goes in by the same call', () => {
  const userRom = () => {
    const bytes = new Uint8Array(8192);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i & 16) ? 0x7f : 0xf7; // the F2a test ROM
    return bytes;
  };

  it('replaces ours, and then the sound is the user ROM\'s alone (no trace of ours)', () => {
    p.load(fixture('LOFI5.M2'));
    p.setRhythmRom(image);
    p.load(fixture('LOFI5.M2'));
    assert.equal(p.setRhythmRom(userRom()), ERR.OK);
    const replaced = p.renderSeconds(20);
    assert.equal(sha(replaced), engineStore.get('lofi5-20s-with-test-rom'));
  });

  it('can be taken away, and ours can be given again, and the sound is ours again', () => {
    p.setRhythmRom(userRom());
    assert.equal(p.m._fm98_set_rhythm_rom(0, 0), ERR.OK);
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
    p.load(drumSong());
    assert.equal(p.setRhythmRom(image), ERR.OK);
    assert.equal(sha(p.renderSeconds(9)), store.latest('drum-song-9s-with-cc0-rom'));
  });

  it('can be given while a song plays, and the drums after it are the new ones', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    p.setRhythmRom(image);
    p.renderSeconds(1); // the bass drum at the start is ours and is over
    assert.equal(p.setRhythmRom(userRom()), ERR.OK);
    const after = p.renderSeconds(8);
    p.load(drumSong());
    p.setRhythmRom(userRom());
    const fresh = p.renderSeconds(9).subarray(Math.round(SAMPLE_RATE) * 2);
    assert.equal(sha(after), sha(fresh));
  });
});

describe('what the call refuses (and what stays when it does)', () => {
  const sizes = [1, 2, 100, 4096, 8191, 8193, 16384, 1 << 20, 4 * 1024 * 1024];

  /** A ROM of ours in, and a snapshot of the sound it makes; a refused call must leave exactly that. */
  function withOurs(fn) {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    assert.equal(p.setRhythmRom(image), ERR.OK);
    fn();
    assert.equal(p.m._fm98_has_rhythm_rom(), 1, 'the ROM is still there');
    p.load(drumSong());
    assert.equal(sha(p.renderSeconds(9)), store.latest('drum-song-9s-with-cc0-rom'), 'and it is ours');
  }

  const noise = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + 7) & 255);

  for (const size of sizes) {
    it(`refuses ${size} bytes (not 8192) as the wrong size`, () => withOurs(() => {
      assert.equal(p.setRhythmRom(noise(size)), ERR.SIZE);
    }));
  }

  it('refuses sizes far beyond the pool, with no pointer to go with them', () => withOurs(() => {
    const ptr = p.put(noise(8192));
    try {
      for (const len of [8193, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff, 0xffffe000]) {
        assert.equal(p.m._fm98_set_rhythm_rom(ptr, len), ERR.SIZE, `len ${len}`);
      }
    } finally {
      p.m._fm98_free(ptr);
    }
  }));

  it('refuses a pointer that is not a buffer of the module\'s, or that runs out of its buffer', () => withOurs(() => {
    for (const ptr of [1, 8, 0x100000, 0x7fffffff, 0xffffffff]) assert.equal(p.m._fm98_set_rhythm_rom(ptr, 8192), ERR.ARG, `ptr ${ptr}`);
    const small = p.put(noise(4096));
    try {
      assert.equal(p.m._fm98_set_rhythm_rom(small, 8192), ERR.ARG, 'a buffer of 4096 for 8192');
      assert.equal(p.m._fm98_set_rhythm_rom(small + 1, 8192), ERR.ARG);
    } finally {
      p.m._fm98_free(small);
    }
  }));

  it('refuses a file of one byte all through, whatever the byte (a blank or erased dump)', () => withOurs(() => {
    for (const value of [0x00, 0xff, 0x80, 0x7f, 0x08, 0x01, 0xaa]) {
      assert.equal(p.setRhythmRom(new Uint8Array(8192).fill(value)), ERR.FORMAT, `byte ${value}`);
    }
  }));

  it('takes a file that is blank but for one byte (the check is on the whole file, not on a stretch of it)', () => {
    for (const at of [0, 1, 4095, 8190, 8191]) {
      const rom = new Uint8Array(8192).fill(0x55);
      rom[at] = 0x56;
      assert.equal(p.setRhythmRom(rom), ERR.OK, `byte ${at}`);
    }
    p.m._fm98_set_rhythm_rom(0, 0);
  });

  it('takes an empty file as "take it away" at the engine; the page must not pass one (it passes only 8192 bytes)', () => {
    p.setRhythmRom(image);
    assert.equal(p.setRhythmRom(new Uint8Array(0)), ERR.OK);
    assert.equal(p.m._fm98_has_rhythm_rom(), 0);
  });

  it('does not judge a file by a header: the engine refuses by size and by blankness, and the page passes only 8192 bytes', () => {
    // a WAV header, an Ogg page and a zip header in 8192 bytes are not refused by the engine (a real ROM has no header to tell them by);
    // they decode to noise. The page decides what it passes (it passes a file only of exactly 8192 bytes).
    withOurs(() => {
      for (const head of ['RIFF', 'OggS', 'PK\u0003\u0004']) {
        const rom = noise(8192);
        rom.set(Buffer.from(head, 'latin1'));
        assert.equal(p.setRhythmRom(rom), ERR.OK, head);
        assert.equal(p.setRhythmRom(image), ERR.OK);
      }
    });
  });

  it('keeps nothing of a refused file: after the refusals it plays the image it had', () => withOurs(() => {
    p.setRhythmRom(noise(8191));
    p.setRhythmRom(new Uint8Array(8192).fill(0));
    p.m._fm98_set_rhythm_rom(1, 8192);
  }));
});

describe('a refused call leaves a module that has no ROM without one', () => {
  const noise = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + 7) & 255);

  /** Every way the call refuses: [name, call]. Each must change nothing. */
  function refusals() {
    const ptr = p.put(noise(8192));
    const small = p.put(noise(4096));
    const cases = [
      ['a file of one byte value', () => p.setRhythmRom(new Uint8Array(8192).fill(0))],
      ['a file of 0xff all through', () => p.setRhythmRom(new Uint8Array(8192).fill(0xff))],
      ['8191 bytes', () => p.setRhythmRom(noise(8191))],
      ['8193 bytes', () => p.setRhythmRom(noise(8193))],
      ['a length far beyond', () => p.m._fm98_set_rhythm_rom(ptr, 0xffffffff)],
      ['a pointer outside the buffers', () => p.m._fm98_set_rhythm_rom(1, 8192)],
      ['a null pointer', () => p.m._fm98_set_rhythm_rom(0, 8192)],
      ['a buffer that is too small', () => p.m._fm98_set_rhythm_rom(small, 8192)],
    ];
    return { cases, free: () => { p.m._fm98_free(ptr); p.m._fm98_free(small); } };
  }

  it('has no ROM before and after, and the drums stay silent, whatever the refusal', () => {
    const { cases, free } = refusals();
    try {
      for (const [name, call] of cases) {
        p.m._fm98_set_rhythm_rom(0, 0);
        p.load(drumSong());
        assert.ok(call() < 0, `${name} is refused`);
        assert.equal(p.m._fm98_has_rhythm_rom(), 0, `${name}: still no ROM`);
        assert.equal(p.renderSeconds(9).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0, `${name}: still silent`);
        p.load(drumSong()); // and after a load again (a refused file must not be what the next song plays with)
        assert.equal(p.renderSeconds(9).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0, `${name}: silent after a load too`);
      }
    } finally {
      free();
    }
  });

  it('has the same answer of has_rhythm_rom before and after every refusal, with a ROM and without one', () => {
    const { cases, free } = refusals();
    try {
      for (const withRom of [false, true]) {
        for (const [name, call] of cases) {
          p.m._fm98_set_rhythm_rom(0, 0);
          if (withRom) assert.equal(p.setRhythmRom(image), ERR.OK);
          const before = p.m._fm98_has_rhythm_rom();
          assert.ok(call() < 0, name);
          assert.equal(p.m._fm98_has_rhythm_rom(), before, `${name} (${withRom ? 'with' : 'without'} a ROM)`);
        }
      }
    } finally {
      free();
      p.m._fm98_set_rhythm_rom(0, 0);
    }
  });
});

describe('taking the ROM away silences the drums that are loaded', () => {
  it('after a song is loaded with the ROM, taking it away (with no load) makes the next drums silent', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    assert.equal(p.setRhythmRom(image), ERR.OK);
    const heard = p.renderSeconds(1); // the bass drum at the start is played, from the ROM
    assert.ok(heard.reduce((m, v) => Math.max(m, Math.abs(v)), 0) > 100);
    assert.equal(p.m._fm98_set_rhythm_rom(0, 0), ERR.OK);
    const rest = p.renderSeconds(8); // the other five drums, with no ROM and no load
    assert.equal(rest.reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0, 'no old sound is left in the chip');
  });

  it('also when the ROM is taken away before the song has played anything', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    p.setRhythmRom(image);
    p.m._fm98_set_rhythm_rom(0, 0);
    assert.equal(p.renderSeconds(9).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
  });

  it('and giving a ROM again brings the drums back from the next hit', () => {
    p.m._fm98_set_rhythm_rom(0, 0);
    p.load(drumSong());
    p.setRhythmRom(image);
    p.renderSeconds(1);
    p.m._fm98_set_rhythm_rom(0, 0);
    p.renderSeconds(2);
    assert.equal(p.setRhythmRom(image), ERR.OK);
    assert.ok(p.renderSeconds(6).reduce((m, v) => Math.max(m, Math.abs(v)), 0) > 100);
  });
});

describe('the module cannot write a file or a log (so no byte of a ROM is shown anywhere)', () => {
  it('imports no function that writes to a file descriptor', async () => {
    const dir = process.env.FM_AUDIO_PMD_DIR || defaultDir;
    const module = await WebAssembly.compile(fs.readFileSync(path.join(dir, 'pmd.wasm')));
    const names = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
    assert.ok(!names.some((n) => /fd_write|fd_pwrite|fd_close|fd_seek|path_open|proc_exit|console|emscripten_log|emscripten_out|emscripten_err/.test(n)), names.join(' '));
  });
});
