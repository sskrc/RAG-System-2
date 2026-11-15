// What the PMD engine and the FMP engine of 98fmplayer's drivers have in common (fm-music-viewer-f3-2026-11-15.md): the codes
// they answer with, the buffers the page may point them at, the layout of the state words, the tone record, and the
// small functions of tones that do not depend on a driver. The two wrappers (pmd/wrapper.c, fmp/wrapper.c) are
// two WASM files of one design: the same C API (fm98_*), the same state layout, the same page-side reader.
#ifndef FM98_COMMON_H
#define FM98_COMMON_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "fmdriver/fmdriver.h"
#include "tonedata/tonedata.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API EMSCRIPTEN_KEEPALIVE
#else
#define API
#endif

// Results. A negative number is a refusal: the module is as it was (a load that fails
// leaves no song).
enum {
  FM98_OK = 0,
  FM98_ERR_STATE = -1,        // no song, or the call is too late (PCM was made already)
  FM98_ERR_SIZE = -2,         // empty, or larger than the format or the limit allows
  FM98_ERR_FORMAT = -3,       // not what it should be
  FM98_ERR_NOMEM = -4,
  FM98_ERR_ARG = -5,          // a pointer outside the buffers of fm98_alloc, or a number out of range
  FM98_ERR_UNSUPPORTED = -6,  // understood, and not played (X68000's OPM songs, PPS)
  FM98_ERR_STALLED = -7,      // the song did more work than its sound is worth: it is cut (load it again)
};

enum {
  FM98_API_VERSION = 1,
  FM98_SAMPLE_RATE = 55467,
  FM98_POOL_SLOTS = 8,
  FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024,
  FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024,
};

// ---- the layout of the state (32-bit words). The page reads it with a Uint32Array/Int32Array.
// The two engines lay it out the same way (the page's reader is one: pmdState.ts), whatever the driver.
enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_TIMERB, H_TIMERB_CNT, H_TIMERB_CNT_LOOP, H_LOOP_TIMERB_CNT,
  H_FRAMES_LO, H_FRAMES_HI, H_TEMPO, H_SSG_NOISE_FREQ, H_OPNA_MASK, H_PPZ8_MASK,
  H_MEAS_CNT, H_TICK_IN_MEAS, H_MEAS_LEN,
  H_FM_VOLDOWN, H_SSG_VOLDOWN, H_ADPCM_VOLDOWN, H_RHYTHM_VOLDOWN, H_PPZ8_VOLDOWN,
  H_PCM_STATUS_0, /* 4 words */
  H_SSG_REG_NOISE = H_PCM_STATUS_0 + 4, H_SSG_REG_MIXER, H_SSG_ENV_PERIOD, H_SSG_ENV_SHAPE,
  H_RHYTHM_TL, H_RHYTHM_ACTIVE,
  HEADER_WORDS = 32,

  TRACK_OFF = HEADER_WORDS,
  TRACK_STRIDE = 16,
  TRACK_WORDS_N = FMDRIVER_TRACK_NUM,
  // per track: playing info ticks ticks_left key actual_key tonenum volume gate detune
  //            fmslotmask(bit s = slot s on) ssg_tone ssg_noise ppz8_ch level pan
  T_PLAYING = 0, T_INFO, T_TICKS, T_TICKS_LEFT, T_KEY, T_ACTUAL_KEY, T_TONENUM, T_VOLUME, T_GATE,
  T_DETUNE, T_FMSLOTMASK, T_SSG_TONE, T_SSG_NOISE, T_PPZ8_CH, T_LEVEL, T_PAN,

  DRUM_OFF = TRACK_OFF + TRACK_STRIDE * TRACK_WORDS_N,
  DRUM_STRIDE = 4,  // level playing left right
  DRUM_COUNT = 6,

  SSG_OFF = DRUM_OFF + DRUM_STRIDE * DRUM_COUNT,
  SSG_STRIDE = 16,
  SSG_COUNT = 3,
  // per SSG part: new_envelope p0 p1 p2 p3 sl al state_old state_new env_vol mix vol
  //               chip_tone_period chip_volume chip_mixer(bit0 tone off, bit1 noise off)
  S_NEW_ENV = 0, S_P0, S_P1, S_P2, S_P3, S_SL, S_AL, S_STATE_OLD, S_STATE_NEW, S_ENV_VOL, S_MIX,
  S_VOL, S_CHIP_PERIOD, S_CHIP_VOLUME, S_CHIP_MIXER,

  TONE_OFF = SSG_OFF + SSG_STRIDE * SSG_COUNT,
  TONE_WORDS = 44,  // a tone record (below)
  TONE_COUNT = 6,   // the six FM channels of the chip, as they are written now

  STATE_WORDS = TONE_OFF + TONE_WORDS * TONE_COUNT,
};

// A tone record: id alg fb, then four slots of ar dr sr rr sl tl ks ml dt am (in the order of
// the chip's registers: slot 0..3 are what the driver writes at +0, +4, +8, +12), then 0.
//   tone[0] = id, tone[1] = alg, tone[2] = fb, tone[3 + 10 * slot + k]
//   k: 0 ar, 1 dr, 2 sr, 3 rr, 4 sl, 5 tl, 6 ks, 7 ml, 8 dt (the chip's 3 bits), 9 am (the AM bit
//   of a tone in the file, and of the registers with the ymfm chip; libopna has no hardware LFO, so the
//   live tone's am is 0 with it)
enum { TONE_SLOT_FIELDS = 10 };

_Static_assert(STATE_WORDS == 704, "the layout of the state is part of the API (fm98_layout)");
_Static_assert(FMDRIVER_TRACK_NUM == 21, "the track list");
_Static_assert(TONE_WORDS == 3 + 4 * TONE_SLOT_FIELDS + 1, "a tone record");

// States of the files a song names (H_PCM_STATUS_n).
enum { PCM_NONE = 0, PCM_NEEDED = 1, PCM_LOADED = 2, PCM_BAD = 3, PCM_UNSUPPORTED = 4 };

// ---- the buffers the page gets (fm98_alloc): the only memory the page may point the module at.
API uint8_t *fm98_alloc(uint32_t len);
API int fm98_free(uint8_t *ptr);
// True when [p, p + len) lies inside one buffer of the pool (and len is not 0).
bool fm98_in_pool(const void *p, uint64_t len);

// ---- tones
void fm98_tone_clear(uint32_t *t);
// The six FM channels' tones from the registers last written (ymfm does not keep them as 98fmplayer's tonedata_from_opna
// reads libopna's): r is 0x200 bytes of the chip's registers.
void fm98_tonedata_from_registers(struct fmplayer_tonedata *td, const uint8_t *r);
void fm98_put_tone(uint32_t *t, const struct fmplayer_tonedata_channel *ch, uint32_t id);
// A tone of a song file: PMD's (after the number byte) and FMP's are the same 25 bytes. `b` holds 25 bytes. Fills a tone record.
void fm98_tone_from_file(uint32_t *out, uint32_t id, const uint8_t *b);
// A ROM of one byte value all through (a blank file, or an erased dump) is not a ROM.
bool fm98_rom_is_blank(const uint8_t *rom, uint32_t len);
// Writes a tone record as the text a tone is written in: format 0 PMD, 1 FMP, 2 VOPM, operators in the order 1 2 3 4.
API int fm98_tone_string(uint32_t format, const uint32_t *tone, char *buf, uint32_t cap);

#endif
