// The KSS engine's wrapper: libkss (ISC) and its sound chips (emu2149, emu2212, emu2413, emu8950, emu76489: MIT; the Z80 core
// kmz80: public domain, by its author's word) behind a small C API for WebAssembly (fm-music-viewer-f7-2026-11-15.md has the
// decisions). The contract is the PMD engine's (fm-music-viewer-f2a-2026-11-14.md) with fm98_kss_* where that has fm98_pmd_*:
// the page's core for it (pmdCore.ts) speaks to the three engines alike; what is this engine's own is the layout of the state.
//
// KSS is a memory image and a Z80 program: libkss runs the Z80 (kmz80) against a PSG, an SCC, an OPLL (YM2413), an OPL (the Y8950
// of MSX-AUDIO) and an SN76489, and the song's code writes their registers. MGS, MPK, MBM, OPX and BGM songs are not that: each
// is a song for a driver (a Z80 program of its own), and libkss makes a KSS image of the driver and the song. The drivers are the
// property of their authors and libkss does not license them (its README: "kss-drivers ... does NOT follow the libkss's license").
// Exactly one of them is in this module: MGSDRV (C) Ain./Gigamix, which its authors let others embed when it is not modified and
// the credit is shown (kss/drivers/mgsdrv.h is the file of kss-drivers as it is; the terms are licenses/LicenseRef-MGSDRV-gigamix.txt;
// fm-music-viewer-f14b-2026-11-15.md). The others (KINROU5, MPK, OPX4KSS, MoonBlaster's) are built out (-DEXCLUDE_DRIVER_KINROU and
// the like, kss/build.sh) and can only be given from outside (fm98_kss_set_driver); a song of their formats is refused with
// FM98_ERR_UNSUPPORTED while its driver is not given. A .kss song needs none, an .mgs song needs the built-in one.
//
// What is here: one song at a time (the state is static), loaded from bytes the page puts into this module's memory; PCM made on
// request (stereo, 16 bit, 48000 Hz); the registers of the five chips as a flat array of 32-bit words; the length of the song,
// measured without making sound on a second player; the file a song names (the MBK of a MoonBlaster song).
//
// The bytes of a song are not to be trusted. The song is copied into a buffer with a tail of zeros (libkss reads a few bytes past
// the end of a file in the places where its parsers have no check; the patch checks the ones that matter and the tail takes what
// is left, patches/libkss-safety.patch), every pointer the page hands in must lie in a buffer this module gave out (fm98_alloc),
// every call that makes PCM or measures a song has a bound, and the Z80 never does more than the sound it makes is worth: its
// work is the cycles of the samples that are made (libkss gives it a few hundred cycles to a sample), so a song that loops
// forever, or runs the Z80 wild, costs what the sound costs and no more. What the song could make unbounded, the loop
// detector's search, the patch bounds.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API EMSCRIPTEN_KEEPALIVE
#else
#define API
#endif

#include "kssplay.h"

// libkss has this one in its sources and not in its header.
int KSS_set_mbk(const uint8_t *mbkp);
int KSS_set_mbmdrv(const uint8_t *mbmdrv, uint32_t size);

// Results. A negative number is a refusal: the module is as it was (a load that fails leaves no song). The same as the other
// engines' (apps/fm-audio/common/fm98_common.h).
enum {
  FM98_OK = 0,
  FM98_ERR_STATE = -1,
  FM98_ERR_SIZE = -2,
  FM98_ERR_FORMAT = -3,
  FM98_ERR_NOMEM = -4,
  FM98_ERR_ARG = -5,
  FM98_ERR_UNSUPPORTED = -6,
  FM98_ERR_STALLED = -7,
};

enum {
  FM98_API_VERSION = 1,
  // 48000 Hz: the rate most browsers run at, so that the page's output needs no conversion; libkss's chips make their own sound
  // at any rate (their own rate converters).
  FM98_SAMPLE_RATE = 48000,
  FM98_POOL_SLOTS = 8,
  FM98_POOL_BUFFER_MAX = 4 * 1024 * 1024,
  FM98_POOL_TOTAL_MAX = 12 * 1024 * 1024,
  // A KSS file at the largest: the 32-byte header, 64 KiB of initial data and 127 banks of 16 KiB.
  FM98_SONG_MAX = 0x20 + 0x10000 + 127 * 0x4000,
  // What the parsers of libkss read past the end of a song (the BGM test goes 64 KiB on, an INFO block's offset is 32 bits).
  FM98_SONG_TAIL = 0x20100,
  FM98_MBK_SIZE = 0x8038,
  FM98_DRIVER_MAX = 16384,
  FM98_RENDER_MAX_FRAMES = 16384,
  FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5,
  FM98_RENDER_CHUNK = 256,
  // A tick of the measure: the length of a frame of the TV, 1/60 s.
  FM98_TICK_FRAMES = FM98_SAMPLE_RATE / 60,
  FM98_MEASURE_MAX_TICKS = 0xfffff,
  // What a measure may ask for at most (ticks): the song is run in silence as fast as the Z80 and the chips go. A song that
  // does not loop or stop in this long has no length.
  FM98_MEASURE_TICKS_CAP = 60 * 90,
  FM98_TEXT_LINES = 16,
};

