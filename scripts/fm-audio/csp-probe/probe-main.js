// The page of the CSP probe: what a viewer of fm-audio does in the app, step by
// step, under the app's policy. It writes what happened to window.__probe
// (scripts/fm-audio/csp-probe.mjs reads it). docs/fm-audio.md.
const params = new URLSearchParams(location.search);
const base = new URL(params.get('base') || '/libs/fm-audio/', location.origin);
const engine = new URL('engines/ymfm-probe/', base);
const result = {
  href: location.href,
  isSecureContext,
  crossOriginIsolated,
  // AudioWorkletNode is defined even where it cannot be used: the property of the context is what a secure context adds.
  audioWorkletNodeDefined: typeof AudioWorkletNode !== 'undefined',
  audioWorkletInPrototype: 'audioWorklet' in AudioContext.prototype,
  audioWorkletNode: typeof AudioWorkletNode !== 'undefined' && 'audioWorklet' in AudioContext.prototype,
  steps: {},
};

async function step(name, run) {
  try { result.steps[name] = { ok: true, value: await run() }; } catch (error) { result.steps[name] = { ok: false, error: String((error && error.message) || error) }; }
}

function once(target, ok, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    // A MessagePort delivers to addEventListener only once started (onmessage starts it).
    if (typeof target.start === 'function') target.start();
    target.addEventListener('message', function handler(event) {
      if (!ok(event.data)) return;
      clearTimeout(timer);
      target.removeEventListener('message', handler);
      if (event.data.type === 'error') reject(new Error(event.data.message)); else resolve(event.data);
    });
    target.addEventListener('error', (event) => { clearTimeout(timer); reject(new Error(`worker error: ${event.message || 'failed to load'}`)); }, { once: true });
  });
}

await step('responses', async () => {
  const rows = {};
  for (const [name, url] of [['worker', new URL('worker.js', engine)], ['glue', new URL('ymfm-probe.mjs', engine)], ['wasm', new URL('ymfm-probe.wasm', engine)], ['worklet', new URL('worklet.js', engine)]]) {
    const response = await fetch(url);
    await response.arrayBuffer();
    rows[name] = { status: response.status, type: response.headers.get('content-type'), csp: response.headers.get('content-security-policy') };
  }
  return rows;
});
await step('mainThreadNewFunction', async () => { try { new Function('return 1')(); return 'allowed'; } catch (error) { return `blocked: ${error.name}`; } });
await step('mainThreadWasm', async () => {
  const bytes = await (await fetch(new URL('ymfm-probe.wasm', engine))).arrayBuffer();
  await WebAssembly.compile(bytes);
  return 'compiled';
});
await step('evalWorker', async () => {
  const worker = new Worker(new URL('probe-eval-worker.js', base), { type: 'module' });
  try { return await once(worker, () => true); } finally { worker.terminate(); }
});
await step('engineAndSound', async () => {
  const worker = new Worker(new URL('worker.js', engine), { type: 'module' });
  const out = {};
  let context = null;
  try {
    let port = null;
    if (result.audioWorkletNode && !params.has('silent')) {
      context = new AudioContext({ sampleRate: 48000 });
      await context.resume();
      await context.audioWorklet.addModule(new URL('worklet.js', engine));
      const node = new AudioWorkletNode(context, 'fm-audio-probe', { outputChannelCount: [2] });
      node.connect(context.destination);
      const channel = new MessageChannel();
      node.port.postMessage({ port: channel.port2 }, [channel.port2]);
      port = channel.port1;
      out.contextState = context.state;
      out.stat = once(node.port, (data) => data.type === 'stat' && data.played >= 24000, 15000);
    }
    const state = once(worker, (data) => data.type === 'state' || data.type === 'error');
    worker.postMessage({ type: 'start', sampleRate: context ? context.sampleRate : 48000, port }, port ? [port] : []);
    out.state = await state;
    if (out.stat) out.stat = await out.stat;
    return out;
  } finally {
    worker.terminate();
    if (context) await context.close();
  }
});

window.__probe = result;
document.getElementById('out').textContent = JSON.stringify(result, null, 2);
