// The PMD engine's wrapper: the driver of 98fmplayer (BSD-2-Clause) and a chip behind a small C API for
// WebAssembly (fm-music-viewer-f2a-2026-11-14.md has the contract). The chip is libopna (98fmplayer's, in
// this file) or ymfm (ymfm_host.cpp): fm98_pmd_set_core chooses, before a song is loaded
// (fm-music-viewer-f2e3-2026-11-15.md).
//
// What is here: one song at a time (the state is static), loaded from bytes the page puts
// into this module's memory; PCM made on request (stereo, 16 bit, 55467 Hz: what 98fmplayer
// makes; turning it into the rate of an AudioContext is the Worker's business); the state
// of the driver and the chip, read out as a flat array of 32-bit words; the length of the
// song, measured without making sound; the files a song names (PPC, PVI, PZI), taken
// after the song; and the rhythm ROM, which is not here: a ROM is given from outside
// (set_rhythm_rom), and with none the rhythm is silent.
//
// What is not here: the screen (98fmplayer's fmdsp/ is not built), FMP (fmdriver_fmp.c is
// not built: F3), the platform code (files, sound, the drum ROM files of the desktop
// players).
//
// The bytes of a song are not to be trusted. The song is copied into a buffer of a fixed
// size (64 KiB and a zero tail) that every 16-bit address of the driver falls into, so that
// a wrong offset reads zeros, never other memory; every pointer the page hands in must lie in a
// buffer this module gave out (fm98_alloc); every call that makes PCM or measures a song has a
// bound; a song that never ends a command (the driver follows jumps) is cut by the
// command budget of the patch (patches/98fmplayer-safety.patch).
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "common/fmplayer_common.h"
#include "common/fmplayer_drumrom.h"
#include "fmdriver/fmdriver.h"
#include "fmdriver/fmdriver_pmd.h"
#include "fmdriver/ppz8.h"
#include "libopna/opna.h"
#include "libopna/opnatimer.h"
#include "tonedata/tonedata.h"
#include "ymfm_host.h"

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
  // A PMD file: the driver keeps offsets in 16 bits (datalen is a uint16_t).
  FM98_SONG_MAX = 0xffff,
  // The song buffer: every 16-bit offset and the few bytes a command reads after it.
  FM98_SONG_BUF = 0x10000 + 0x200,
  // PPC: the header (0x420) and the ADPCM RAM of 256 KiB, and a little more.
  FM98_PPC_MAX = (1 << 18) + 0x800,
  // PVI/PZI: the largest bank taken (a decoded sample is 2 bytes per nibble or byte).
  FM98_BANK_MAX = 4 * 1024 * 1024,
  FM98_RHYTHM_ROM_SIZE = OPNA_ROM_SIZE,
  // A call makes at most this much sound: a call is a stretch of time the page cannot do anything in.
  FM98_RENDER_MAX_FRAMES = 16384,
  FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5,
  // The work a song may do, in asks for a command byte of the song (pmd_cmdload_total of the patch): a base,
  // and an amount for each frame made since the load, checked every FM98_WORK_CHUNK frames (so that many
  // short calls do not get round it). The two songs we have measured ask for 116 a tick at most, and a
  // tick is 96 frames or more (the driver never sets a faster timer): 1.2 a frame at the worst, mostly 0.05;
  // the allowance is 4 a frame. The patch caps a tick at 1024 (10.7 a frame at most); an ask that writes the
  // chip costs about 0.12 us (measured), so a song that spends the whole cap runs in about a fifteenth of the
  // time of its sound. The allowance is the second line: it ends a song that keeps the cap up for good.
  FM98_WORK_BASE = 32768,
  FM98_WORK_PER_FRAME = 4,
  FM98_WORK_CHUNK = 1024,
  // A measure may ask for this much in all (the two songs we have ask for 4000 in all; hostile: about 0.8 s).
  FM98_MEASURE_WORK_MAX = 256 * 1024,
  FM98_MEASURE_MAX_TICKS = 0xfffff,
  FM98_POOL_SLOTS = 8,
  FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024,
  FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024,
  FM98_COMMENT_LINES_MAX = 256,
};

// ---- the layout of the state (32-bit words). The page reads it with a Uint32Array/Int32Array.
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
// The ymfm host reads its outside memory (the ADPCM-B RAM, the rhythm ROM image) by these sizes: they are the sizes of the buffers it is given.
_Static_assert(YMFMH_RAM_SIZE == OPNA_ADPCM_RAM_SIZE, "the host's ADPCM-B RAM is g.adpcm_ram");
_Static_assert(YMFMH_ROM_SIZE == OPNA_ROM_SIZE, "the host's rhythm ROM is rhythm_rom");

// States of the files a song names (H_PCM_STATUS_n).
enum { PCM_NONE = 0, PCM_NEEDED = 1, PCM_LOADED = 2, PCM_BAD = 3, PCM_UNSUPPORTED = 4 };

// PMD's SSG envelope states (fmdriver_pmd.c has them in an enum of its own).
#define SSG_ENV_STATE_OLD_NEW_VALUE 0xff

static struct {
  bool loaded;
  uint64_t frames;  // PCM made since the load
  struct opna opna;
  struct opna_timer timer;
  struct ppz8 ppz8;
  struct fmdriver_work work;
  struct driver_pmd pmd;
  uint8_t song_orig[FM98_SONG_BUF];
  uint8_t song[FM98_SONG_BUF];
  uint32_t song_len;
  uint8_t adpcm_ram[OPNA_ADPCM_RAM_SIZE];
  int16_t *ppz_decode[2];
  uint8_t pcm_status[FMDRIVER_PCMCOUNT];
  bool stalled;
  uint32_t work_start;  // pmd_cmdload_total when the song was loaded
  unsigned chip;        // the core this song plays on (CHIP_*, from opt_chip at the load)
  unsigned ssg;         // and its SSG (SSG_*)
  int16_t scratch[2 * FM98_WORK_CHUNK];
} g;

// The patch of 98fmplayer counts the asks for a command byte (patches/98fmplayer-safety.patch).
extern uint32_t pmd_cmdload_total;

// The chip cores. With CHIP_YMFM the FM part, the ADPCM and the rhythm are ymfm's (ymfm_host.cpp: LFO, SSG-EG,
// the real attack and decay, FM3 extended); the SSG is libopna's (the level and the table of the PC-9801-86: the
// default, "hybrid") or ymfm's. With CHIP_LIBOPNA everything is libopna's (the reference port's bytes). Chosen
// before a load (fm98_pmd_set_core), kept while the song plays.
enum { CHIP_LIBOPNA = 0, CHIP_YMFM = 1, SSG_LIBOPNA = 0, SSG_YMFM = 1 };
static unsigned opt_chip = CHIP_YMFM;
static unsigned opt_ssg = SSG_LIBOPNA;