// ---------------------------------------------------------------- the layout of the state (32-bit words)
//
// The page reads it with a Uint32Array (kssState.ts). A channel is a record of CH_STRIDE words:
//   active, period, block, volume, tone, level, x0 .. x5
// `period` is what the chip's frequency is made from (PSG, SCC and SN76489: the divider; OPLL and OPL: the f-number with `block`
// the octave); `volume` is the chip's own number for it (PSG, SCC: 0 to 15, loud; OPLL: 0 to 15, 0 the loudest; OPL: the carrier's TL,
// 0 to 63, 0 the loudest; SN76489: 0 to 15, 0 the loudest); `tone`: the OPLL's instrument (0 the custom one); `level`: the chip's
// loudest sample of this channel since the state was last read (the unit is the chip's own, the page scales it); `x`: what a tone is
// made of (OPLL: the 8 bytes of the patch in x0 x1; OPL: the 11 bytes of the two operators and the channel in x0 x1 x2).
enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_LIBKSS_LOOPS, H_STOP, H_FRAMES_LO, H_FRAMES_HI, H_TRK_MIN, H_TRK_MAX, H_SONG, H_TYPE, H_MASK_A,
  H_MASK_B, H_PSG_NOISE, H_PSG_ENV_PERIOD, H_PSG_ENV_SHAPE, H_OPLL_RHYTHM, H_SNG_NOISE, H_SNG_NOISE_FREQ, H_SNG_NOISE_VOLUME, H_CLOCK,
  H_PSG_MIXER, H_INFO_COUNT,
  HEADER_WORDS = 32,

  CH_OFF = HEADER_WORDS,
  CH_STRIDE = 12,
  C_ACTIVE = 0, C_PERIOD, C_BLOCK, C_VOLUME, C_TONE, C_LEVEL, C_X0, C_X1, C_X2, C_X3, C_X4, C_X5,

  CH_PSG = 0,        // 3
  CH_SCC = 3,        // 5
  CH_OPLL = 8,       // 9 FM
  CH_OPLL_RHY = 17,  // 5: in the order of the chip's mask bits: HH, CYM, TOM, SD, BD
  CH_OPL = 22,       // 9 FM
  CH_OPL_ADPCM = 31,
  CH_SNG = 32,       // 4: three tones and the noise
  CH_COUNT = 36,

  STATE_WORDS = CH_OFF + CH_STRIDE * CH_COUNT,
};

// The bits of H_FLAGS.
enum {
  F_LOADED = 1, F_PLAYING = 2, F_SEGA = 0x10, F_FMPAC = 0x20, F_MSX_AUDIO = 0x40, F_SN76489 = 0x80, F_KSSX = 0x100, F_STEREO = 0x200,
  F_MBK_MISSING = 0x400,
};

// The mask words: a has the PSG's 3 bits at 0, the SCC's 5 at 3, the OPLL's 14 (emu2413's own order: 9 FM, HH, CYM, TOM, SD, BD) at 8;
// b has the OPL's 15 (9 FM, 5 of rhythm that libkss does not make, the ADPCM at 14) at 0 and the SN76489's 3 tones at 16.
enum { MASK_A_PSG = 0, MASK_A_SCC = 3, MASK_A_OPLL = 8, MASK_B_OPL = 0, MASK_B_SNG = 16 };

_Static_assert(STATE_WORDS == 464, "the layout of the state is part of the API (fm98_layout)");

// ---------------------------------------------------------------- the buffers the page gets

static struct {
  uint8_t *ptr;
  uint32_t len;
} pool[FM98_POOL_SLOTS];
static uint32_t pool_total;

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

// ---------------------------------------------------------------- the song

// The drivers a format needs, by the number fm98_kss_set_driver takes.
enum { DRV_MGS, DRV_KINROU, DRV_MPK106, DRV_MPK103, DRV_OPX, DRV_MBM, DRV_COUNT };

static struct {
  bool loaded;
  bool mbm;         // the song was loaded as a MoonBlaster song (the name says so: the format has no mark)
  KSS *kss;
  KSSPLAY *play;
  uint8_t *song;    // the file, with a tail of zeros: kept, because the MBK (a file the song names) is given after the song and the song is made again
  uint32_t song_len;
  uint64_t frames;  // PCM made since the load
  uint32_t song_no;
  bool mbk_set;
  uint8_t mbk_name[8];
  uint32_t mbk_name_len;
  bool stopped;
  uint32_t peak[CH_COUNT];  // the loudest sample of each channel since the state was read
  uint8_t pcm_status[4];
} g;

