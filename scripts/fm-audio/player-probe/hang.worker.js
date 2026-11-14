// A Worker that speaks the protocol of the engine's Worker up to the first `load`, and then never comes back
// (a call into an engine that hung): what the page's watchdog is for.
onmessage = (event) => {
  const message = event.data;
  if (message.type === 'init') postMessage({ type: 'ready', engine: { id: 'pmd', sampleRate: 55467, stateLayout: {} } });
  if (message.type === 'load') {
    postMessage({ type: 'busy' });
    for (;;);
  }
};
