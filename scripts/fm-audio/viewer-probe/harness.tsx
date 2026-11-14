// The page of scripts/fm-audio/viewer-probe.mjs: the FM music viewer (FmMusicViewer) in the app's own styles and
// translations, opened on a song fetched from the probe's server. Vite builds it from the app's own sources (the probe maps
// `@app` and `@fm` to them): it is the viewer's code that runs here, not a copy. Not part of the app.
import '@app/shortcuts/appShortcuts';
import '@app/global.css';
import i18n from '@app/i18n';
import { createRoot } from 'react-dom/client';
import { ShortcutProvider } from '@sskrc/ui-kit/shortcuts';
import FmMusicViewer from '@fm/FmMusicViewer';
import { createFmEnvironment } from '@fm/fmRuntime';
import { createPmdView } from '@fm/pmdView';
import { shippedRhythmRom } from '@fm/rhythmRom';
import { computeStageLayout } from '@fm/fmDraw';
import { FM_PALETTE, groupInk } from '@fm/palette';
import { NARROW_BREAKPOINT } from '@app/components/FileExplorer/Viewers/Common/useElementWidth';
import type { FmEnvironment, FmWorkerLike } from '@fm/fmPlayer';
import type { WorkerRequest, WorkletEvent } from '@fm/engine-protocol';

declare global {
  interface Window {
    __probe: {
      /** What the page sent the Worker (not the PCM: that goes by its own channel). */
      posted: WorkerRequest[];
      workers: number;
      contexts: number;
      /** The Worklet's latest report: how much it played, underruns, the peak. */
      stat: Extract<WorkletEvent, { type: 'stat' }> | null;
      draws: number;
      ready: boolean;
      /** The lit meter segments and the lit key of a row of the stage canvas, read from its pixels. */
      readRow(index: number): { segments: number; keyX: number | null; silenced: boolean };
      layoutOf(rows: number): ReturnType<typeof computeStageLayout> & { canvasWidth: number };
      /** The output's analyser, read now: where the energy is (the loudest bin and the median, in the analyser's bytes). */
      spectrum(): { max: number; median: number; loudestHz: number; bins: number; timePeak: number; timeRms: number; fftSize: number; smoothing: number; minDb: number; maxDb: number } | null;
    };
  }
}

const params = new URLSearchParams(location.search);
const song = params.get('song') ?? 'LOFI3.M2';
document.documentElement.dataset.theme = params.get('theme') ?? 'dark';

const probe: Window['__probe'] = {
  posted: [], workers: 0, contexts: 0, stat: null, draws: 0, ready: false,
  readRow: () => ({ segments: 0, keyX: null, silenced: false }),
  spectrum: () => null,
  layoutOf: (rows) => ({ ...computeStageLayout(0, rows, false), canvasWidth: 0 }),
};
window.__probe = probe;

// count the AudioContexts (a silent run makes none) and the stage canvas's redraws
const NativeContext = window.AudioContext;
if (NativeContext) {
  window.AudioContext = class extends NativeContext {
    constructor(options?: AudioContextOptions) {
      super(options);
      probe.contexts++;
    }
  };
}
// the analyser the output makes, to read what the spectrum is drawn from
const analysers: AnalyserNode[] = [];
if (NativeContext) {
  const createAnalyser = NativeContext.prototype.createAnalyser;
  NativeContext.prototype.createAnalyser = function (this: AudioContext) {
    const analyser = createAnalyser.call(this);
    analysers.push(analyser);
    return analyser;
  };
}
probe.spectrum = () => {
  const analyser = analysers[analysers.length - 1];
  if (!analyser) return null;
  const bins = new Uint8Array(analyser.frequencyBinCount);
  analyser.getByteFrequencyData(bins);
  const sorted = [...bins].sort((a, b) => a - b);
  const loudest = bins.indexOf(Math.max(...bins));
  const wave = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(wave);
  let peak = 0;
  let sum = 0;
  for (const value of wave) { peak = Math.max(peak, Math.abs(value)); sum += value * value; }
  return {
    max: sorted[sorted.length - 1], median: sorted[sorted.length >> 1], loudestHz: Math.round((loudest * analyser.context.sampleRate) / 2 / bins.length), bins: bins.length,
    timePeak: peak, timeRms: Math.sqrt(sum / wave.length), fftSize: analyser.fftSize, smoothing: analyser.smoothingTimeConstant, minDb: analyser.minDecibels, maxDb: analyser.maxDecibels,
  };
};
const nativeClear = CanvasRenderingContext2D.prototype.clearRect;
CanvasRenderingContext2D.prototype.clearRect = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof nativeClear>) {
  probe.draws++;
  return nativeClear.apply(this, args);
};