// MGSDRV is in the module when libkss was built with its header (kss/build.sh leaves EXCLUDE_DRIVER_MGSDRV out): the one driver this
// module holds. It is not given from outside, and cannot be replaced: the bytes of the page's MGS songs are played by the bundled ones only.
#if !defined(EXCLUDE_DRIVER_ALL) && !defined(EXCLUDE_DRIVER_MGSDRV)
#define FM98_MGSDRV_BUNDLED 1
#else
#define FM98_MGSDRV_BUNDLED 0
#endif
static bool driver_given[DRV_COUNT] = {[DRV_MGS] = FM98_MGSDRV_BUNDLED};
static uint32_t mask_a, mask_b;

API uint32_t fm98_version(void) { return FM98_API_VERSION; }
API uint32_t fm98_sample_rate(void) { return FM98_SAMPLE_RATE; }

// Numbers the page needs to read the state, and the limits it should keep. The indexes are the PMD engine's; the ones that have no
// meaning here (the drums, the SSG, the tone records) are 0, and 12 is the largest song, 13 the largest file a song names (the MBK).
API uint32_t fm98_layout(uint32_t which) {
  switch (which) {
  case 0: return STATE_WORDS;
  case 1: return HEADER_WORDS;
  case 2: return CH_OFF;
  case 3: return CH_STRIDE;
  case 4: return CH_COUNT;
  case 5: return 0;
  case 6: return 0;
  case 7: return 0;
  case 8: return 0;
  case 9: return 0;
  case 10: return 1;
  case 11: return 0;
  case 12: return FM98_SONG_MAX;
  case 13: return FM98_MBK_SIZE;
  case 14: return FM98_DRIVER_MAX;
  case 15: return FM98_RENDER_MAX_FRAMES;
  case 16: return FM98_SKIP_MAX_FRAMES;
  case 17: return 0;
  case 18: return FM98_POOL_BUFFER_MAX;
  case 19: return FM98_MEASURE_MAX_TICKS;
  default: return 0;
  }
}

// ---------------------------------------------------------------- players

// What a player is set to, the way libkss's own kss2wav sets it (quality high; stereo with the PSG to the left and the SCC to the right
// and the OPLL's channels spread): the PCM of this module and of kss2wav -n2 -r48000 are the same bytes (the golden of the tests).
static void set_up(KSSPLAY *p) {
  KSSPLAY_set_device_quality(p, KSS_DEVICE_PSG, 1);
  KSSPLAY_set_device_quality(p, KSS_DEVICE_SCC, 1);
  KSSPLAY_set_device_quality(p, KSS_DEVICE_OPLL, 1);
  KSSPLAY_set_device_pan(p, KSS_DEVICE_PSG, -32);
  KSSPLAY_set_device_pan(p, KSS_DEVICE_SCC, 32);
  p->opll_stereo = 1;
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 0, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 1, 2);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 2, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 3, 2);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 4, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 5, 2);
}

static void apply_mask(KSSPLAY *p) {
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_PSG, (mask_a >> MASK_A_PSG) & 7);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_SCC, (mask_a >> MASK_A_SCC) & 0x1f);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_OPLL, (mask_a >> MASK_A_OPLL) & 0x3fff);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_OPL, (mask_b >> MASK_B_OPL) & 0x7fff);
  if (p->vm && p->vm->sng) {
    for (int i = 0; i < 3; i++) p->vm->sng->mute[i] = (mask_b >> (MASK_B_SNG + i)) & 1;
  }
}

// A player for the song that is loaded, from the start. NULL when there is none to be had.
static KSSPLAY *new_player(void) {
  KSSPLAY *p = KSSPLAY_new(FM98_SAMPLE_RATE, 2, 16);
  if (!p) return 0;
  KSSPLAY_set_data(p, g.kss);
  KSSPLAY_reset(p, g.song_no, 0);
  set_up(p);
  apply_mask(p);
  return p;
}

static void drop_song(void) {
  if (g.play) KSSPLAY_delete(g.play);
  if (g.kss) KSS_delete(g.kss);
  g.play = 0;
  g.kss = 0;
  g.loaded = false;
  g.frames = 0;
  g.stopped = false;
  memset(g.peak, 0, sizeof(g.peak));
}

// What kind of song these bytes are, and whether the driver it needs is here. 0 a song that needs none (.kss).
static int driver_of(int type) {
  switch (type) {
  case MGSDATA: return DRV_MGS;
  case BGMDATA: return DRV_KINROU;
  case MPK106DATA: return DRV_MPK106;
  case MPK103DATA: return DRV_MPK103;
  case OPXDATA: return DRV_OPX;
  case MBMDATA: return DRV_MBM;
  default: return -1;
  }
}

