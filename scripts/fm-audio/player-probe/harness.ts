// The page of scripts/fm-audio/player-probe.mjs: drives the FM player (FmPlayer) the way a screen will, in a real
// browser, and reports what it saw. Built by Vite from the app's own sources (the probe maps `@fm` to them): it is the
// player's code that runs here, not a copy.
import { FmPlayer, type FmEnvironment } from '@fm/fmPlayer';
import { createFmEnvironment } from '@fm/fmRuntime';
import { decodePmdState } from '@fm/pmdState';

declare global {
  interface Window {
    fmProbe: Record<string, (...args: never[]) => Promise<unknown>>;
    __ready?: boolean;
    __contexts: number;
  }
}

// Count the AudioContexts the page makes (a silent run must make none), and keep them (a context nobody closes holds the audio device).
window.__contexts = 0;
const contextList: AudioContext[] = [];
const NativeContext = window.AudioContext;
if (NativeContext) {
  window.AudioContext = class extends NativeContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      window.__contexts++;
      contextList.push(this);
    }
  };
}

// Keep the connections of the audio graph, to say where the sound goes (an analyser that sees the sound proves the node before it;
// this proves the rest, whatever --mute-audio does to the speakers).
const connections: string[][] = [];
const nativeConnect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
(AudioNode.prototype as unknown as { connect: unknown }).connect = function (this: AudioNode, ...args: unknown[]) {
  const target = args[0];
  connections.push([this.constructor.name, (target as { constructor?: { name?: string } })?.constructor?.name ?? String(target)]);
  return nativeConnect.apply(this, args);
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bytes = async (name: string) => new Uint8Array(await (await fetch(`/probe-files/${name}`)).arrayBuffer());
const RATE = 55467;

interface Captured { epoch: number; startFrame: number; frames: number; pcm: Int16Array }

/** The real environment, with the PCM on its way to the Worklet copied (what the Worker sent is what is checked), and a hook on the Worker. */
function makeEnvironment(options: { worker?: 'real' | 'hang-once'; gateOutput?: Promise<void>; onOutputRequested?: () => void } = {}) {
  const base = createFmEnvironment();
  const captured: Captured[] = [];
  const workers: Worker[] = [];
  let made = 0;
  const env: FmEnvironment = {
    ...base,
    createWorker: () => {
      made++;
      const worker = options.worker === 'hang-once' && made === 1 ? new Worker('/probe-files/hang.worker.js') : (base.createWorker() as unknown as Worker);
      workers.push(worker);
      return worker as unknown as ReturnType<FmEnvironment['createWorker']>;
    },
    createAudioOutput: async (rate) => {
      options.onOutputRequested?.();
      if (options.gateOutput) await options.gateOutput;
      const real = await base.createAudioOutput(rate);
      const wrapped = {
        ...real,
        openChannel(): MessagePort {
          const toWorker = real.openChannel(); // the Worker's end of the channel to the Worklet
          const tap = new MessageChannel();
          tap.port1.onmessage = (event) => {
            const data = event.data;
            if (data.type === 'pcm') captured.push({ epoch: data.epoch, startFrame: data.startFrame, frames: data.frames, pcm: new Int16Array(data.pcm.slice(0)) });
            toWorker.postMessage(data, data.pcm ? [data.pcm] : []);
          };
          toWorker.onmessage = (event) => tap.port1.postMessage(event.data);
          return tap.port2;
        },
      };
      Object.defineProperty(wrapped, 'onEvent', { get: () => real.onEvent, set: (value) => { real.onEvent = value; } });
      return wrapped;
    },
  };
  return { env, captured, workers };
}

let reference: Int16Array | null = null;
async function loadReference(): Promise<Int16Array> {
  if (!reference) {
    const raw = await bytes('lofi3-30s.pcm');
    reference = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  }
  return reference;
}

/** Every captured block is the reference PCM at the frame it says it starts at, and the blocks of an epoch follow each other. */
function verify(captured: Captured[], ref: Int16Array) {
  let compared = 0;
  let mismatched = 0;
  let outOfReference = 0;
  const byEpoch = new Map<number, Captured[]>();
  for (const block of captured) {
    const from = block.startFrame * 2;
    if (from + block.pcm.length > ref.length) { outOfReference++; continue; }
    compared++;
    for (let i = 0; i < block.pcm.length; i++) {
      if (ref[from + i] !== block.pcm[i]) { mismatched++; break; }
    }
    byEpoch.set(block.epoch, [...(byEpoch.get(block.epoch) ?? []), block]);
  }
  let gaps = 0;
  for (const blocks of byEpoch.values()) for (let i = 1; i < blocks.length; i++) if (blocks[i].startFrame !== blocks[i - 1].startFrame + blocks[i - 1].frames) gaps++;
  return { total: captured.length, compared, mismatched, outOfReference, gaps, epochs: [...byEpoch.keys()] };
}

/** The peak of the first epoch's sound over its first `frames` frames (the part that was played, when `frames` is how much was). */
function peakOverFirst(captured: Captured[], frames: number): number {
  let peak = 0;
  for (const block of captured) {
    if (block.epoch !== captured[0].epoch || block.startFrame >= frames) continue;
    const count = Math.min(block.frames, frames - block.startFrame) * 2;
    for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(block.pcm[i]));
  }
  return peak / 32768;
}