// What outlives a song: the mask (mute), the sound options, the default volume-downs.
static unsigned mask_opna;
static unsigned mask_ppz8;
// SSG: false makes it as the YM2608 does (a 249600 Hz source and a sinc filter, at the level of the
// PC-9801-86: mix 0x10000 = 0 dB); true is the averaging of the YMF288. Both are 98fmplayer's.
static bool opt_ssg_ymf288 = false;
static uint32_t opt_ssg_mix = 0x10000;
static bool opt_fm_hires_sin;
static bool opt_fm_hires_env;
static int opt_ppz8_interp = PPZ8_INTERP_SINC;
// PMD's volume-downs when a song does not say (the resident driver's /DF, /DS, /DP, /DR, /DZ). FM 16 is
// what the reference port of 98fmplayer (w-dee/98fmplayer-webasm) takes as the PC-98 PMD's default; the
// output is then the same bytes as its reference WAV (fm-music-viewer-f2a-2026-11-14.md). 98fmplayer
// itself starts at 0.
static uint8_t default_voldown[5] = {16, 0, 0, 0, 0};

// The rhythm ROM given from outside. Without one, the six drums have no data: silent.
static uint8_t rhythm_rom[FM98_RHYTHM_ROM_SIZE];
static bool rhythm_rom_set;

// The measure (fm98_pmd_measure) works on a copy of the song and the driver.
static struct {
  struct driver_pmd pmd;
  struct fmdriver_work work;
  uint8_t song[FM98_SONG_BUF];
  uint32_t timerb;
  uint32_t max_ticks;
  uint32_t loops;
  uint64_t frames;
  uint32_t last_cnt;
  uint32_t loop_frames;
  uint32_t work_start;
  bool loop_seen;
  int result;  // -1 running, 0 reached the loops, 1 song ended, 2 budget
} m;

// The buffers the page gets (fm98_alloc): the only memory the page may point the module at.
static struct {
  uint8_t *ptr;
  uint32_t len;
} pool[FM98_POOL_SLOTS];
static uint32_t pool_total;

// ---------------------------------------------------------------- the buffers

API uint8_t *fm98_alloc(uint32_t len) {
  if (!len || len > FM98_POOL_BUFFER_MAX) return 0;
  if (pool_total + len > FM98_POOL_TOTAL_MAX) return 0;
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (pool[i].ptr) continue;
    uint8_t *p = calloc(1, len);
    if (!p) return 0;
    pool[i].ptr = p;
    pool[i].len = len;
    pool_total += len;
    return p;
  }
  return 0;
}

API int fm98_free(uint8_t *ptr) {
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (pool[i].ptr && pool[i].ptr == ptr) {
      pool_total -= pool[i].len;
      free(pool[i].ptr);
      pool[i].ptr = 0;
      pool[i].len = 0;
      return FM98_OK;
    }
  }
  return FM98_ERR_ARG;
}