static void read_mbk_name(const uint8_t *song, uint32_t len) {
  // The MBK a MoonBlaster song names: 8 bytes at 0x140, as DOS wrote them (padded with spaces).
  g.mbk_name_len = 0;
  if (len < 0x148) return;
  uint32_t n = 0;
  while (n < 8 && song[0x140 + n] != ' ' && song[0x140 + n] != 0) n++;
  memcpy(g.mbk_name, song + 0x140, n);
  g.mbk_name_len = n;
}

// Makes the KSS image of the song and a player on it; the old song is dropped only when the new one is ready.
static int make_song(void) {
  const char *name = g.mbm ? "song.mbm" : 0;
  const int type = KSS_check_type(g.song, g.song_len, name);
  const int driver = driver_of(type);
  if (driver >= 0 && !driver_given[driver]) return FM98_ERR_UNSUPPORTED;
  if (type == KSS_TYPE_UNKNOWN) return FM98_ERR_FORMAT;
  KSS *kss = KSS_bin2kss(g.song, g.song_len, name);
  if (!kss) return FM98_ERR_FORMAT;
  KSSPLAY *old = g.play;
  KSS *old_kss = g.kss;
  g.play = 0;
  g.kss = kss;
  g.song_no = kss->trk_min;
  KSSPLAY *p = new_player();
  if (!p) {
    KSS_delete(kss);
    g.kss = old_kss;
    g.play = old;
    return FM98_ERR_NOMEM;
  }
  if (old) KSSPLAY_delete(old);
  if (old_kss) KSS_delete(old_kss);
  g.play = p;
  g.loaded = true;
  g.frames = 0;
  g.stopped = false;
  memset(g.peak, 0, sizeof(g.peak));
  return FM98_OK;
}

API void fm98_kss_unload(void);

static int load_bytes(const uint8_t *data, uint32_t len, bool mbm) {
  fm98_kss_unload();
  if (!len || len > FM98_SONG_MAX) return FM98_ERR_SIZE;
  uint8_t *copy = calloc(1, (size_t)len + FM98_SONG_TAIL);
  if (!copy) return FM98_ERR_NOMEM;
  memcpy(copy, data, len);
  g.song = copy;
  g.song_len = len;
  g.mbm = mbm;
  g.mbk_set = false;
  g.pcm_status[0] = 0;
  g.mbk_name_len = 0;
  const int r = make_song();
  if (r != FM98_OK) {
    fm98_kss_unload();
    return r;
  }
  if (mbm) {
    read_mbk_name(copy, len);
    g.pcm_status[0] = g.mbk_name_len ? 1 : 0;
  }
  return FM98_OK;
}

// What fails in a load leaves no song, but for a pointer that is not the page's own: that is a mistake of the caller, and the song that is
// loaded stays.
API int fm98_kss_load(const uint8_t *data, uint32_t len) {
  if (len && len <= FM98_SONG_MAX && !in_pool(data, len)) return FM98_ERR_ARG;
  return load_bytes(data, len, false);
}

// MoonBlaster's file has no mark of its own (libkss: "undecidable"): the page says it is one by its name.
API int fm98_kss_load_mbm(const uint8_t *data, uint32_t len) {
  if (len && len <= FM98_SONG_MAX && !in_pool(data, len)) return FM98_ERR_ARG;
  return load_bytes(data, len, true);
}

API void fm98_kss_unload(void) {
  drop_song();
  free(g.song);
  g.song = 0;
  g.song_len = 0;
}

// The chip cores of the PMD and FMP engines: this engine has one of each.
API int fm98_kss_set_core(uint32_t chip, uint32_t ssg) { return chip == 0 && ssg == 0 ? FM98_OK : FM98_ERR_ARG; }
API uint32_t fm98_kss_core(uint32_t which) {
  (void)which;
  return 0;
}

API int fm98_kss_pcm_status(uint32_t slot) { return slot < 4 ? g.pcm_status[slot] : FM98_ERR_ARG; }

API int fm98_kss_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= 4 || cap < 9 || !in_pool(out, cap)) return FM98_ERR_ARG;
  // 0: the song names nothing in this slot
  const uint32_t n = slot == 0 && g.mbm ? g.mbk_name_len : 0;
  memcpy(out, g.mbk_name, n);
  out[n] = 0;
  return (int)n;
}

// Slot 0: the MBK of a MoonBlaster song (0x8038 bytes: a shorter file is padded with zeros, a longer one cut). The song is made again
// with it.
API int fm98_kss_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len) {
  if (slot != 0) return FM98_ERR_ARG;
  if (!g.loaded || !g.mbm) return FM98_ERR_STATE;
  if (!len || len > FM98_POOL_BUFFER_MAX) return FM98_ERR_SIZE;
  if (!in_pool(data, len)) return FM98_ERR_ARG;
  uint8_t *mbk = calloc(1, FM98_MBK_SIZE);
  if (!mbk) return FM98_ERR_NOMEM;
  memcpy(mbk, data, len < FM98_MBK_SIZE ? len : FM98_MBK_SIZE);
  KSS_set_mbk(mbk);
  free(mbk);
  g.mbk_set = true;
  const int r = make_song();
  g.pcm_status[0] = r == FM98_OK ? 2 : 3;
  return r;
}

