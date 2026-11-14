// The probe engine's Worker (a module worker): loads the WASM, renders PCM,
// and hands it to an AudioWorklet over the MessagePort it is given. The real
// engines' Workers work the same way (fm-music-viewer-2026-11-14.md 3.3).
import createModule from './ymfm-probe.mjs';

const BLOCK = 1024;
const SECONDS = 3;

self.onmessage = async (event) => {
  const message = event.data;
  if (message.type !== 'start') return;
  try {
    const module = await createModule();
    const rate = module._fm_probe_init(message.sampleRate);
    const pointer = module._malloc(BLOCK * 2);
    const blocks = [];
    for (let done = 0; done < rate * SECONDS; done += BLOCK) {
      module._fm_probe_render(pointer, BLOCK);
      const samples = new Float32Array(BLOCK);
      const view = new Int16Array(module.HEAP16.buffer, pointer, BLOCK);
      for (let i = 0; i < BLOCK; i++) samples[i] = view[i] / 32768;
      blocks.push(samples);
    }
    module._free(pointer);

    // What dev can show with no sound: the state of the rendering.
    let peak = 0;
    let crossings = 0;
    const flat = blocks.slice(0, Math.ceil(rate / BLOCK)).flatMap((samples) => Array.from(samples));
    for (let i = 0; i < flat.length; i++) {
      peak = Math.max(peak, Math.abs(flat[i]));
      if (i > 0 && flat[i - 1] < 0 && flat[i] >= 0) crossings++;
    }
    self.postMessage({ type: 'state', rate, peak, hz: crossings * rate / flat.length });

    if (message.port) {
      for (const samples of blocks) message.port.postMessage({ samples }, [samples.buffer]);
      message.port.postMessage({ end: true });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error && error.message || error) });
  }
};