async function until(what: string, test: () => boolean, ms: number): Promise<number> {
  const start = performance.now();
  while (!test()) {
    if (performance.now() - start > ms) throw new Error(`timed out: ${what}`);
    await sleep(10);
  }
  return performance.now() - start;
}

function sampler(player: FmPlayer) {
  const samples: { wall: number; pos: number; status: string }[] = [];
  let stop = false;
  const done = (async () => {
    while (!stop) {
      samples.push({ wall: performance.now(), pos: player.positionSec(), status: player.getSnapshot().status });
      await sleep(40);
    }
  })();
  return { samples, finish: async () => { stop = true; await done; } };
}

/** How far the song position strays from a clock that runs at 1 s per s from the first moment it moves. */
function drift(samples: { wall: number; pos: number }[]) {
  const first = samples.findIndex((s) => s.pos > 0);
  if (first < 0) return { firstMovedAfterMs: null, maxDriftMs: null, rate: null };
  const base = samples[first];
  let max = 0;
  for (const s of samples.slice(first)) max = Math.max(max, Math.abs(s.pos - base.pos - (s.wall - base.wall) / 1000) * 1000);
  const last = samples[samples.length - 1];
  return { firstMovedAfterMs: base.wall - samples[0].wall, maxDriftMs: max, rate: (last.pos - base.pos) / ((last.wall - base.wall) / 1000) };
}

const describeError = (e: unknown) => (e instanceof Error ? `${e.name}${(e as { code?: string }).code ? `:${(e as { code?: string }).code}` : ''}: ${e.message}` : String(e));

