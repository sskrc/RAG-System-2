// The scenarios of the engine's golden: voices of our own and the calls played on them. The native harness plays them from the text `toScript` makes
// (golden-from-native.mjs: the PCM's sha256 is the native one's), and the WASM plays the same steps (syx-engine.test.mjs): the two must be the same bytes.
import { dx7Voice, tx81zVoice, toHex } from './voice-builder.mjs';

const sec = (rate, s) => Math.round(rate * s);

/** The steps: ['on', note, velocity] ['off', note] ['alloff'] ['render', frames] ['voice', bytes]. */
export function scenarios() {
  const out = [];
  const add = (name, kind, voice, steps) => out.push({ name, kind, voice, steps });
  const R = 44100;
  const Q = 55930;

  // ── DX7
  add('dx7-sine-a4', 0, dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }), [['on', 69, 100], ['render', sec(R, 0.5)], ['off', 69], ['render', sec(R, 0.5)]]);
  add('dx7-epiano', 0, dx7Voice({
    algorithm: 4, feedback: 4, name: 'E.PIANO',
    ops: [{ out: 99, rates: [95, 20, 20, 50], levels: [99, 95, 0, 0] }, { out: 70, coarse: 14, rates: [95, 29, 20, 50], levels: [99, 80, 0, 0] }, { out: 99, rates: [95, 20, 20, 50], levels: [99, 95, 0, 0] }, { out: 60, coarse: 1, fine: 20, rates: [95, 50, 35, 78], levels: [99, 75, 0, 0] }, { out: 99 }, { out: 99 }],
  }), [['on', 60, 100], ['render', sec(R, 0.2)], ['on', 64, 90], ['on', 67, 80], ['render', sec(R, 0.4)], ['off', 60], ['off', 64], ['render', sec(R, 0.4)]]);
  add('dx7-lfo-pitch', 0, dx7Voice({ algorithm: 31, ops: [{ out: 99 }], lfo: { speed: 60, delay: 20, pmd: 60, amd: 0, wave: 4 }, pms: 5 }), [['on', 60, 100], ['render', sec(R, 0.8)]]);
  add('dx7-top-of-the-table', 0, dx7Voice({
    algorithm: 31, pitchEg: { rates: [99, 99, 99, 99], levels: [99, 99, 99, 99] },
    ops: [{ out: 99, coarse: 31, fine: 99 }, { out: 99, coarse: 31 }, { out: 99, mode: 1, coarse: 3, fine: 99 }, { out: 80 }, { out: 80 }, { out: 80 }],
  }), [['on', 127, 127], ['render', 4096], ['off', 127], ['on', 0, 1], ['render', 4096]]);
  add('dx7-velocity-transpose', 0, dx7Voice({ algorithm: 31, transpose: 36, ops: [{ out: 90, kvs: 7 }, { out: 90, kvs: 3, coarse: 2 }] }), [['on', 48, 20], ['render', sec(R, 0.3)], ['alloff'], ['render', sec(R, 0.2)], ['on', 48, 127], ['render', sec(R, 0.3)]]);
  add('dx7-voice-switch', 0, dx7Voice({ algorithm: 31, ops: [{ out: 99 }] }), [
    ['on', 60, 100], ['render', 4096], ['voice', dx7Voice({ algorithm: 4, feedback: 7, ops: [{ out: 99 }, { out: 80, coarse: 3 }, { out: 99 }, { out: 70 }, { out: 99 }, { out: 60 }] })], ['render', 4096], ['on', 62, 100], ['render', 8192],
  ]);
  add('dx7-sixteen-and-one', 0, dx7Voice({ algorithm: 31, ops: [{ out: 80, rates: [99, 40, 40, 40], levels: [99, 90, 80, 0] }] }), [
    ...Array.from({ length: 17 }, (_, i) => ['on', 40 + i, 100]), ['render', 4096], ['alloff'], ['render', 4096],
  ]);

  // the slots of the sixteen notes used again after they were let go: what the first notes left in them (the feedback memory) is not in the second notes' sound
  add('dx7-slot-reuse', 0, dx7Voice({ algorithm: 0, feedback: 7, ops: [{ out: 99, rates: [99, 99, 99, 99], levels: [99, 99, 99, 0] }, { out: 99 }, { out: 90 }, { out: 99 }, { out: 99 }, { out: 99, coarse: 5 }] }), [
    ...Array.from({ length: 16 }, (_, i) => ['on', 36 + i * 3, 100]), ['render', 4096], ['alloff'], ['render', 1024],
    ...Array.from({ length: 16 }, (_, i) => ['on', 37 + i * 3, 90]), ['render', 4096],
  ]);

  // ── TX81Z
  add('tx81z-sine-a4', 1, tx81zVoice({ algorithm: 7, ops: [{ out: 99 }] }), [['on', 69, 100], ['render', sec(Q, 0.5)], ['off', 69], ['render', sec(Q, 0.5)]]);
  add('tx81z-fm-decay', 1, tx81zVoice({
    algorithm: 0, feedback: 5, name: 'FM DECAY',
    ops: [{ out: 99, ar: 31, d1r: 12, d2r: 4, rr: 8, d1l: 6 }, { out: 60, ar: 31, d1r: 20, crs: 8, osw: 3 }, { out: 99, osw: 1 }, { out: 55, crs: 12, osw: 5 }],
  }), [['on', 55, 100], ['render', sec(Q, 0.6)], ['off', 55], ['render', sec(Q, 0.4)]]);
  add('tx81z-lfo-fixed', 1, tx81zVoice({
    algorithm: 7, pms: 4, ams: 2, lfo: { speed: 60, delay: 0, pmd: 70, amd: 50, wave: 2 },
    ops: [{ out: 90, ame: 1 }, { out: 80, fix: 1, fixrg: 3, crs: 40, fine: 5 }, { out: 70, shft: 2, osw: 6, ebs: 3 }, { out: 60, shft: 3, det: 6, rs: 3 }],
  }), [['on', 64, 100], ['render', sec(Q, 0.6)]]);
  add('tx81z-velocity-transpose-overflow', 1, tx81zVoice({ algorithm: 7, transpose: 12, ops: [{ out: 90, kvs: 7 }, { out: 90, kvs: 2, crs: 6 }] }), [
    ...Array.from({ length: 9 }, (_, i) => ['on', 50 + i * 2, 30 + i * 12]), ['render', 8192], ['alloff'], ['render', 4096],
  ]);
  add('tx81z-edges', 1, tx81zVoice({ algorithm: 3, feedback: 7, ops: [{ out: 99, crs: 63, det: 0 }, { out: 99, crs: 63, det: 6 }, { out: 99, crs: 0 }, { out: 99, crs: 1 }] }), [['on', 127, 127], ['render', 4096], ['off', 127], ['on', 0, 1], ['render', 4096]]);
  return out;
}

