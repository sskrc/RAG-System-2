// The probe engine's AudioWorklet: plays what the Worker sends over its
// MessagePort and reports how much it played and how loud it was.
class ProbeProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.played = 0;
    this.peak = 0;
    this.underruns = 0;
    this.lastReport = 0;
    this.port.onmessage = (event) => {
      const port = event.data.port;
      if (!port) return;
      port.onmessage = (block) => { if (block.data.samples) this.queue.push(block.data.samples); };
    };
  }

  process(_inputs, outputs) {
    const channels = outputs[0];
    const out = channels[0];
    for (let i = 0; i < out.length; i++) {
      while (this.queue.length && this.offset >= this.queue[0].length) { this.queue.shift(); this.offset = 0; }
      if (!this.queue.length) { out[i] = 0; this.underruns++; continue; }
      out[i] = this.queue[0][this.offset++];
      this.peak = Math.max(this.peak, Math.abs(out[i]));
      this.played++;
    }
    for (let c = 1; c < channels.length; c++) channels[c].set(out);
    if (this.played - this.lastReport >= 4800) {
      this.lastReport = this.played;
      this.port.postMessage({ type: 'stat', played: this.played, peak: this.peak, underruns: this.underruns });
    }
    return true;
  }
}
registerProcessor('fm-audio-probe', ProbeProcessor);
