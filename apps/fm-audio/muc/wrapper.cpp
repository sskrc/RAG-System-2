// The chip of the MUCOM88 MML engine (fm-music-viewer-f14c-2026-11-15.md): ymfm's YM2608 behind the host of apps/fm-audio/common, and
// nothing else. The MML is compiled and sequenced in TypeScript (the page's mucCompile.ts and mucPlayer.ts); what comes here is the
// register writes it makes, and the frames of PCM that the chip makes of them.
//
// Nothing in this file allocates, and the page can point the module at nothing: the ADPCM-B memory, the rhythm ROM image and the
// block of PCM are static buffers whose addresses the module gives (fm98_muc_ram_ptr and the others), and every call checks its numbers.
// Time is the host's (ymfm_host.h): a write takes YMFMH_WRITE_GAP units, the chip runs through them, and the PCM of the frames it
// made waits in the host's FIFO until a render takes it. The page decides when a write is made by how many frames it has rendered.
#include <emscripten/emscripten.h>

#include <stdint.h>
#include <string.h>

#include "ymfm_host.h"

namespace {

enum {
  kApiVersion = 1,
  kSampleRate = 55467,  // the PCM is made in the frames of the chip (55466.67 Hz): the same rate the PMD and FMP engines have
  kRenderMax = 4096,    // frames in one call (the block of PCM below)
};

uint8_t g_ram[YMFMH_RAM_SIZE];
uint8_t g_rom[YMFMH_ROM_SIZE];
int16_t g_pcm[kRenderMax * 2];
bool g_rom_set = false;

}  // namespace

#define API extern "C" EMSCRIPTEN_KEEPALIVE

API int fm98_muc_api_version(void) { return kApiVersion; }
API int fm98_sample_rate(void) { return kSampleRate; }
API int fm98_muc_render_max(void) { return kRenderMax; }
API int fm98_muc_rom_size(void) { return YMFMH_ROM_SIZE; }
API int fm98_muc_regs_size(void) { return YMFMH_REGS; }

API uint8_t *fm98_muc_rom_ptr(void) { return g_rom; }
API int16_t *fm98_muc_pcm_ptr(void) { return g_pcm; }
API const uint8_t *fm98_muc_regs_ptr(void) { return ymfmh_regs(); }

// The rhythm ROM image in g_rom is used (nonzero) or the rhythm is silent (0). Takes effect now, and at every reset after.
API void fm98_muc_set_rom(int present) {
  g_rom_set = present != 0;
  ymfmh_set_rom(g_rom_set ? g_rom : nullptr);
}

// Starts again from power on (the ADPCM-B memory is cleared). mask: the host's bits of the channels to silence (FM 0 to 5, SSG 6 to 8, the six drums 9 to 14, ADPCM-B 15).
API void fm98_muc_reset(unsigned mask) {
  memset(g_ram, 0, sizeof(g_ram));
  ymfmh_reset(nullptr, g_ram, g_rom_set ? g_rom : nullptr, YMFMH_SSG_YMFM, 0x10000, mask & 0xffffu);
}

API void fm98_muc_set_mask(unsigned mask) { ymfmh_set_mask(mask & 0xffffu); }
API void fm98_muc_set_untimed(int untimed) { ymfmh_set_untimed(untimed); }

// reg: 0 to 0x1ff (the second port is 0x100 up). The host leaves the prescaler (0x2d to 0x2f) alone.
API void fm98_muc_write(unsigned reg, unsigned val) { ymfmh_write(reg & 0x1ffu, val & 0xffu); }

// Makes `frames` frames. Into the block of PCM when `keep` (the page reads it from fm98_muc_pcm_ptr); thrown away otherwise
// (a skip). Returns 0, -1 for a number out of range, -2 when the chip was asked for more time than the host holds (the song is cut).
API int fm98_muc_render(unsigned frames, int keep) {
  if (frames == 0 || frames > kRenderMax) return -1;
  return ymfmh_render(keep ? g_pcm : nullptr, frames) < 0 ? -2 : 0;
}

API unsigned fm98_muc_level(unsigned which) { return ymfmh_level(which); }
API unsigned fm98_muc_drums_playing(void) { return ymfmh_drums_playing(); }
API unsigned fm98_muc_units_lo(void) { return static_cast<unsigned>(ymfmh_units() & 0xffffffffu); }
