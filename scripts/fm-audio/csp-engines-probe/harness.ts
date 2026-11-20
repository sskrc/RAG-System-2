// The page of scripts/fm-audio/csp-engines-probe.mjs (F13): for every engine of the viewer's table (FM_ENGINES), the app's own code
// makes the engine's Worker (the one Vite builds) and the AudioWorklet, under the production policy, and reports what happened.
import { FM_ENGINES } from '@fm/fmEngines';
import { FmPlayer } from '@fm/fmPlayer';
import type { WorkerEvent } from '@fm/engine-protocol';

declare global { interface Window { __rows?: unknown[]; __done?: boolean; __worklet: { loaded: number; failed: string[] } } }

window.__worklet = { loaded: 0, failed: [] };
const add = AudioWorklet.prototype.addModule;
AudioWorklet.prototype.addModule = function (...a: Parameters<typeof add>) {
  return add.apply(this, a).then((r) => { window.__worklet.loaded++; return r; }, (e) => { window.__worklet.failed.push(String(e)); throw e; });
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const bytes = async (name: string) => new Uint8Array(await (await fetch(`/probe-files/${name}`)).arrayBuffer());
/** One song per engine id of the table (the file a user would open), when the engine plays a song through FmPlayer. */
const SONGS: Record<string, string> = {
  pmd: 'LOFI3.M2', fmp: 'CC0-FMP.OZI', kss: 'THREE.KSS', mdx: 'PCM.MDX', gme: 'fuzz-seed.nsfe', vgm: 'opn.vgm', 'furnace-fur': 'genesis.fur', 'furnace-dmf': 'genesis.dmf',
};

const rows: Record<string, unknown>[] = [];
window.__rows = rows;
const seen = new Set<string>();
(async () => {
  for (const row of FM_ENGINES) {
    const record: Record<string, unknown> = { row: row.id };
    rows.push(record);
    try {
      const view = await row.load();
      record.engine = view.id;
      if (view.voiceFile) { record.note = 'no engine (a voice file)'; continue; }
      const env = view.createEnvironment();
      // 1. the Worker starts and its WASM is compiled (what FmPlayer asks first)
      if (!seen.has(env.moduleUrl)) {
        seen.add(env.moduleUrl);
        const urls = env.resolveEngine ? await env.resolveEngine() : { moduleUrl: env.moduleUrl };
        const worker = env.createWorker();
        const errors: string[] = [];
        worker.onerror = (e) => errors.push(String((e as ErrorEvent).message ?? e));
        const ready = await new Promise<WorkerEvent | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 20000);
          worker.onmessage = (e) => { if (e.data.type === 'ready' || e.data.type === 'error') { clearTimeout(timer); resolve(e.data); } };
          worker.postMessage({ type: 'init', moduleUrl: urls.moduleUrl, wasmUrl: urls.wasmUrl });
        });
        record.workerReady = ready?.type === 'ready';
        record.workerErrors = errors;
        if (ready && ready.type === 'error') record.workerMessage = ready.message;
        if (ready?.type === 'ready') record.sampleRate = (ready as { engine: { sampleRate: number } }).engine.sampleRate;
        worker.terminate();
      } else record.note = 'same engine as an earlier row';
      // 2. a song: load, play on the Worklet, the clock moves
      const song = SONGS[row.id];
      if (song && !view.voiceBank) {
        const player = new FmPlayer(view.createEnvironment());
        try {
          const info = await player.load(await bytes(song));
          record.loaded = info.text.length >= 0;
          await player.play();
          await sleep(1800);
          const snap = player.getSnapshot();
          const diag = player.diagnostics();
          record.mode = snap.mode;
          record.status = snap.status;
          record.positionSec = player.positionSec();
          record.played = (diag as { played?: number }).played ?? null;
        } catch (error) {
          record.playError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        } finally {
          player.dispose();
        }
      }
    } catch (error) {
      record.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
  }
  window.__done = true;
})();
