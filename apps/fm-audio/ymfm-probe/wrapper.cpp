// The probe engine's wrapper: one YM2203 voice (ymfm, BSD-3-Clause), sounding
// a steady tone, so that a Worker can render PCM from WASM and an AudioWorklet
// can play it. It reads no song. fm-music-viewer-f0-2026-11-14.md
#include <cstdint>
#include <emscripten/emscripten.h>
#include "ymfm_opn.h"

namespace {

class Interface : public ymfm::ymfm_interface {};

Interface g_interface;
ymfm::ym2203 g_chip(g_interface);
ymfm::ym2203::output_data g_scratch[1024];

void write_reg(uint8_t reg, uint8_t value) {
    g_chip.write_address(reg);
    g_chip.write_data(value);
}

}  // namespace

extern "C" {

// Resets the chip and starts a tone of about 440 Hz. At minimum fidelity the
// chip makes one output sample per 24 master clocks, so a master clock of
// 24 * output_rate gives exactly output_rate samples per second. (The real
// clock, 3.9936 MHz, gives 166.4 kHz, which is what the real engines resample.)
// Returns the output rate.
EMSCRIPTEN_KEEPALIVE uint32_t fm_probe_init(uint32_t output_rate) {
    const uint32_t clock = output_rate * 24;
    g_chip.set_fidelity(ymfm::OPN_FIDELITY_MIN);
    g_chip.reset();
    // Channel 0, algorithm 7 (the four operators are all carriers): only the
    // fourth sounds, the others are at the lowest level.
    const uint8_t slot[4] = {0x00, 0x08, 0x04, 0x0c};  // operators 1, 2, 3, 4
    for (int i = 0; i < 4; i++) {
        write_reg(0x30 + slot[i], 0x01);                  // DT 0, MUL 1
        write_reg(0x40 + slot[i], i == 3 ? 0x10 : 0x7f);  // TL
        write_reg(0x50 + slot[i], 0x1f);                  // KS 0, AR 31
        write_reg(0x60 + slot[i], 0x00);                  // DR 0
        write_reg(0x70 + slot[i], 0x00);                  // SR 0
        write_reg(0x80 + slot[i], 0x07);                  // SL 0, RR 7
    }
    write_reg(0xb0, 0x07);  // FB 0, ALG 7
    write_reg(0xb4, 0xc0);  // output to both sides
    // The FM runs at a third of the output rate (three outputs per FM sample at this
    // fidelity). ymfm's phase step gives f = fnum * 2^block * fm_rate / 2^21 (measured:
    // 440.0 Hz here, in the worker's zero-crossing count), so for 440 Hz at block 7:
    const double fm_rate = output_rate / 3.0;
    const uint32_t fnum = static_cast<uint32_t>(440.0 * 2097152.0 / (128.0 * fm_rate) + 0.5);
    write_reg(0xa4, static_cast<uint8_t>((7 << 3) | (fnum >> 8)));
    write_reg(0xa0, static_cast<uint8_t>(fnum & 0xff));
    write_reg(0x28, 0xf0);  // key on, channel 0
    return g_chip.sample_rate(clock);
}

// Renders `frames` mono samples (at most 1024 per call) as 16-bit PCM.
EMSCRIPTEN_KEEPALIVE uint32_t fm_probe_render(int16_t *out, uint32_t frames) {
    if (frames > 1024) frames = 1024;
    g_chip.generate(g_scratch, frames);
    for (uint32_t i = 0; i < frames; i++) {
        int32_t v = g_scratch[i].data[0];
        out[i] = static_cast<int16_t>(v > 32767 ? 32767 : (v < -32768 ? -32768 : v));
    }
    return frames;
}

}