window.fmProbe = {
  async env() {
    return {
      isSecureContext: window.isSecureContext, crossOriginIsolated: window.crossOriginIsolated,
      audioWorkletNode: typeof AudioWorkletNode !== 'undefined', contextHasAudioWorklet: 'audioWorklet' in AudioContext.prototype,
      capability: createFmEnvironment().capability,
    };
  },

  /** Plays LOFI3 for `seconds`: the clock, the blocks, the sound (audio runs), the state. */
  async play(seconds: number) {
    const ref = await loadReference();
    const { env, captured } = makeEnvironment();
    const player = new FmPlayer(env);
    const t0 = performance.now();
    const info = await player.load(await bytes('LOFI3.M2'));
    const loadMs = performance.now() - t0;
    const snapshot = player.getSnapshot();
    await player.play();
    const run = sampler(player);
    await sleep(seconds * 1000);
    await run.finish();
    const layout = snapshot.engine!.stateLayout;
    const frame = player.frameState();
    const state = frame ? decodePmdState(frame.state, layout) : null;
    const diagnostics = player.diagnostics();
    const context = player.analyser?.context as AudioContext | undefined;
    player.pause();
    const held = player.positionSec();
    await sleep(1000);
    const heldAfter = player.positionSec();
    const result = {
      mode: snapshot.mode, silentReason: snapshot.silentReason, loadMs, title: new TextDecoder('latin1').decode(info.text[0] ?? new Uint8Array()), tones: info.tones.length,
      durationSec: snapshot.durationSec, contextRate: context?.sampleRate ?? null, contexts: window.__contexts,
      ...drift(run.samples), position: held, pauseHoldChangeMs: Math.abs(heldAfter - held) * 1000,
      playingTracks: state?.tracks.filter((t) => t.playing).length ?? null, maxLevel: state ? Math.max(...state.tracks.map((t) => t.level)) : null, tempo: state?.tempo ?? null,
      diagnostics, verify: verify(captured, ref), playedPeakLow: peakOverFirst(captured, Math.max(0, diagnostics.played - 0.3 * RATE)), playedPeakHigh: peakOverFirst(captured, diagnostics.played + 0.3 * RATE), statusAfterPause: player.getSnapshot().status,
    };
    player.dispose();
    return result;
  },

  /** Plays 30 s and keeps every block the Worker sent: the contiguous PCM is the engine's golden (checked in Node against the reference). */
  async soak(seconds: number) {
    const ref = await loadReference();
    const { env, captured } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    await player.play();
    await sleep(seconds * 1000);
    const diagnostics = player.diagnostics();
    const position = player.positionSec();
    player.dispose();
    const v = verify(captured, ref);
    // the blocks from frame 0 on, as one run: what the speakers got
    return { position, diagnostics, verify: v, blocks: captured.length };
  },

  /** Seeks while playing and while paused, forward and back: the position, the epochs, the blocks and how long the engine takes. */
  async seek() {
    const ref = await loadReference();
    const { env, captured } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    await player.play();
    await sleep(2000);
    const steps: Record<string, unknown>[] = [];
    const seekTo = async (sec: number) => {
      const before = player.getSnapshot().epoch;
      const t = performance.now();
      player.seek(sec);
      const shown = player.positionSec();
      const seekedMs = await until('seeked', () => !player.getSnapshot().seeking, 20000);
      const movedMs = await until('moving', () => player.positionSec() > sec + 0.3, 20000);
      steps.push({ sec, epochs: [before, player.getSnapshot().epoch], shownAtOnce: shown, seekedMs: Math.round(seekedMs), movingMs: Math.round(movedMs), position: player.positionSec(), wallMs: Math.round(performance.now() - t) });
    };
    await seekTo(20);
    await seekTo(3);
    await seekTo(25);
    // paused seek: the position is the target, the state is of the target
    player.pause();
    player.seek(10);
    await until('paused seeked', () => !player.getSnapshot().seeking, 20000);
    await sleep(300);
    const frame = player.frameState();
    const pausedSeek = { position: player.positionSec(), stateStartFrame: frame?.startFrame ?? null, expectedFrame: 10 * RATE, status: player.getSnapshot().status };
    await sleep(1000);
    const pausedHold = player.positionSec();
    await player.play();
    await until('resumed', () => player.positionSec() > 10.4, 10000);
    const diagnostics = player.diagnostics();
    player.dispose();
    return { steps, pausedSeek, pausedHold, diagnostics, verify: verify(captured, ref) };
  },

  /** How fast the engine goes in a Worker: blocks with no limit, and a long forward and a long backward seek (a silent run: no one is waiting for the sound). */
  async speed() {
    const { env, workers } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    const worker = workers[workers.length - 1];
    const epoch = player.getSnapshot().epoch;
    const before = player.diagnostics().blocksReceived;
    const start = performance.now();
    worker.postMessage({ type: 'credit', epoch, frame: 1e12 });
    await sleep(3000);
    const blocks = player.diagnostics().blocksReceived - before;
    const renderSeconds = (performance.now() - start) / 1000;
    const renderRealtime = (blocks * 4096) / RATE / renderSeconds;
    const timeSeek = async (sec: number) => {
      const t = performance.now();
      player.seek(sec);
      await until('seeked', () => !player.getSnapshot().seeking, 60000);
      return { sec, ms: Math.round(performance.now() - t), realtime: sec / ((performance.now() - t) / 1000) };
    };
    // the free run above left the song far on: back to the start (a reload), then 100 s forward is a skip of 100 s, and back to 90 s is a reload and a skip of 90 s
    await timeSeek(0);
    const forward = await timeSeek(100);
    const back = await timeSeek(90);
    const near = await timeSeek(2);
    player.dispose();
    return { blocks, renderSeconds, renderRealtime, forward, back, near };
  },

  /** A song with no loop: it ends, says so, and plays again from the start. */
  async ended() {
    const { env } = makeEnvironment();
    const player = new FmPlayer(env, { loops: 1 });
    await player.load(await bytes('TINY-noloop.M'), [], { loops: 1 });
    const duration = player.getSnapshot().durationSec;
    await player.play();
    const first = await until('ended', () => player.getSnapshot().status === 'ended', 20000).catch(() => -1);
    if (first < 0) return { timedOut: true, snapshot: { ...player.getSnapshot(), info: null }, position: player.positionSec(), diagnostics: player.diagnostics() };
    const endPosition = player.positionSec();
    await player.play();
    const restarted = player.getSnapshot().status;
    const again = await until('ended again', () => player.getSnapshot().status === 'ended', 20000);
    player.dispose();
    return { duration, firstEndedAfterMs: Math.round(first), endPosition, statusAfterPlay: restarted, secondEndedAfterMs: Math.round(again) };
  },

  /** A song the engine cuts (stalled): the Worker is ended and a new one makes the next song. */
  async hostile() {
    const { env } = makeEnvironment();
    const player = new FmPlayer(env);
    const t0 = performance.now();
    await player.load(await bytes('FLOOD.M')).catch((e) => describeError(e));
    const loadedMs = performance.now() - t0;
    const stalledMs = await until('error', () => player.getSnapshot().status === 'error', 10000);
    const failed = player.getSnapshot().error;
    const discarded = player.diagnostics().discardedWorkers;
    const t1 = performance.now();
    await player.load(await bytes('LOFI3.M2'));
    const recoveryMs = performance.now() - t1;
    await player.play();
    const run = sampler(player);
    await sleep(1500);
    await run.finish();
    const after = { status: player.getSnapshot().status, position: player.positionSec(), blocks: player.diagnostics().blocksReceived };
    player.dispose();
    return { loadedMs: Math.round(loadedMs), stalledAfterLoadMs: Math.round(stalledMs), failed, discarded, recoveryMs: Math.round(recoveryMs), after };
  },

  /** A Worker that hangs in a call: the watchdog ends it, and the page keeps its frames meanwhile. */
  async hang(watchdogMs: number) {
    const { env, workers } = makeEnvironment({ worker: 'hang-once' });
    const player = new FmPlayer(env, { watchdogMs, tickMs: 100 });
    const gaps: number[] = [];
    let last = performance.now();
    let looping = true;
    const frames = (async () => {
      while (looping) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const now = performance.now();
        gaps.push(now - last);
        last = now;
      }
    })();
    const t0 = performance.now();
    const outcome = await player.load(await bytes('LOFI3.M2')).then(() => 'loaded', (e) => describeError(e));
    const hangMs = performance.now() - t0;
    looping = false;
    await frames;
    const discarded = player.diagnostics().discardedWorkers;
    const t1 = performance.now();
    const info = await player.load(await bytes('LOFI3.M2'));
    const recoveryMs = performance.now() - t1;
    const result = { outcome, hangMs: Math.round(hangMs), watchdogMs, discarded, workersMade: workers.length, maxFrameGapMs: Math.round(Math.max(...gaps)), frameCount: gaps.length, recoveryMs: Math.round(recoveryMs), title: new TextDecoder('latin1').decode(info.text[0] ?? new Uint8Array()) };
    player.dispose();
    return result;
  },

  /** A seek and, at once, a pause: the song stays where it was sent (the Worklet has nothing of the new epoch to say where it is). */
  async seekPause() {
    const { env } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    await player.play();
    await sleep(1200);
    player.seek(15);
    player.pause();
    const atOnce = player.positionSec();
    await sleep(1500);
    const held = player.positionSec();
    const frame = player.frameState();
    const result = { atOnce, held, status: player.getSnapshot().status, seeking: player.getSnapshot().seeking, stateStartFrame: frame?.startFrame ?? null, expectedFrame: Math.round(15 * RATE) };
    player.dispose();
    return result;
  },

  /** Forty seeks, one every 5 ms, to places chosen by a fixed seed, and then one that stays: the player ends up where it was sent and plays on. */
  async seekSpam() {
    const ref = await loadReference();
    const { env, captured } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    await player.play();
    await sleep(500);
    let seed = 7;
    const next = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) {
      player.seek(next() * 25);
      await sleep(5);
    }
    player.seek(12);
    const settledMs = await until('seeked', () => !player.getSnapshot().seeking, 60000);
    const at = player.positionSec();
    const movedMs = await until('moving', () => player.positionSec() > 12.4, 10000);
    const diagnostics = player.diagnostics();
    const result = { epoch: player.getSnapshot().epoch, settledMs: Math.round(settledMs), movedMs: Math.round(movedMs), wallMs: Math.round(performance.now() - t0), positionAtSeeked: at, status: player.getSnapshot().status, diagnostics, verify: verify(captured, ref) };
    player.dispose();
    return result;
  },

  /** Ten loads, none awaited: the last one is the one that stays, the others say they were superseded, and there is one Worker. */
  async loadSpam() {
    const { env, workers } = makeEnvironment();
    const player = new FmPlayer(env);
    const song = await bytes('LOFI3.M2');
    const outcomes = await Promise.all(Array.from({ length: 10 }, () => player.load(song).then(() => 'loaded', (e) => describeError(e))));
    await player.play();
    await sleep(1200);
    const result = { outcomes, workers: workers.length, status: player.getSnapshot().status, position: player.positionSec(), epoch: player.getSnapshot().epoch };
    player.dispose();
    return result;
  },

  /** The player is disposed while its AudioContext is being made: the context is closed when it is made, and the load stops waiting. */
  async disposeDuringContext() {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    let requested: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => { requested = resolve; });
    const { env } = makeEnvironment({ gateOutput: gate, onOutputRequested: requested });
    const before = contextList.length;
    const player = new FmPlayer(env);
    const loading = player.load(await bytes('LOFI3.M2')).then(() => 'loaded', (e) => describeError(e));
    await asked;
    player.dispose();
    const outcome = await loading;
    open();
    const closedAfterMs = await until('context made and closed', () => contextList.length > before && contextList[before].state === 'closed', 10000).catch(() => -1);
    return { outcome, contextsMade: contextList.length - before, state: contextList[before]?.state ?? null, closedAfterMs: Math.round(closedAfterMs) };
  },

  /** Where the sound goes: Worklet to analyser to the destination, and the analyser sees the sound. */
  async graph() {
    const before = connections.length;
    const { env } = makeEnvironment();
    const player = new FmPlayer(env);
    await player.load(await bytes('LOFI3.M2'));
    await player.play();
    const analyser = player.analyser;
    let peak = 0;
    const data = new Float32Array(analyser?.fftSize ?? 0);
    const end = performance.now() + 3000;
    while (performance.now() < end) {
      analyser?.getFloatTimeDomainData(data);
      for (const v of data) peak = Math.max(peak, Math.abs(v));
      await sleep(20);
    }
    const result = { connections: connections.slice(before), analyserPeak: peak, contextState: (analyser?.context as AudioContext | undefined)?.state ?? null };
    player.dispose();
    return result;
  },

  /** What the dev page can do with no sound: the state moves on a silent clock. */
  async silent(seconds: number) {
    const { env } = makeEnvironment();
    const player = new FmPlayer(env);
    const info = await player.load(await bytes('LOFI3.M2'));
    const snapshot = player.getSnapshot();
    await player.play();
    const run = sampler(player);
    const levels: number[] = [];
    const end = performance.now() + seconds * 1000;
    while (performance.now() < end) {
      const frame = player.frameState();
      if (frame) levels.push(Math.max(...decodePmdState(frame.state, snapshot.engine!.stateLayout).tracks.map((t) => t.level)));
      await sleep(50);
    }
    await run.finish();
    const result = {
      mode: snapshot.mode, silentReason: snapshot.silentReason, contexts: window.__contexts, title: new TextDecoder('latin1').decode(info.text[0] ?? new Uint8Array()),
      ...drift(run.samples), position: player.positionSec(), levelsSeen: levels.length, maxLevel: Math.max(0, ...levels), diagnostics: player.diagnostics(),
    };
    player.dispose();
    return result;
  },
};

window.__ready = true;