// True when [p, p + len) lies inside one buffer of the pool (and len is not 0).
static bool in_pool(const void *p, uint64_t len) {
  if (!p || !len) return false;
  uintptr_t a = (uintptr_t)p;
  for (int i = 0; i < FM98_POOL_SLOTS; i++) {
    if (!pool[i].ptr) continue;
    uintptr_t base = (uintptr_t)pool[i].ptr;
    if (a >= base && (a - base) <= pool[i].len && len <= (uint64_t)pool[i].len - (a - base)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- the ymfm chip behind the driver's four pointers

static void ymfm_writereg(struct fmdriver_work *w, unsigned addr, unsigned data) {
  (void)w;
  ymfmh_write(addr, data);
}

static unsigned ymfm_readreg(struct fmdriver_work *w, unsigned addr) {
  (void)w;
  return ymfmh_read(addr);
}

static uint8_t ymfm_status(struct fmdriver_work *w, bool a1) {
  (void)w;
  const unsigned status = ymfmh_status(a1);
  return (uint8_t)(a1 ? status : (status & 0x83));
}

// The timer ran out: the driver's interrupt (its writes take time, ymfm_host.h).
static void ymfm_interrupt(void *user) {
  (void)user;
  g.work.driver_opna_interrupt(&g.work);
}

// What the host does not make: the PPZ8 (a software mixer, the same one for both chips) and, when the SSG is
// libopna's, the SSG. Both add to frames the host made.
static void ymfm_mix(void *user, int16_t *buf, unsigned frames) {
  (void)user;
  if (g.ssg == SSG_LIBOPNA) opna_ssg_mix_55466(&g.opna.ssg, &g.opna.resampler, buf, (int)frames, 0, 0);
  ppz8_mix(&g.ppz8, buf, frames);
}

static void ymfm_ssg_write(void *user, unsigned reg, unsigned val) {
  (void)user;
  opna_ssg_writereg(&g.opna.ssg, reg, val);
}

#ifdef FM98_TEST_HOOKS
// The native tests' (scripts/fm-audio/pmd-test/native; never in the WASM): every register write that reaches the ymfm
// chip, with the time it was made at, so that the same writes can be played into ymfm outside this engine.
void (*fm98_test_trace)(uint64_t unit, unsigned reg, unsigned val);
static void ymfm_trace(void *user, uint64_t unit, unsigned reg, unsigned val) {
  (void)user;
  if (fm98_test_trace) fm98_test_trace(unit, reg, val);
}
#define YMFM_TRACE_HOOK ymfm_trace
#else
#define YMFM_TRACE_HOOK 0
#endif

static const struct ymfmh_hooks ymfm_hooks = {0, ymfm_interrupt, ymfm_mix, ymfm_ssg_write, YMFM_TRACE_HOOK};

// ---------------------------------------------------------------- about the module

API uint32_t fm98_version(void) { return FM98_API_VERSION; }
API uint32_t fm98_sample_rate(void) { return FM98_SAMPLE_RATE; }

// Numbers the page needs to read the state, and the limits it should keep.
API uint32_t fm98_layout(uint32_t which) {
  switch (which) {
  case 0: return STATE_WORDS;
  case 1: return HEADER_WORDS;
  case 2: return TRACK_OFF;
  case 3: return TRACK_STRIDE;
  case 4: return TRACK_WORDS_N;
  case 5: return DRUM_OFF;
  case 6: return DRUM_STRIDE;
  case 7: return SSG_OFF;
  case 8: return SSG_STRIDE;
  case 9: return TONE_OFF;
  case 10: return TONE_WORDS;
  case 11: return TONE_COUNT;
  case 12: return FM98_SONG_MAX;
  case 13: return FM98_PPC_MAX;
  case 14: return FM98_BANK_MAX;
  case 15: return FM98_RENDER_MAX_FRAMES;
  case 16: return FM98_SKIP_MAX_FRAMES;
  case 17: return FM98_RHYTHM_ROM_SIZE;
  case 18: return FM98_POOL_BUFFER_MAX;
  case 19: return FM98_MEASURE_MAX_TICKS;
  default: return 0;
  }
}

// ---------------------------------------------------------------- the drum ROM

bool fmplayer_drum_rom_load(struct opna_drum *drum) {
  if (!rhythm_rom_set) return false;
  opna_drum_set_rom(drum, rhythm_rom);
  return true;
}

// A ROM of one byte value all through (a blank file, or an erased dump) is not a ROM: zeros decode to a ramp
// of +2 steps for ever, every other value to a flutter or a ramp, and none of it is a drum. It is refused
// as a wrong format, so that a wrong file does not replace the rhythm sound we ship (F4,
// fm-music-viewer-f4-2026-11-14.md). Nothing else about the bytes is judged: a real ROM has no header.
static bool rom_is_blank(const uint8_t *rom, uint32_t len) {
  for (uint32_t i = 1; i < len; i++) {
    if (rom[i] != rom[0]) return false;
  }
  return true;
}

// len 8192: the YM2608's rhythm ROM, in the order MAME's ym2608_adpcm_rom.bin has (OPNA_ROM_*_START
// of libopna/opnadrum.h). len 0 (with any pointer in the pool, or 0): take the ROM away. The page gives
// either the ROM image we ship (apps/fm-audio/rhythm, CC0) or a ROM the user put next to the song; the module
// does not tell them apart. What it holds of a ROM: the 8192 bytes (rhythm_rom, used again when a song is loaded)
// and, once a song is loaded, the samples libopna decodes from them into g.opna.drum (int16: the mixer plays
// from those, not from the bytes). Taking the ROM away drops both: the 8192 bytes are zeroed and the decoded
// drums are emptied, so that nothing of it is left to sound.
API int fm98_set_rhythm_rom(const uint8_t *rom, uint32_t len) {
  if (!len) {
    rhythm_rom_set = false;
    memset(rhythm_rom, 0, sizeof(rhythm_rom));
    if (g.loaded && g.chip == CHIP_YMFM) ymfmh_set_rom(0);
    if (g.loaded) {
      for (int d = 0; d < DRUM_COUNT; d++) {
        g.opna.drum.drums[d].data = 0;
        g.opna.drum.drums[d].playing = false;
        g.opna.drum.drums[d].index = 0;
        g.opna.drum.drums[d].len = 0;
      }
    }
    return FM98_OK;
  }
  if (len != FM98_RHYTHM_ROM_SIZE) return FM98_ERR_SIZE;
  if (!in_pool(rom, len)) return FM98_ERR_ARG;
  if (rom_is_blank(rom, len)) return FM98_ERR_FORMAT;
  memcpy(rhythm_rom, rom, len);
  rhythm_rom_set = true;
  if (g.loaded) opna_drum_set_rom(&g.opna.drum, rhythm_rom);
  if (g.loaded && g.chip == CHIP_YMFM) ymfmh_set_rom(rhythm_rom);
  return FM98_OK;
}

API uint32_t fm98_has_rhythm_rom(void) { return rhythm_rom_set; }

// ---------------------------------------------------------------- loading

static void free_banks(void) {
  free(g.ppz_decode[0]);
  free(g.ppz_decode[1]);
  g.ppz_decode[0] = g.ppz_decode[1] = 0;
}

API void fm98_pmd_unload(void) {
  free_banks();
  memset(&g, 0, sizeof(g));
}

static void refresh_pcm_status(void) {
  for (int i = 0; i < FMDRIVER_PCMCOUNT; i++) {
    const char *name = g.work.pcmname[i];
    bool named = false;
    for (int c = 0; c < 8; c++) {
      if (name[c] && name[c] != ' ') named = true;
    }
    if (!named) {
      g.pcm_status[i] = PCM_NONE;
    } else if (i == 3) {
      g.pcm_status[i] = PCM_UNSUPPORTED;  // PPS: the driver does not play it yet
    } else if (g.pcm_status[i] != PCM_LOADED && g.pcm_status[i] != PCM_BAD) {
      g.pcm_status[i] = PCM_NEEDED;
    }
  }
}

static void apply_options(void) {
  opna_ssg_set_mix(&g.opna.ssg, opt_ssg_mix);
  opna_ssg_set_ymf288(&g.opna.ssg, &g.opna.resampler, opt_ssg_ymf288);
  opna_fm_set_hires_sin(&g.opna.fm, opt_fm_hires_sin);
  opna_fm_set_hires_env(&g.opna.fm, opt_fm_hires_env);
  ppz8_set_interpolation(&g.ppz8, (enum ppz8_interp)opt_ppz8_interp);
  // ymfm's SSG takes the level (0x10000 is the gain that makes it as loud as libopna's); the rest is libopna's alone.
  if (g.chip == CHIP_YMFM) ymfmh_set_ssg_mix(opt_ssg_mix);
}

// Which cores make the sound of the songs loaded after this call: chip 0 libopna (98fmplayer's own chip: the
// bytes of the reference port), 1 ymfm; ssg 0 libopna's SSG, 1 ymfm's (ymfm only). The default is ymfm with
// libopna's SSG. Not while a song is loaded (a song does not change its chip half way): unload first.
API int fm98_pmd_set_core(uint32_t chip, uint32_t ssg) {
  if (g.loaded) return FM98_ERR_STATE;
  if (chip > CHIP_YMFM || ssg > SSG_YMFM || (chip == CHIP_LIBOPNA && ssg != SSG_LIBOPNA)) return FM98_ERR_ARG;
  opt_chip = chip;
  opt_ssg = ssg;
  return FM98_OK;
}

// What is set: which 0 the chip, 1 the SSG (the numbers of fm98_pmd_set_core).
API uint32_t fm98_pmd_core(uint32_t which) { return which == 0 ? opt_chip : which == 1 ? opt_ssg : 0; }

// The sound options (they hold for the songs loaded after, and now for the song that is loaded).
// ssg_mix_q16: the SSG's level when the SSG is not the YMF288's (0x10000 is 0 dB).
// ppz8_interp: 0 none, 1 linear, 2 sinc.
API int fm98_set_options(uint32_t ssg_ymf288, uint32_t ssg_mix_q16, uint32_t fm_hires_sin,
                         uint32_t fm_hires_env, uint32_t ppz8_interp) {
  if (ppz8_interp > PPZ8_INTERP_SINC || ssg_mix_q16 > 0x100000u) return FM98_ERR_ARG;
  opt_ssg_ymf288 = ssg_ymf288 != 0;
  opt_ssg_mix = ssg_mix_q16;
  opt_fm_hires_sin = fm_hires_sin != 0;
  opt_fm_hires_env = fm_hires_env != 0;
  opt_ppz8_interp = (int)ppz8_interp;
  if (g.loaded) apply_options();
  return FM98_OK;
}

// PMD's volume-downs for FM, SSG, ADPCM, rhythm and PPZ8 when a song does not set its own. Taken by
// the songs loaded after.
API void fm98_set_default_voldown(uint32_t fm, uint32_t ssg, uint32_t adpcm, uint32_t rhythm, uint32_t ppz8) {
  default_voldown[0] = (uint8_t)fm;
  default_voldown[1] = (uint8_t)ssg;
  default_voldown[2] = (uint8_t)adpcm;
  default_voldown[3] = (uint8_t)rhythm;
  default_voldown[4] = (uint8_t)ppz8;
}

// Loads a PMD song. The bytes are copied; the page may free its buffer afterwards. Any song
// loaded before, and what came with it, is dropped. The rhythm ROM and the mask stay.
API int fm98_pmd_load(const uint8_t *data, uint32_t len) {
  // What fails here leaves no song, but for a pointer that is not the page's own: that is a
  // mistake of the caller, and the song that is loaded stays.
  if (len && len <= FM98_SONG_MAX && !in_pool(data, len)) return FM98_ERR_ARG;
  fm98_pmd_unload();
  if (!len || len > FM98_SONG_MAX) return FM98_ERR_SIZE;
  // The first byte is the chip: 0 OPNA (PC-98), 1 OPM (X68000: another chip and another
  // tone format; 98fmplayer would play it with the wrong chip).
  if (data[0] > 1) return FM98_ERR_FORMAT;
  if (data[0] == 1) return FM98_ERR_UNSUPPORTED;
  memcpy(g.song_orig, data, len);
  memcpy(g.song, data, len);
  g.song_len = len;
  memset(&g.opna, 0, sizeof(g.opna));
  memset(&g.timer, 0, sizeof(g.timer));
  memset(&g.ppz8, 0, sizeof(g.ppz8));
  memset(&g.pmd, 0, sizeof(g.pmd));
  g.chip = opt_chip;
  g.ssg = opt_ssg;
  g.pmd.fm_voldown_orig = default_voldown[0];
  g.pmd.ssg_voldown_orig = default_voldown[1];
  g.pmd.adpcm_voldown_orig = default_voldown[2];
  g.pmd.opnarhythm_voldown_orig = default_voldown[3];
  g.pmd.ppz8_voldown_orig = default_voldown[4];
  // libopna is set up in any case: with ymfm it still holds the SSG (hybrid) and the PPZ8 beside it.
  fmplayer_init_work_opna(&g.work, &g.ppz8, &g.opna, &g.timer, g.adpcm_ram);
  if (g.chip == CHIP_YMFM) {
    g.work.opna_writereg = ymfm_writereg;
    g.work.opna_readreg = ymfm_readreg;
    g.work.opna_status = ymfm_status;
    ymfmh_reset(&ymfm_hooks, g.adpcm_ram, rhythm_rom_set ? rhythm_rom : 0, g.ssg, opt_ssg_mix, mask_opna);
  }
  if (!pmd_load(&g.pmd, g.song, (uint16_t)len)) {
    fm98_pmd_unload();
    return FM98_ERR_FORMAT;
  }
  // The driver's setup is some 600 writes. Each takes time on the ymfm chip (its busy time); the song would
  // begin 832 frames late (15 ms), and the first tick would come in the middle of the setup. They are made in no time,
  // as they are for libopna (ymfm_host.h).
  ymfmh_set_untimed(g.chip == CHIP_YMFM);
  pmd_init(&g.work, &g.pmd);
  ymfmh_set_untimed(0);
  g.work.loop_timerb_cnt = (uint32_t)-1;
  apply_options();
  opna_set_mask(&g.opna, mask_opna);
  ppz8_set_mask(&g.ppz8, mask_ppz8);
  g.work_start = pmd_cmdload_total;
  g.loaded = true;
  refresh_pcm_status();
  return FM98_OK;
}

// The files the song names. slot: 0 PPC (ADPCM), 1 PPZ1, 2 PPZ2 (PVI or PZI), 3 PPS (not played).
// Copies the name (Shift_JIS, without the trailing spaces, no extension, 8 bytes at most) and
// ends it with a 0 byte; returns the length (0: the song names nothing in this slot).
API int fm98_pmd_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT || cap < 9 || !in_pool(out, cap)) return FM98_ERR_ARG;
  uint32_t n = 0;
  const char *name = g.work.pcmname[slot];
  for (int c = 0; c < 8 && name[c]; c++) out[n++] = (uint8_t)name[c];
  while (n && out[n - 1] == ' ') n--;
  out[n] = 0;
  return (int)n;
}

API int fm98_pmd_pcm_status(uint32_t slot) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT) return FM98_ERR_ARG;
  return g.pcm_status[slot];
}