/** The real environment, with what the page sends the Worker and what the Worklet reports written down. */
function observedEnvironment(): FmEnvironment {
  const base = createFmEnvironment();
  return {
    ...base,
    createWorker: () => {
      probe.workers++;
      const worker = base.createWorker() as FmWorkerLike;
      const post = worker.postMessage.bind(worker);
      worker.postMessage = (message, transfer) => {
        probe.posted.push(message);
        post(message, transfer);
      };
      return worker;
    },
    createAudioOutput: async (rate) => {
      const real = await base.createAudioOutput(rate);
      let handler: ((event: WorkletEvent) => void) | null = null;
      real.onEvent = (event) => {
        if (event.type === 'stat') probe.stat = event;
        handler?.(event);
      };
      return Object.defineProperty({ ...real, openChannel: () => real.openChannel(), send: (request: Parameters<typeof real.send>[0]) => real.send(request), resume: () => real.resume(), close: () => real.close(), now: () => real.now() }, 'onEvent', {
        get: () => handler,
        set: (value) => { handler = value; },
      });
    },
  };
}

const engine = createPmdView(observedEnvironment, () => shippedRhythmRom(window.location.origin));

function stageCanvas(): HTMLCanvasElement | null {
  return document.querySelector<HTMLCanvasElement>('canvas[aria-hidden="true"]');
}

const sameColor = (a: Uint8ClampedArray, hex: string) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return Math.abs(a[0] - (n >> 16)) < 3 && Math.abs(a[1] - ((n >> 8) & 255)) < 3 && Math.abs(a[2] - (n & 255)) < 3;
};

probe.layoutOf = (rows) => {
  const canvas = stageCanvas();
  const root = document.querySelector<HTMLElement>('.vw-shell');
  const width = canvas ? Number.parseFloat(canvas.style.width) : 0;
  const narrow = root ? root.clientWidth < NARROW_BREAKPOINT : false;
  return { ...computeStageLayout(width, rows, narrow), canvasWidth: width };
};

probe.readRow = (index) => {
  const canvas = stageCanvas();
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return { segments: 0, keyX: null, silenced: false };
  const rows = document.querySelectorAll('ul li').length;
  const layout = probe.layoutOf(rows);
  const dpr = canvas.width / layout.width;
  const y = layout.headH + index * layout.rowH;
  const ink = groupInk('fm');
  const pixel = (x: number, yy: number) => ctx.getImageData(Math.round(x * dpr), Math.round(yy * dpr), 1, 1).data;
  let segments = 0;
  let silenced = false;
  const meterY = y + layout.rowH / 2;
  for (let seg = 0; seg < layout.meter.segs; seg++) {
    const color = pixel(layout.meter.x + seg * (layout.meter.segW + layout.meter.gap) + 1, meterY);
    if (sameColor(color, ink.on) || sameColor(color, FM_PALETTE.clip)) segments++;
    if (sameColor(color, FM_PALETTE.silenced)) silenced = true;
  }
  // the lit key: the first x on the keyboard, a pixel below the top of the white keys, in the lit colour
  let keyX: number | null = null;
  for (let x = layout.keys.x; x < layout.keys.x + layout.keys.width; x++) {
    if (sameColor(pixel(x, y + layout.rowH - 6), ink.on)) { keyX = x; break; }
  }
  return { segments, keyX, silenced };
};

const container = document.getElementById('root')!;
const bytes = new Uint8Array(await (await fetch(`/probe-files/${song}`)).arrayBuffer());
if (params.get('lang')) await i18n.changeLanguage(params.get('lang')!);
createRoot(container).render(
  <ShortcutProvider>
    <div style={{ width: '100vw', height: '100vh' }}>
      <FmMusicViewer engine={engine} song={bytes} filename={song} />
    </div>
  </ShortcutProvider>,
);
probe.ready = true;