/** The text the native harness reads. */
export function toScript(scenario) {
  const lines = [`voice ${toHex(scenario.voice)}`];
  for (const [kind, a, b] of scenario.steps) {
    if (kind === 'voice') lines.push(`voice ${toHex(a)}`);
    else if (kind === 'on') lines.push(`on ${a} ${b}`);
    else if (kind === 'off') lines.push(`off ${a}`);
    else if (kind === 'alloff') lines.push('alloff');
    else if (kind === 'render') for (let left = a; left > 0; left -= 4096) lines.push(`render ${Math.min(4096, left)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Plays the steps on a client (the WASM's) and gives the PCM. */
export function play(syx, scenario) {
  const rate = syx.start(scenario.kind);
  if (rate < 0) throw new Error(`start gave ${rate}`);
  let r = syx.setVoice(scenario.voice);
  if (r < 0) throw new Error(`voice gave ${r}`);
  const chunks = [];
  for (const [kind, a, b] of scenario.steps) {
    if (kind === 'voice') r = syx.setVoice(a);
    else if (kind === 'on') r = syx.noteOn(a, b);
    else if (kind === 'off') r = syx.noteOff(a);
    else if (kind === 'alloff') r = syx.allOff();
    else if (kind === 'render') chunks.push(syx.render(a));
    if (r < 0) throw new Error(`${kind} gave ${r}`);
  }
  const all = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return all;
}