// Gives the driver a file it named: slot 0 a PPC, slot 1 or 2 a PVI or a PZI (told apart by the
// header). Only before PCM is made (the load writes into the chip's memory).
API int fm98_pmd_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len) {
  if (!g.loaded || g.frames) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT) return FM98_ERR_ARG;
  if (slot == 3) return FM98_ERR_UNSUPPORTED;
  if (!len || !in_pool(data, len)) return FM98_ERR_ARG;
  if (slot == 0) {
    if (len > FM98_PPC_MAX) return FM98_ERR_SIZE;
    // pmd_ppc_load reads the buffer as it is: a copy it may not change (the driver does not).
    // The ADPCM RAM is filled through the chip's data register, a byte a write (up to 260,000): in no time.
    ymfmh_set_untimed(g.chip == CHIP_YMFM);
    const bool loaded_ok = pmd_ppc_load(&g.work, (uint8_t *)data, len);
    ymfmh_set_untimed(0);
    if (!loaded_ok) {
      g.pcm_status[0] = PCM_BAD;
      return FM98_ERR_FORMAT;
    }
    g.pcm_status[0] = PCM_LOADED;
    return FM98_OK;
  }
  if (len > FM98_BANK_MAX) return FM98_ERR_SIZE;
  const int bank = (int)slot - 1;
  const bool pzi = len >= 4 && (!memcmp(data, "PZI0", 4) || !memcmp(data, "PZI1", 4));
  uint32_t samples = pzi ? ppz8_pzi_decodebuf_samples(len) : ppz8_pvi_decodebuf_samples(len);
  if (!samples) {
    g.pcm_status[slot] = PCM_BAD;
    return FM98_ERR_FORMAT;
  }
  int16_t *decode = calloc(samples, sizeof(int16_t));
  if (!decode) return FM98_ERR_NOMEM;
  // The loaders of 98fmplayer write the voice table before they know the file is good: keep the bank as
  // it was, to put it back when the file is not.
  const struct ppz8_pcmbuf saved = g.ppz8.buf[bank];
  bool ok = pzi ? ppz8_pzi_load(&g.ppz8, bank, data, len, decode)
                : ppz8_pvi_load(&g.ppz8, bank, data, len, decode);
  if (ok && !pzi && !g.ppz8.buf[bank].voice[0].len) ok = false;  // not one voice in it
  if (!ok) {
    g.ppz8.buf[bank] = saved;
    free(decode);
    g.pcm_status[slot] = PCM_BAD;
    return FM98_ERR_FORMAT;
  }
  free(g.ppz_decode[bank]);
  g.ppz_decode[bank] = decode;
  g.pcm_status[slot] = PCM_LOADED;
  return FM98_OK;
}