// The driver of a format, from the outside (the page has it from a place the user chose, if it has it at all): 0 MGSDRV, 1 KINROU5
// (MuSICA's .bgm), 2 MPK 1.06, 3 MPK 1.03, 4 OPX (OPLLDriver, OPX4KSS), 5 MoonBlaster's. A song of the format is refused until it is
// given. MGSDRV (0) is in the module and is refused here (the bundled one is the one). Returns 0, or what is wrong with it.
API int fm98_kss_set_driver(uint32_t kind, const uint8_t *data, uint32_t len) {
  if (kind >= DRV_COUNT) return FM98_ERR_ARG;
  if (kind == DRV_MGS && FM98_MGSDRV_BUNDLED) return FM98_ERR_ARG;  // the bundled MGSDRV is the one: it is not replaced
  if (!len || len > FM98_DRIVER_MAX) return FM98_ERR_SIZE;
  if (!in_pool(data, len)) return FM98_ERR_ARG;
  // each driver's own limit is 8 KiB (MBM's: after it is cut at the code's start) except OPX's 16 KiB
  if (kind != DRV_OPX && len > 8192) return FM98_ERR_SIZE;
  int r;
  switch (kind) {
  case DRV_MGS: r = KSS_set_mgsdrv(data, len); break;
  case DRV_KINROU: r = KSS_set_kinrou(data, len); break;
  case DRV_MPK106: r = KSS_set_mpk106(data, len); break;
  case DRV_MPK103: r = KSS_set_mpk103(data, len); break;
  case DRV_OPX: r = KSS_set_opxdrv(data, len); break;
  default: r = KSS_set_mbmdrv(data, len); break;
  }
  if (r != 0) return FM98_ERR_FORMAT;
  driver_given[kind] = true;
  return FM98_OK;
}

// Which drivers are given, as bits.
API uint32_t fm98_kss_drivers(void) {
  uint32_t bits = 0;
  for (int i = 0; i < DRV_COUNT; i++) bits |= driver_given[i] ? 1u << i : 0;
  return bits;
}

// ---------------------------------------------------------------- making sound

static void note_peaks(const KSSPLAY_PER_CH_OUT *per, uint32_t n) {
  for (uint32_t i = 0; i < n; i++) {
    const KSSPLAY_PER_CH_OUT *o = &per[i];
    for (int c = 0; c < 3; c++) {
      const uint32_t v = (uint32_t)(o->psg[c] < 0 ? -o->psg[c] : o->psg[c]);
      if (v > g.peak[CH_PSG + c]) g.peak[CH_PSG + c] = v;
    }
    for (int c = 0; c < 5; c++) {
      const uint32_t v = (uint32_t)(o->scc[c] < 0 ? -o->scc[c] : o->scc[c]);
      if (v > g.peak[CH_SCC + c]) g.peak[CH_SCC + c] = v;
    }
    for (int c = 0; c < 9; c++) {
      const uint32_t v = (uint32_t)(o->opll[c] < 0 ? -o->opll[c] : o->opll[c]);
      if (v > g.peak[CH_OPLL + c]) g.peak[CH_OPLL + c] = v;
    }
    // the OPLL's rhythm, in the order of its mask bits (HH, CYM, TOM, SD, BD: indexes 10 .. 13 and 9 of ch_out are BD HH SD TOM CYM)
    static const uint8_t rhythm_out[5] = {10, 13, 12, 11, 9};
    for (int c = 0; c < 5; c++) {
      const int16_t s = o->opll[rhythm_out[c]];
      const uint32_t v = (uint32_t)(s < 0 ? -s : s);
      if (v > g.peak[CH_OPLL_RHY + c]) g.peak[CH_OPLL_RHY + c] = v;
    }
    for (int c = 0; c < 9; c++) {
      const uint32_t v = (uint32_t)(o->opl[c] < 0 ? -o->opl[c] : o->opl[c]);
      if (v > g.peak[CH_OPL + c]) g.peak[CH_OPL + c] = v;
    }
    {
      const uint32_t v = (uint32_t)(o->opl[14] < 0 ? -o->opl[14] : o->opl[14]);
      if (v > g.peak[CH_OPL_ADPCM]) g.peak[CH_OPL_ADPCM] = v;
    }
    for (int c = 0; c < 4; c++) {
      const uint32_t v = (uint32_t)(o->sng[c] < 0 ? -o->sng[c] : o->sng[c]);
      if (v > g.peak[CH_SNG + c]) g.peak[CH_SNG + c] = v;
    }
  }
}