// A number that says what a PPZ bank (0 or 1) holds: its voice table and the length of its samples
// (FNV-1a). 0 when there is no song or no such bank. A failed load must leave it as it was.
API uint32_t fm98_pmd_ppz_digest(uint32_t bank) {
  if (!g.loaded || bank > 1) return 0;
  const struct ppz8_pcmbuf *buf = &g.ppz8.buf[bank];
  uint32_t h = 2166136261u;
#define MIX(v) h = (h ^ (uint32_t)(v)) * 16777619u
  MIX(buf->buflen);
  MIX(buf->data != 0);
  for (int i = 0; i < 128; i++) {
    MIX(buf->voice[i].start);
    MIX(buf->voice[i].len);
    MIX(buf->voice[i].loopstart);
    MIX(buf->voice[i].loopend);
    MIX(buf->voice[i].origfreq);
  }
#undef MIX
  return h ? h : 1;
}

// ---------------------------------------------------------------- making PCM

// Makes `frames` frames of sound into `buf` (stereo, interleaved), or, when buf is 0, throws them away (into the
// scratch buffer of FM98_WORK_CHUNK frames). Between blocks of FM98_WORK_CHUNK frames it looks at the work the
// driver has done since the load: more than the frames made allow, and the song is cut for good (g.stalled).
static int make_sound(int16_t *buf, uint32_t frames) {
  for (uint32_t done = 0; done < frames;) {
    uint32_t n = frames - done > FM98_WORK_CHUNK ? FM98_WORK_CHUNK : frames - done;
    int16_t *to = buf ? buf + (size_t)done * 2 : g.scratch;
    if (!buf) memset(g.scratch, 0, (size_t)n * 4);
    if (g.chip == CHIP_YMFM) {
      // The host makes the n frames (or throws them away: a skip) and may have made more for the next call.
      if (ymfmh_render(buf ? to : 0, n) < 0) {
        g.stalled = true;
        return FM98_ERR_STALLED;
      }
    } else {
      opna_timer_mix(&g.timer, to, n);
    }
    done += n;
    g.frames += n;
    if ((uint64_t)(uint32_t)(pmd_cmdload_total - g.work_start) > FM98_WORK_BASE + (uint64_t)FM98_WORK_PER_FRAME * g.frames) {
      g.stalled = true;
      return FM98_ERR_STALLED;
    }
  }
  return (int)frames;
}

// PCM: at most FM98_RENDER_MAX_FRAMES a call (4096 to 8192 is the size to use).
API int fm98_pmd_render(int16_t *out, uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_RENDER_MAX_FRAMES) return FM98_ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)frames * 4);
  return make_sound(out, frames);
}

// Runs the song for `frames` frames and throws the sound away (to seek forward: the chip and the
// driver have to run to be where they are). At most FM98_SKIP_MAX_FRAMES (5 seconds) a call.
API int fm98_pmd_skip(uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_SKIP_MAX_FRAMES) return FM98_ERR_ARG;
  return make_sound(0, frames);
}

API void fm98_pmd_set_mask(uint32_t opna_mask, uint32_t ppz8_mask) {
  mask_opna = opna_mask & 0xffffu;
  mask_ppz8 = ppz8_mask & 0xffu;
  if (g.loaded) {
    opna_set_mask(&g.opna, mask_opna);
    ppz8_set_mask(&g.ppz8, mask_ppz8);
    if (g.chip == CHIP_YMFM) ymfmh_set_mask(mask_opna);
  }
}

// ---------------------------------------------------------------- the length of the song

static unsigned measure_read(struct fmdriver_work *w, unsigned addr) {
  (void)w;
  (void)addr;
  return 0xff;
}

static void measure_write(struct fmdriver_work *w, unsigned addr, unsigned data) {
  (void)w;
  if (addr == 0x26) m.timerb = data & 0xff;
}

// The driver asks for the status once for each tick it is to run. Work out the time the ticks
// since the last call took (a tick of timer B is (256 - register) * 16 frames), then say whether to
// go on.
static uint8_t measure_status(struct fmdriver_work *w, bool a1) {
  (void)a1;
  if (m.result >= 0) return 0;
  uint32_t cnt = w->timerb_cnt;
  m.frames += (uint64_t)(cnt - m.last_cnt) * ((256u - m.timerb) * 16u);
  m.last_cnt = cnt;
  // A song whose parts all end without coming round is over: the driver says playing = false (and
  // calls it loop 255).
  if (!w->playing && cnt) {
    m.result = 1;
  } else {
    if (!m.loop_seen && w->loop_cnt >= 1) {
      m.loop_seen = true;
      m.loop_frames = m.frames > 0xffffffffu ? 0xffffffffu : (uint32_t)m.frames;
    }
    if (w->loop_cnt >= m.loops) {
      m.result = 0;
    } else if (cnt >= m.max_ticks || (uint32_t)(pmd_cmdload_total - m.work_start) > FM98_MEASURE_WORK_MAX) {
      m.result = 2;
    }
  }
  return m.result >= 0 ? 0 : 2;
}

// Runs a copy of the song (no sound, no chip) until the driver has gone round its loop `loops`
// times, the song ends, or max_ticks ticks of timer B have run (at most FM98_MEASURE_MAX_TICKS).
// out (4 words): [0] result: 0 the loops were reached, 1 the song ended first, 2 the budget ran
// out (the numbers are then what had run); [1] ticks; [2] frames (at 55467 Hz) to the end of
// the last loop (or of the song); [3] the frame where the song first came round to its loop
// (0xffffffff if it never did). The song that is being played is not touched.
API int fm98_pmd_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (loops < 1 || loops > 0xff || !max_ticks || max_ticks > FM98_MEASURE_MAX_TICKS) return FM98_ERR_ARG;
  if (!in_pool(out, 16) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(&m, 0, sizeof(m));
  memcpy(m.song, g.song_orig, g.song_len);
  m.loops = loops;
  m.max_ticks = max_ticks;
  m.result = -1;
  m.loop_frames = 0xffffffffu;
  m.work_start = pmd_cmdload_total;
  const uint32_t total_before = pmd_cmdload_total;  // the song that is played has its own count
  m.work.opna_writereg = measure_write;
  m.work.opna_readreg = measure_read;
  m.work.opna_status = measure_status;
  if (!pmd_load(&m.pmd, m.song, (uint16_t)g.song_len)) return FM98_ERR_FORMAT;
  pmd_init(&m.work, &m.pmd);
  m.work.driver_opna_interrupt(&m.work);
  pmd_cmdload_total = total_before;
  // The last status call may have come before the last tick had its time counted.
  m.frames += (uint64_t)(m.work.timerb_cnt - m.last_cnt) * ((256u - m.timerb) * 16u);
  out[0] = m.result < 0 ? 2 : (uint32_t)m.result;
  out[1] = m.work.timerb_cnt;
  out[2] = m.frames > 0xffffffffu ? 0xffffffffu : (uint32_t)m.frames;
  out[3] = m.loop_frames;
  if (m.result == 0 || m.result == 1) {
    g.work.loop_timerb_cnt = m.work.timerb_cnt;
  }
  return FM98_OK;
}