// How many loops the song has been through, and whether it has stopped: libkss's own readings. A song that has stopped (the driver's
// stop flag, or silence for 5 seconds) has come to its end: the loop count the page waits for is reached (255, as the FMP engine says it).
static uint32_t loops_of(KSSPLAY *p, bool *stopped) {
  const int loops = KSSPLAY_get_loop_count(p);
  *stopped = KSSPLAY_get_stop_flag(p) != 0;
  return *stopped ? 255u : (uint32_t)(loops < 0 ? 0 : loops > 254 ? 254 : loops);
}

API int fm98_kss_render(int16_t *out, uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!frames || frames > FM98_RENDER_MAX_FRAMES) return FM98_ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4) || ((uintptr_t)out & 1)) return FM98_ERR_ARG;
  static KSSPLAY_PER_CH_OUT per[FM98_RENDER_CHUNK];
  for (uint32_t done = 0; done < frames;) {
    const uint32_t n = frames - done < FM98_RENDER_CHUNK ? frames - done : FM98_RENDER_CHUNK;
    KSSPLAY_calc_with_per_ch(g.play, out + 2 * (size_t)done, per, n);
    note_peaks(per, n);
    done += n;
  }
  g.frames += frames;
  bool stopped;
  (void)loops_of(g.play, &stopped);
  g.stopped = stopped;
  return FM98_OK;
}

// Moves the song on without making sound: the chips are clocked as they are when they sound (libkss's "accurate" silent run).
API int fm98_kss_skip(uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!frames || frames > FM98_SKIP_MAX_FRAMES) return FM98_ERR_ARG;
  // In steps of a tick of the TV (1/60 s): libkss's loop detector counts the writes it saw in the second since it last looked, and a step of
  // seconds would make it see a rate of writes it cannot match a loop with (a song that was skipped into would never be found to loop).
  for (uint32_t done = 0; done < frames;) {
    const uint32_t n = frames - done < FM98_TICK_FRAMES ? frames - done : FM98_TICK_FRAMES;
    KSSPLAY_calc_silent_accurate(g.play, n);
    done += n;
  }
  g.frames += frames;
  return FM98_OK;
}

// The length of the song, worked out on a second player: out[0] 0 it reached `loops`, 1 it stopped, 2 gave up; out[1] 0; out[2] the
// frames it took; out[3] the frame at which it first came round to its loop point (0xffffffff: it did not).
API int fm98_kss_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!loops || loops > 255 || max_ticks > FM98_MEASURE_MAX_TICKS || !max_ticks) return FM98_ERR_ARG;
  if (!in_pool(out, 16) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  KSSPLAY *p = new_player();
  if (!p) return FM98_ERR_NOMEM;
  if (max_ticks > FM98_MEASURE_TICKS_CAP) max_ticks = FM98_MEASURE_TICKS_CAP;
  uint64_t frames = 0;
  uint32_t loop_frame = 0xffffffffu;
  int result = 2;
  for (uint32_t tick = 0; tick < max_ticks; tick++) {
    KSSPLAY_calc_silent_accurate(p, FM98_TICK_FRAMES);
    frames += FM98_TICK_FRAMES;
    bool stopped;
    const uint32_t n = loops_of(p, &stopped);
    if (n >= 1 && !stopped && loop_frame == 0xffffffffu) loop_frame = (uint32_t)frames;
    if (stopped) {
      result = 1;
      break;
    }
    if (n >= loops) {
      result = 0;
      break;
    }
  }
  KSSPLAY_delete(p);
  out[0] = (uint32_t)result;
  out[1] = 0;
  out[2] = (uint32_t)(frames > 0xffffffffu ? 0xffffffffu : frames);
  out[3] = loop_frame;
  return FM98_OK;
}

// ---------------------------------------------------------------- text

// Line 0: the title; the lines after it: the song's other text (the composer and so on, where the format has them). The bytes are the
// song's (Shift_JIS, or ASCII), and the page decodes them.
API int fm98_kss_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!cap || !in_pool(out, cap)) return FM98_ERR_ARG;
  const uint8_t *src = 0;
  uint32_t n = 0;
  if (line == 0) {
    src = g.kss->title;
    while (n < KSS_TITLE_MAX && src[n]) n++;
  } else {
    // the extra text, split at line ends
    const uint8_t *text = g.kss->extra;
    if (!text) return FM98_ERR_ARG;
    uint32_t want = line - 1;
    const uint8_t *p = text;
    // the extra text is a C string of at most 1 KiB (libkss makes it so); look no further than that
    uint32_t total = 0;
    while (total < 1024 && text[total]) total++;
    uint32_t at = 0;
    while (want > 0 && at < total) {
      while (at < total && text[at] != '\n') at++;
      if (at < total) at++;
      want--;
    }
    if (want > 0 || at >= total) return FM98_ERR_ARG;
    p = text + at;
    while (at + n < total && p[n] != '\n' && p[n] != '\r') n++;
    src = p;
  }
  if (n > cap) n = cap;
  memcpy(out, src, n);
  return (int)n;
}