// ---------------------------------------------------------------- reading the song

// A line of the song's text: 0 title, 1 composer, 2 arranger, 3.. the memo (Shift_JIS, as the file
// has it, without the end 0). Copies at most cap bytes and returns the length of the line (more
// than cap: cut), or -1 when there is no such line.
API int fm98_pmd_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (line >= FM98_COMMENT_LINES_MAX || !cap || !in_pool(out, cap)) return FM98_ERR_ARG;
  const char *s = g.work.get_comment(&g.work, (int)line);
  if (!s) return -1;
  size_t n = strlen(s);
  memcpy(out, s, n < cap ? n : cap);
  return (int)n;
}

static void tone_clear(uint32_t *t) { memset(t, 0, TONE_WORDS * sizeof(uint32_t)); }

// How many tones the song has in its tone table (records of 26 bytes from tone_ptr; 0 when the song
// takes its tones from outside). The table has no length of its own: it ends where the song's text
// begins (the compiler puts a `00 ff` there, two bytes before the first string of the memo table), or at
// a record that starts with 0xff, or at the end of the file. That is how the two songs we have look
// (pmdc's output); songs of other compilers are not known to follow it.
static uint32_t tone_table_count(void) {
  if (!g.loaded || !g.pmd.tone_included) return 0;
  const uint8_t *d = &g.song_orig[1];  // as loaded: the driver writes into its copy as it plays
  const uint32_t datalen = g.pmd.datalen;
  const uint32_t tone_ptr = g.pmd.tone_ptr;
  if (tone_ptr > datalen) return 0;
  uint32_t limit = datalen;
  if (tone_ptr >= 4) {
    const uint32_t memoptr = d[tone_ptr - 4] | ((uint32_t)d[tone_ptr - 3] << 8);
    const uint8_t flaglow = d[tone_ptr - 2], flaghigh = d[tone_ptr - 1];
    const bool has_memo = flaglow == 0x40 || (flaghigh == 0xfe && flaglow >= 0x41);
    if (has_memo && memoptr + 2 <= datalen) {
      const uint32_t first = d[memoptr] | ((uint32_t)d[memoptr + 1] << 8);
      if (first >= tone_ptr + 2 && first <= datalen) limit = first - 2;
    }
  }
  uint32_t count = 0;
  for (uint32_t off = tone_ptr; off + 0x1a <= limit && d[off] != 0xff && count < 256; off += 0x1a) count++;
  return count;
}

API int fm98_pmd_tone_count(void) {
  if (!g.loaded) return FM98_ERR_STATE;
  return (int)tone_table_count();
}

// Tone number `index` of the song's table, as a tone record (TONE_WORDS words).
API int fm98_pmd_tone(uint32_t index, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!in_pool(out, TONE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  if (index >= tone_table_count()) return FM98_ERR_ARG;
  // From the song as it was loaded: the driver writes into its copy as it plays.
  const uint8_t *b = &g.song_orig[1 + g.pmd.tone_ptr + index * 0x1a];
  tone_clear(out);
  out[0] = b[0];
  b++;
  for (int s = 0; s < 4; s++) {
    uint32_t *slot = &out[3 + TONE_SLOT_FIELDS * s];
    slot[0] = b[0x08 + s] & 0x1f;         // ar
    slot[1] = b[0x0c + s] & 0x1f;         // dr
    slot[2] = b[0x10 + s] & 0x1f;         // sr
    slot[3] = b[0x14 + s] & 0x0f;         // rr
    slot[4] = (b[0x14 + s] >> 4) & 0x0f;  // sl
    slot[5] = b[0x04 + s] & 0x7f;         // tl
    slot[6] = (b[0x08 + s] >> 6) & 3;     // ks
    slot[7] = b[0x00 + s] & 0x0f;         // ml
    slot[8] = (b[0x00 + s] >> 4) & 7;     // dt
    slot[9] = (b[0x0c + s] >> 7) & 1;     // am
  }
  out[1] = b[0x18] & 7;         // alg
  out[2] = (b[0x18] >> 3) & 7;  // fb
  return FM98_OK;
}

// Writes a tone record as the text a tone is written in: format 0 PMD, 1 FMP, 2 VOPM (98fmplayer's
// tonedata_ch_string), with the operators in the order 1 2 3 4. (98fmplayer's own text puts them in the order
// of the chip's registers, 1 3 2 4, and a PMD tone pasted back into MML would have its operators 2 and 3
// swapped: LOFI3.MML and the file pmdc made of it show the two orders.) buf needs 256 bytes
// (FMPLAYER_TONEDATA_STR_SIZE). Returns the length.
API int fm98_tone_string(uint32_t format, const uint32_t *tone, char *buf, uint32_t cap) {
  if (format > FMPLAYER_TONEDATA_FMT_VOPM) return FM98_ERR_ARG;
  if (!in_pool(tone, TONE_WORDS * 4) || ((uintptr_t)tone & 3)) return FM98_ERR_ARG;
  if (cap < FMPLAYER_TONEDATA_STR_SIZE || !in_pool(buf, cap)) return FM98_ERR_ARG;
  struct fmplayer_tonedata_channel ch;
  memset(&ch, 0, sizeof(ch));
  // The text is in the order of the operators, 1 2 3 4, as MML writes a tone; the record is in the order
  // of the registers, 1 3 2 4.
  static const int op_slot[4] = {0, 2, 1, 3};
  for (int s = 0; s < 4; s++) {
    const uint32_t *slot = &tone[3 + TONE_SLOT_FIELDS * op_slot[s]];
    struct fmplayer_tonedata_slot *to = &ch.slot[s];
    to->ar = slot[0]; to->dr = slot[1]; to->sr = slot[2]; to->rr = slot[3]; to->sl = slot[4];
    to->tl = slot[5]; to->ks = slot[6]; to->ml = slot[7]; to->dt = slot[8]; to->ams = slot[9];
  }
  ch.alg = tone[1] & 7;
  ch.fb = tone[2] & 7;
  tonedata_ch_string((enum fmplayer_tonedata_format)format, buf, &ch, (uint8_t)tone[0]);
  buf[cap - 1] = 0;
  return (int)strlen(buf);
}

// ---------------------------------------------------------------- the state

static const uint8_t pan_table[4] = {0, 1, 2, 3};

// The six channels' tones from the registers last written (ymfm does not keep them as 98fmplayer's tonedata_from_opna
// reads libopna's). Slot s is the operator at +4 s of the channel's register (what the driver writes at +0, +4, +8,
// +12); the AM bit of 0x60 is what the hardware LFO shifts the operator's level by (libopna has no LFO: its tones say 0).
static void tonedata_from_registers(struct fmplayer_tonedata *td, const uint8_t *r) {
  for (int c = 0; c < 6; c++) {
    const unsigned bank = 0x100u * (unsigned)(c / 3), ch = (unsigned)(c % 3);
    struct fmplayer_tonedata_channel *to = &td->ch[c];
    for (unsigned s = 0; s < 4; s++) {
      const unsigned at = bank + ch + 4 * s;
      struct fmplayer_tonedata_slot *slot = &to->slot[s];
      slot->dt = (r[0x30 + at] >> 4) & 7;
      slot->ml = r[0x30 + at] & 0x0f;
      slot->tl = r[0x40 + at] & 0x7f;
      slot->ks = (r[0x50 + at] >> 6) & 3;
      slot->ar = r[0x50 + at] & 0x1f;
      slot->ams = (r[0x60 + at] >> 7) & 1;
      slot->dr = r[0x60 + at] & 0x1f;
      slot->sr = r[0x70 + at] & 0x1f;
      slot->sl = (r[0x80 + at] >> 4) & 0x0f;
      slot->rr = r[0x80 + at] & 0x0f;
    }
    to->alg = r[bank + 0xb0 + ch] & 7;
    to->fb = (r[bank + 0xb0 + ch] >> 3) & 7;
  }
}

static void put_tone(uint32_t *t, const struct fmplayer_tonedata_channel *ch, uint32_t id) {
  tone_clear(t);
  t[0] = id;
  t[1] = ch->alg;
  t[2] = ch->fb;
  for (int s = 0; s < 4; s++) {
    uint32_t *slot = &t[3 + TONE_SLOT_FIELDS * s];
    const struct fmplayer_tonedata_slot *from = &ch->slot[s];
    slot[0] = from->ar; slot[1] = from->dr; slot[2] = from->sr; slot[3] = from->rr; slot[4] = from->sl;
    slot[5] = from->tl; slot[6] = from->ks; slot[7] = from->ml; slot[8] = from->dt; slot[9] = from->ams;
  }
}

// Fills the state: STATE_WORDS words (see the enums above; fm98_layout gives the numbers). The levels
// are the peak since the last read (as FMDSP's meters take them: the unit is the output's, full
// scale 1 << 15). Returns the number of words.
API int fm98_pmd_state(uint32_t *out, uint32_t cap_words) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)STATE_WORDS * 4);
  const struct fmdriver_work *w = &g.work;
  const struct driver_pmd *p = &g.pmd;
  out[H_VERSION] = FM98_API_VERSION;
  out[H_FLAGS] = 1u | (w->playing ? 2u : 0) | (w->paused ? 4u : 0) | (p->opm_flag ? 8u : 0) |
                 (p->tone_included ? 16u : 0) | (w->comment_mode_pmd ? 32u : 0) | (g.stalled ? 64u : 0) |
                 (g.chip == CHIP_YMFM ? 128u : 0) | (g.ssg == SSG_YMFM ? 256u : 0);
  out[H_LOOP_CNT] = w->loop_cnt;
  out[H_TIMERB] = p->timerb;
  out[H_TIMERB_CNT] = w->timerb_cnt;
  out[H_TIMERB_CNT_LOOP] = w->timerb_cnt_loop;
  out[H_LOOP_TIMERB_CNT] = w->loop_timerb_cnt;
  out[H_FRAMES_LO] = (uint32_t)g.frames;
  out[H_FRAMES_HI] = (uint32_t)(g.frames >> 32);
  out[H_TEMPO] = p->tempo;
  out[H_SSG_NOISE_FREQ] = w->ssg_noise_freq;
  out[H_OPNA_MASK] = opna_get_mask(&g.opna);
  out[H_PPZ8_MASK] = ppz8_get_mask(&g.ppz8);
  out[H_MEAS_CNT] = p->meas_cnt;
  out[H_TICK_IN_MEAS] = p->tick_cnt;
  out[H_MEAS_LEN] = p->meas_len;
  out[H_FM_VOLDOWN] = p->fm_voldown;
  out[H_SSG_VOLDOWN] = p->ssg_voldown;
  out[H_ADPCM_VOLDOWN] = p->adpcm_voldown;
  out[H_RHYTHM_VOLDOWN] = p->opnarhythm_voldown;
  out[H_PPZ8_VOLDOWN] = p->ppz8_voldown;
  for (int i = 0; i < FMDRIVER_PCMCOUNT; i++) out[H_PCM_STATUS_0 + i] = g.pcm_status[i];
  // The SSG registers as the chip has them. With the ymfm chip the host keeps a copy of every write to them, whichever SSG sounds
  // (libopna's has the writes in the hybrid, ymfm's in the other form).
  uint8_t ssg_regs[16];
  for (unsigned i = 0; i < 16; i++) ssg_regs[i] = g.chip == CHIP_YMFM ? (uint8_t)ymfmh_ssg_reg(i) : g.opna.ssg.regs[i];
  out[H_SSG_REG_NOISE] = ssg_regs[6];
  out[H_SSG_REG_MIXER] = ssg_regs[7];
  out[H_SSG_ENV_PERIOD] = ssg_regs[0xb] | ((uint32_t)ssg_regs[0xc] << 8);
  out[H_SSG_ENV_SHAPE] = ssg_regs[0xd];
  out[H_RHYTHM_TL] = p->opnarhythm_tl;

  // Tracks. Levels and pans come from the chip (the way FMDSP takes them).
  for (int t = 0; t < FMDRIVER_TRACK_NUM; t++) {
    const struct fmdriver_track_status *s = &w->track_status[t];
    uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * t];
    o[T_PLAYING] = s->playing;
    o[T_INFO] = s->info;
    o[T_TICKS] = s->ticks;
    o[T_TICKS_LEFT] = s->ticks_left;
    o[T_KEY] = s->key;
    o[T_ACTUAL_KEY] = s->actual_key;
    o[T_TONENUM] = s->tonenum;
    o[T_VOLUME] = s->volume;
    o[T_GATE] = s->gate;
    o[T_DETUNE] = (uint32_t)(int32_t)s->detune;
    o[T_FMSLOTMASK] = (s->fmslotmask[0] ? 1u : 0) | (s->fmslotmask[1] ? 2u : 0) |
                      (s->fmslotmask[2] ? 4u : 0) | (s->fmslotmask[3] ? 8u : 0);
    o[T_SSG_TONE] = s->ssg_tone;
    o[T_SSG_NOISE] = s->ssg_noise;
    o[T_PPZ8_CH] = s->ppz8_ch;
  }
  {
    // FM: FM1 FM2 FM3 (FM3's extended parts have no channel of their own) FM4 FM5 FM6
    static const int fm_track[6] = {FMDRIVER_TRACK_FM_1, FMDRIVER_TRACK_FM_2, FMDRIVER_TRACK_FM_3,
                                    FMDRIVER_TRACK_FM_4, FMDRIVER_TRACK_FM_5, FMDRIVER_TRACK_FM_6};
    struct opna *chip = &g.opna;
    uint32_t rhythm_active = 0;
    if (g.chip == CHIP_YMFM) {
      // ymfm: the levels are the peaks of each part's output since the last read (what libopna's leveldata is), made
      // by the host as it mixes; the pan and the drum's sides are in the registers.
      const uint8_t *r = ymfmh_regs();
      for (int c = 0; c < 6; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * fm_track[c]];
        const uint8_t pan = r[0x100 * (c / 3) + 0xb4 + c % 3];
        o[T_LEVEL] = ymfmh_level((unsigned)c);
        o[T_PAN] = pan_table[((pan & 0x80) ? 2 : 0) | ((pan & 0x40) ? 1 : 0)];
      }
      for (int c = 0; c < 3; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_SSG_1 + c)];
        o[T_LEVEL] = g.ssg == SSG_YMFM ? ymfmh_level(6u + (unsigned)c) : leveldata_read(&chip->resampler.leveldata[c]);
        o[T_PAN] = 3;
      }
      uint32_t *adp = &out[TRACK_OFF + TRACK_STRIDE * FMDRIVER_TRACK_ADPCM];
      adp[T_LEVEL] = ymfmh_level(9);
      adp[T_PAN] = ((r[0x101] & 0x80) ? 2u : 0) | ((r[0x101] & 0x40) ? 1u : 0);
      const unsigned playing = ymfmh_drums_playing();
      for (int d = 0; d < DRUM_COUNT; d++) {
        uint32_t *o = &out[DRUM_OFF + DRUM_STRIDE * d];
        o[0] = ymfmh_level(10u + (unsigned)d);
        o[1] = (playing >> d) & 1u;
        o[2] = (r[0x18 + d] & 0x80) ? 1u : 0;
        o[3] = (r[0x18 + d] & 0x40) ? 1u : 0;
        if ((playing >> d) & 1u) rhythm_active |= 1u << d;
      }
    } else {
      for (int c = 0; c < 6; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * fm_track[c]];
        o[T_LEVEL] = leveldata_read(&chip->fm.channel[c].leveldata);
        o[T_PAN] = pan_table[(chip->fm.lselect[c] ? 2 : 0) | (chip->fm.rselect[c] ? 1 : 0)];
      }
      for (int c = 0; c < 3; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_SSG_1 + c)];
        o[T_LEVEL] = leveldata_read(&chip->resampler.leveldata[c]);
        o[T_PAN] = 3;
      }
      uint32_t *adp = &out[TRACK_OFF + TRACK_STRIDE * FMDRIVER_TRACK_ADPCM];
      adp[T_LEVEL] = leveldata_read(&chip->adpcm.leveldata);
      adp[T_PAN] = ((chip->adpcm.control2 & 0x80) ? 2u : 0) | ((chip->adpcm.control2 & 0x40) ? 1u : 0);
      for (int d = 0; d < DRUM_COUNT; d++) {
        uint32_t *o = &out[DRUM_OFF + DRUM_STRIDE * d];
        o[0] = leveldata_read(&chip->drum.drums[d].leveldata);
        o[1] = chip->drum.drums[d].playing;
        o[2] = chip->drum.drums[d].left;
        o[3] = chip->drum.drums[d].right;
        if (chip->drum.drums[d].playing) rhythm_active |= 1u << d;
      }
    }
    for (int c = 0; c < 8; c++) {
      uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_PPZ8_1 + c)];
      o[T_LEVEL] = leveldata_read(&g.ppz8.channel[c].leveldata);
      o[T_PAN] = g.ppz8.channel[c].pan;  // 0..9
    }
    out[H_RHYTHM_ACTIVE] = rhythm_active;
  }
  // The software envelope of the SSG parts (PMD's own: old = AL DR SR RR, new = AR DR SR RR with SL) and
  // what the chip holds now.
  for (int c = 0; c < SSG_COUNT; c++) {
    const struct pmd_part *part = &p->parts[PMD_PART_SSG_1 + c];
    uint32_t *o = &out[SSG_OFF + SSG_STRIDE * c];
    o[S_NEW_ENV] = part->ssg_env_state_old == SSG_ENV_STATE_OLD_NEW_VALUE;
    for (int i = 0; i < 4; i++) o[S_P0 + i] = part->ssg_env_param_set[i];
    o[S_SL] = part->ssg_env_param_sl;
    o[S_AL] = part->ssg_env_param_al;
    o[S_STATE_OLD] = part->ssg_env_state_old;
    o[S_STATE_NEW] = part->ssg_env_state_new;
    o[S_ENV_VOL] = part->ssg_env_vol;
    o[S_MIX] = part->ssg_mix;
    o[S_VOL] = part->vol;
    const uint8_t *regs = ssg_regs;
    o[S_CHIP_PERIOD] = (regs[2 * c] | ((uint32_t)(regs[2 * c + 1] & 0xf) << 8));
    o[S_CHIP_VOLUME] = regs[8 + c];
    o[S_CHIP_MIXER] = ((regs[7] >> c) & 1u) | ((((regs[7] >> (c + 3)) & 1u)) << 1);
  }
  // The six FM channels as the chip has them.
  {
    struct fmplayer_tonedata td;
    if (g.chip == CHIP_YMFM) {
      tonedata_from_registers(&td, ymfmh_regs());
    } else {
      tonedata_from_opna(&td, &g.opna);
      // libopna numbers its slots by operator (1 2 3 4); a tone record, and the page, keep the chip's register order (1 3 2 4).
      for (int c = 0; c < 6; c++) {
        const struct fmplayer_tonedata_slot two = td.ch[c].slot[1];
        td.ch[c].slot[1] = td.ch[c].slot[2];
        td.ch[c].slot[2] = two;
      }
    }
    static const int fm_track[6] = {FMDRIVER_TRACK_FM_1, FMDRIVER_TRACK_FM_2, FMDRIVER_TRACK_FM_3,
                                    FMDRIVER_TRACK_FM_4, FMDRIVER_TRACK_FM_5, FMDRIVER_TRACK_FM_6};
    for (int c = 0; c < TONE_COUNT; c++) {
      put_tone(&out[TONE_OFF + TONE_WORDS * c], &td.ch[c], w->track_status[fm_track[c]].tonenum);
    }
  }
  return STATE_WORDS;
}