API int fm98_kss_tone_count(void) { return g.loaded ? 0 : FM98_ERR_STATE; }
// A KSS song holds no tone table (it writes the chips' registers): there is none to give.
API int fm98_kss_tone(uint32_t index, uint32_t *out) {
  (void)index;
  if (!in_pool(out, 4)) return FM98_ERR_ARG;
  return FM98_ERR_ARG;
}

API void fm98_kss_set_mask(uint32_t a, uint32_t b) {
  mask_a = a;
  mask_b = b;
  if (g.play) apply_mask(g.play);
}

// ---------------------------------------------------------------- the state

static void put_peak(uint32_t *rec, uint32_t ch) {
  rec[C_LEVEL] = g.peak[ch];
  g.peak[ch] = 0;
}

static uint32_t pack4(const uint8_t *b) { return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24); }

API int fm98_kss_state(uint32_t *out, uint32_t cap_words) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)STATE_WORDS * 4);
  KSSPLAY *p = g.play;
  const KSS *kss = g.kss;
  VM *vm = p->vm;
  bool stopped;
  const uint32_t loops = loops_of(p, &stopped);
  out[H_VERSION] = FM98_API_VERSION;
  out[H_FLAGS] = F_LOADED | (stopped ? 0 : F_PLAYING) | (kss->mode == KSS_SEGA ? F_SEGA : 0) | (kss->fmpac ? F_FMPAC : 0) |
                 (kss->msx_audio ? F_MSX_AUDIO : 0) | (kss->sn76489 ? F_SN76489 : 0) | (kss->kssx ? F_KSSX : 0) | (kss->stereo ? F_STEREO : 0) |
                 (g.mbm && !g.mbk_set ? F_MBK_MISSING : 0);
  out[H_LOOP_CNT] = loops;
  out[H_LIBKSS_LOOPS] = (uint32_t)KSSPLAY_get_loop_count(p);
  out[H_STOP] = stopped ? 1 : 0;
  out[H_FRAMES_LO] = (uint32_t)g.frames;
  out[H_FRAMES_HI] = (uint32_t)(g.frames >> 32);
  out[H_TRK_MIN] = kss->trk_min;
  out[H_TRK_MAX] = kss->trk_max;
  out[H_SONG] = g.song_no;
  out[H_TYPE] = kss->type;
  out[H_MASK_A] = mask_a;
  out[H_MASK_B] = mask_b;
  out[H_CLOCK] = vm->clock;
  out[H_INFO_COUNT] = kss->info_num;

  uint8_t regs[256];
  // ---- PSG (AY-3-8910 / YM2149): three tones and a noise
  {
    KSSPLAY_read_device_regs(p, KSS_DEVICE_PSG, regs);
    const unsigned mixer = regs[7];
    out[H_PSG_NOISE] = regs[6] & 0x1f;
    out[H_PSG_ENV_PERIOD] = (uint32_t)regs[11] | ((uint32_t)regs[12] << 8);
    out[H_PSG_ENV_SHAPE] = regs[13] & 0x0f;
    out[H_PSG_MIXER] = mixer;
    for (int c = 0; c < 3; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_PSG + c)];
      const unsigned volreg = regs[8 + c];
      const bool tone = !(mixer & (1u << c));
      const bool noise = !(mixer & (8u << c));
      r[C_PERIOD] = (uint32_t)regs[2 * c] | ((uint32_t)(regs[2 * c + 1] & 0x0f) << 8);
      r[C_VOLUME] = volreg & 0x0f;
      r[C_TONE] = (volreg >> 4) & 1;  // 1: the volume is the envelope generator's
      r[C_ACTIVE] = ((tone || noise) && (volreg & 0x1f) != 0) ? 1 : 0;
      r[C_X0] = (tone ? 1u : 0) | (noise ? 2u : 0);
      put_peak(r, (uint32_t)(CH_PSG + c));
    }
  }
  // ---- SCC: five waves
  {
    const SCC *scc = vm->scc;
    for (int c = 0; c < 5; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_SCC + c)];
      r[C_PERIOD] = scc->freq[c] & 0xfff;
      r[C_VOLUME] = scc->volume[c] & 0x0f;
      r[C_ACTIVE] = ((scc->ch_enable >> c) & 1) && r[C_VOLUME] != 0 ? 1 : 0;
      put_peak(r, (uint32_t)(CH_SCC + c));
    }
  }
  // ---- OPLL (YM2413): nine FM channels, or six and the five of the rhythm
  {
    KSSPLAY_read_device_regs(p, KSS_DEVICE_OPLL, regs);
    const OPLL *opll = vm->opll;
    const bool rhythm = (regs[0x0e] & 0x20) != 0;
    out[H_OPLL_RHYTHM] = regs[0x0e];
    for (int c = 0; c < 9; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_OPLL + c)];
      r[C_PERIOD] = (uint32_t)regs[0x10 + c] | ((uint32_t)(regs[0x20 + c] & 1) << 8);
      r[C_BLOCK] = (regs[0x20 + c] >> 1) & 7;
      r[C_VOLUME] = regs[0x30 + c] & 0x0f;
      r[C_TONE] = (regs[0x30 + c] >> 4) & 0x0f;
      r[C_ACTIVE] = ((regs[0x20 + c] & 0x10) && !(rhythm && c >= 6)) ? 1 : 0;
      const int number = opll->patch_number[c];
      if (number >= 0 && number < 19) {
        uint8_t dump[8];
        OPLL_patchToDump(&opll->patch[number * 2], dump);
        r[C_X0] = pack4(dump);
        r[C_X1] = pack4(dump + 4);
      }
      put_peak(r, (uint32_t)(CH_OPLL + c));
    }
    // HH, CYM, TOM, SD, BD: the key bits 0 to 4 of register 0x0e; the volumes of registers 0x36 to 0x38
    static const uint8_t vol_reg[5] = {0x37, 0x38, 0x38, 0x37, 0x36};
    static const uint8_t vol_shift[5] = {4, 0, 4, 0, 0};
    for (int c = 0; c < 5; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_OPLL_RHY + c)];
      r[C_ACTIVE] = (rhythm && (regs[0x0e] & (1u << c))) ? 1 : 0;
      r[C_VOLUME] = (regs[vol_reg[c]] >> vol_shift[c]) & 0x0f;
      put_peak(r, (uint32_t)(CH_OPLL_RHY + c));
    }
  }
  // ---- OPL (Y8950, MSX-AUDIO): nine FM channels and the ADPCM
  {
    KSSPLAY_read_device_regs(p, KSS_DEVICE_OPL, regs);
    for (int c = 0; c < 9; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_OPL + c)];
      const unsigned mod = (unsigned)(c / 3) * 8 + (unsigned)(c % 3);
      const unsigned car = mod + 3;
      r[C_PERIOD] = (uint32_t)regs[0xa0 + c] | ((uint32_t)(regs[0xb0 + c] & 3) << 8);
      r[C_BLOCK] = (regs[0xb0 + c] >> 2) & 7;
      r[C_VOLUME] = regs[0x40 + car] & 0x3f;
      r[C_ACTIVE] = (regs[0xb0 + c] & 0x20) ? 1 : 0;
      const uint8_t tone[12] = {regs[0x20 + mod], regs[0x40 + mod], regs[0x60 + mod], regs[0x80 + mod], regs[0xe0 + mod],
                                regs[0x20 + car], regs[0x40 + car], regs[0x60 + car], regs[0x80 + car], regs[0xe0 + car],
                                regs[0xc0 + c], 0};
      r[C_X0] = pack4(tone);
      r[C_X1] = pack4(tone + 4);
      r[C_X2] = pack4(tone + 8);
      put_peak(r, (uint32_t)(CH_OPL + c));
    }
    uint32_t *r = &out[CH_OFF + CH_STRIDE * CH_OPL_ADPCM];
    put_peak(r, CH_OPL_ADPCM);
    r[C_ACTIVE] = r[C_LEVEL] != 0 ? 1 : 0;
  }
  // ---- SN76489 (the DCSG of the Mark III, the Master System and the Game Gear): three tones and a noise
  {
    const SNG *sng = vm->sng;
    out[H_SNG_NOISE] = (sng->noise_mode ? 1u : 0) | (sng->noise_fref ? 2u : 0);
    out[H_SNG_NOISE_FREQ] = sng->noise_freq;
    out[H_SNG_NOISE_VOLUME] = sng->noise_volume & 0x0f;
    for (int c = 0; c < 3; c++) {
      uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_SNG + c)];
      r[C_PERIOD] = sng->freq[c] & 0x3ff;
      r[C_VOLUME] = sng->volume[c] & 0x0f;
      r[C_ACTIVE] = ((sng->volume[c] & 0x0f) != 0x0f && sng->freq[c] > 1) ? 1 : 0;
      put_peak(r, (uint32_t)(CH_SNG + c));
    }
    uint32_t *r = &out[CH_OFF + CH_STRIDE * (CH_SNG + 3)];
    r[C_VOLUME] = sng->noise_volume & 0x0f;
    r[C_ACTIVE] = (sng->noise_volume & 0x0f) != 0x0f ? 1 : 0;
    put_peak(r, CH_SNG + 3);
  }
  return STATE_WORDS;
}
