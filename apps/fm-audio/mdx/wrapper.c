// The MDX engine's wrapper: mdxmini (GPL-2.0, the driver of the X68000's MXDRV and its YM2151 and PCM8 behind a small C library)
// behind a small C API for WebAssembly (fm-music-viewer-f6-2026-11-15.md has the decisions; the contract is the PMD engine's,
// fm-music-viewer-f2a-2026-11-14.md, with fm98_mdx_* where that has fm98_pmd_*). The YM2151 is Nuked-OPM (opm_nuked.c, behind opm_glue.c):
// the one core of this engine. mdxmini's own YM2151 emulator (src/ym2151.c) is not built.
//
// MDX is the song of MXDRV (.mdx): 8 tracks of FM (the YM2151, "OPM") and 1 track of PCM, or 8 of PCM when the song starts in the PCM8
// mode (16 tracks). The PCM is ADPCM from a PDX file the song names, mixed by a software PCM8 (a tone is 1 of the 96 notes of a bank
// of the PDX; 16 banks). What the song says about its sound is a list of FM voices in the file and the commands of the tracks.
//
// What is here: one song at a time (the state is static), loaded from bytes the page puts into this module's memory; PCM made on
// request (stereo, 16 bit, 62500 Hz: the YM2151's own rate at 4 MHz, which Nuked-OPM makes); the
// state of the driver and of the voices as a flat array of 32-bit words; the length of the song, measured without making sound
// (a copy of the driver runs the ticks); the PDX file the song names, taken after the song.
//
// The bytes of a song and of a PDX are not to be trusted. mdxmini reads from memory only (patches/mdxmini-safety.patch: there is no
// file here); the song is in a buffer that has zeros after its end, a track that comes to the end of the song ends, a track's
// commands in one tick are bounded, the PDX is bounded in size and in what is decoded from it, the mixer works in pieces of the size
// of its buffers; every pointer the page hands in must lie in a buffer this module gave out (fm98_alloc); every call that makes PCM
// or measures a song has a bound; and the work a song does is bounded by the sound it makes (FM98_WORK_*).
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

#include "mdx.h"
#include "mdx2151.h"
#include "mdxmini.h"
#include "opm_glue.h"
#include "opm_nuked.h"
#include "pcm8.h"

// Results. A negative number is a refusal: the module is as it was (a load that fails leaves no song).
enum {
  FM98_OK = 0,
  FM98_ERR_STATE = -1,        // no song, or the call is too late (PCM was made already)
  FM98_ERR_SIZE = -2,         // empty, or larger than the format or the limit allows
  FM98_ERR_FORMAT = -3,       // not what it should be
  FM98_ERR_NOMEM = -4,
  FM98_ERR_ARG = -5,          // a pointer outside the buffers of fm98_alloc, or a number out of range
  FM98_ERR_UNSUPPORTED = -6,
  FM98_ERR_STALLED = -7,      // the song did more work than its sound is worth: it is cut (load it again)
};

enum {
  FM98_API_VERSION = 1,
  FM98_SAMPLE_RATE = NOPM_RATE,
  FM98_POOL_SLOTS = 8,
  FM98_POOL_BUFFER_MAX = 8 * 1024 * 1024,
  FM98_POOL_TOTAL_MAX = 16 * 1024 * 1024,
  // An MDX file: the offsets are 16 bits from the end of the header, and the voices run to the end of the file; a file is this large at most.
  FM98_SONG_MAX = 1024 * 1024,
  FM98_SONG_MIN = 16,
  FM98_PDX_MAX = MDX_PDX_MAX_BYTES,
  FM98_PDX_MIN = 8,
  // A call makes at most this much sound: a call is a stretch of time the page cannot do anything in.
  FM98_RENDER_MAX_FRAMES = 16384,
  FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5,
  // The work a song may do, in commands (mdx_event_total): a base, and an amount for each frame made since the load, checked every
  // FM98_WORK_CHUNK frames (so that many short calls do not get round it). A tick is at least 256 us (16 frames); 16 tracks that
  // run 4 commands each are 4 a frame; the allowance is 32 a frame. A track is cut after 4096 commands in one tick anyway
  // (the patch: MDX_TICK_EVENT_BUDGET), so a song that spends that on all of its tracks every tick is stopped by this one.
  FM98_WORK_BASE = 65536,
  FM98_WORK_PER_FRAME = 32,
  FM98_WORK_CHUNK = 1024,
  FM98_MEASURE_WORK_MAX = 4 * 1024 * 1024,
  FM98_MEASURE_MAX_TICKS = 0xfffff,
  FM98_TRACKS = 16,
  FM98_FM_TRACKS = 8,
  FM98_TONES_MAX = 256,
  FM98_NAME_MAX = 64,
};

// ---------------------------------------------------------------- the layout of the state (32-bit words)
enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_TIMERB, H_TICKS, H_FRAMES_LO, H_FRAMES_HI, H_FM_MASK, H_PCM_MASK, H_PCM_STATUS, H_TRACKS,
  H_RESERVED, H_QUEUED, H_EVENTS,  // (H_RESERVED and H_QUEUED are 0: the words are kept where they were)
  HEADER_WORDS = 16,

  TRACK_OFF = HEADER_WORDS,
  TRACK_STRIDE = 16,
  // per track: playing note voice volume gate detune pan level key_on ticks_left plfo alfo hlfo waiting played
  T_PLAYING = 0, T_NOTE, T_VOICE, T_VOLUME, T_GATE, T_DETUNE, T_PAN, T_LEVEL, T_KEY_ON, T_TICKS_LEFT, T_PLFO, T_ALFO, T_HLFO,
  T_WAITING, T_PCM_NOTE,

  TONE_OFF = TRACK_OFF + TRACK_STRIDE * FM98_TRACKS,
  TONE_WORDS = 44,  // a tone record (below)
  TONE_COUNT = FM98_FM_TRACKS,  // the eight channels of the chip, as they are written now

  STATE_WORDS = TONE_OFF + TONE_WORDS * TONE_COUNT,
};

// A tone record: id alg fb, then four slots of ar dr sr rr sl tl ks ml dt am (in the order of the chip's registers: M1 M2 C1 C2; the
// same words as the PMD engine's, the page reads them with one function), then one word: the DT2 of each slot (2 bits each, slot 0
// in the lowest), AMS of the channel (bits 8 and 9), PMS (bits 12 to 14) and bit 16: the number is a voice the song has.
// ar = AR, dr = D1R, sr = D2R, rr = RR, sl = D1L, tl, ks = KS, ml = MUL, dt = DT1, am = AME.
enum { TONE_SLOT_FIELDS = 10 };
_Static_assert(TONE_WORDS == 3 + 4 * TONE_SLOT_FIELDS + 1, "a tone record");
_Static_assert(STATE_WORDS == 16 + 16 * 16 + 44 * 8, "the layout of the state is part of the API (fm98_layout)");

// States of the file a song names (H_PCM_STATUS).
enum { PCM_NONE = 0, PCM_NEEDED = 1, PCM_LOADED = 2, PCM_BAD = 3 };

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

// ---------------------------------------------------------------- the song that is loaded

static struct {
  bool loaded;
  bool finished;       // the driver has no more ticks (every track ended, or the song faded out)
  bool stalled;
  uint64_t frames;     // PCM made since the load
  uint64_t ticks;      // ticks run since the load
  uint32_t samples;    // frames left of the tick that is being sounded
  uint32_t loops;      // the loop count (see loop_count)
  t_mdxmini mdx;
  uint8_t *song;       // a copy of the song as it was loaded: the measure opens another driver from it
  uint32_t song_len;
  uint8_t pcm_status;
  uint32_t work_start;  // mdx_event_total when the song was loaded
  uint32_t tone_numbers[FM98_TONES_MAX];  // the numbers of the voices the song has, in order
  uint32_t tone_count;
  int16_t scratch[2 * FM98_WORK_CHUNK];
} g;

// What outlives a song: the mask (mute).
static unsigned mask_fm;
static unsigned mask_pcm;

API uint32_t fm98_version(void) { return FM98_API_VERSION; }
API uint32_t fm98_sample_rate(void) { return FM98_SAMPLE_RATE; }

// Numbers the page needs to read the state, and the limits it should keep (mdxState.ts MDX_LAYOUT_KEYS).
API uint32_t fm98_layout(uint32_t which) {
  switch (which) {
  case 0: return STATE_WORDS;
  case 1: return HEADER_WORDS;
  case 2: return TRACK_OFF;
  case 3: return TRACK_STRIDE;
  case 4: return FM98_TRACKS;
  case 5: return TONE_OFF;
  case 6: return TONE_WORDS;
  case 7: return TONE_COUNT;
  case 8: return FM98_SONG_MAX;
  case 9: return FM98_PDX_MAX;
  case 10: return FM98_RENDER_MAX_FRAMES;
  case 11: return FM98_SKIP_MAX_FRAMES;
  case 12: return FM98_POOL_BUFFER_MAX;
  case 13: return FM98_MEASURE_MAX_TICKS;
  case 14: return FM98_FM_TRACKS;
  default: return 0;
  }
}

// ---------------------------------------------------------------- loading

API void fm98_mdx_unload(void) {
  if (g.loaded || g.mdx.songdata) mdx_close(&g.mdx);
  free(g.song);
  memset(&g, 0, sizeof(g));
}

// The PDX file a song names is its name as written, without the extension (.pdx, in either case: the file is looked for by the page).
static uint32_t name_stem_length(const char *name) {
  uint32_t n = (uint32_t)strlen(name);
  if (n >= 4) {
    const char *e = name + n - 4;
    if (e[0] == '.' && (e[1] | 0x20) == 'p' && (e[2] | 0x20) == 'd' && (e[3] | 0x20) == 'x') n -= 4;
  }
  return n;
}

// Loads an MDX song. The bytes are copied; the page may free its buffer afterwards. Any song loaded before is dropped. The mask stays.
// What is not an MDX song (the title that ends with CR LF 0x1a, the name of the PDX file, the offsets inside the file) is FM98_ERR_FORMAT.
API int fm98_mdx_load(const uint8_t *data, uint32_t len) {
  // What fails here leaves no song, but for a pointer that is not the page's own: that is a mistake of the caller, and the song
  // that is loaded stays.
  if (len >= FM98_SONG_MIN && len <= FM98_SONG_MAX && !in_pool(data, len)) return FM98_ERR_ARG;
  fm98_mdx_unload();
  if (len < FM98_SONG_MIN || len > FM98_SONG_MAX) return FM98_ERR_SIZE;
  mdx_set_rate(FM98_SAMPLE_RATE);
  if (mdx_open_memory(&g.mdx, data, (int)len, 0) < 0) {
    memset(&g, 0, sizeof(g));
    return FM98_ERR_FORMAT;
  }
  g.song = malloc(len);
  if (!g.song) {
    mdx_close(&g.mdx);
    memset(&g, 0, sizeof(g));
    return FM98_ERR_NOMEM;
  }
  memcpy(g.song, data, len);
  g.song_len = len;
  // The driver's own limit of a song without fading out: the page ends the song at its loop count (the commands of a song that fades
  // itself out, $FO, are still the driver's).
  g.mdx.mdx->max_infinite_loops = 0;
  g.pcm_status = g.mdx.mdx->haspdx ? PCM_NEEDED : PCM_NONE;
  g.work_start = mdx_event_total;
  for (unsigned n = 0; n < MDX_MAX_VOICE_NUMBER; n++) {
    if (g.mdx.mdx->voice_defined[n]) g.tone_numbers[g.tone_count++] = n;
  }
  ym2151_set_key_mask(mask_fm, g.mdx.songdata);
  pcm8_set_mask(mask_pcm, g.mdx.songdata);
  g.loaded = true;
  return FM98_OK;
}

// The file the song names: slot 0 is the PDX. Copies the name as the song wrote it, without the extension, and ends it with a 0 byte;
// returns the length (0: the song names nothing; slots after 0 are nothing).
API int fm98_mdx_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= 1 || cap < FM98_NAME_MAX + 1 || !in_pool(out, cap)) return FM98_ERR_ARG;
  const char *name = g.mdx.mdx->pdx_name;
  uint32_t n = name_stem_length(name);
  if (n > FM98_NAME_MAX) n = FM98_NAME_MAX;
  memcpy(out, name, n);
  out[n] = 0;
  return (int)n;
}

API int fm98_mdx_pcm_status(uint32_t slot) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= 1) return FM98_ERR_ARG;
  return g.pcm_status;
}

// Gives the driver the PDX file the song named (slot 0). Only before PCM is made (a note that plays holds the tones).
API int fm98_mdx_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len) {
  if (!g.loaded || g.frames) return FM98_ERR_STATE;
  if (slot >= 1) return FM98_ERR_UNSUPPORTED;
  if (!len || !in_pool(data, len)) return FM98_ERR_ARG;
  if (len > FM98_PDX_MAX) return FM98_ERR_SIZE;
  if (len < FM98_PDX_MIN || mdx_set_pdx(&g.mdx, data, (int)len) < 0) {
    g.pcm_status = PCM_BAD;
    return FM98_ERR_FORMAT;
  }
  g.pcm_status = PCM_LOADED;
  return FM98_OK;
}

// ---------------------------------------------------------------- making PCM

// The loop count of the song: the fewest times any track that is still going has come back to its start (the driver's own count: it
// fades out at it). The tracks that wait for another and the tracks that ended are left out. 0 when there is none.
static uint32_t loop_count(const MDX_DATA *mdx) {
  int least = 32767;
  for (int i = 0; i < mdx->tracks; i++) {
    if (mdx->track[i].waiting_sync == FLAG_TRUE) continue;
    if (mdx->track[i].counter < 0) continue;
    if (mdx->track[i].infinite_loop_times < least) least = mdx->track[i].infinite_loop_times;
  }
  return least == 32767 || least < 0 ? 0 : (uint32_t)least;
}

// The frames a tick sounds, as the library's mdx_calc_sample works them out: what the tempo says in microseconds, in whole frames.
static uint32_t tick_frames(t_mdxmini *m) {
  const int us = mdx_frame_length(m);
  return us <= 0 ? 0 : (uint32_t)(((int64_t)FM98_SAMPLE_RATE * us) / 1000000);
}

// Makes `frames` frames of sound into `buf` (stereo, interleaved), or, when buf is 0, throws them away (into the scratch
// buffer of FM98_WORK_CHUNK frames: the chip and the driver have to run to be where they are). Between blocks of FM98_WORK_CHUNK
// frames it looks at the work the driver has done since the load: more than the frames made allow, and the song is cut for good.
static int make_sound(int16_t *buf, uint32_t frames) {
  for (uint32_t done = 0; done < frames;) {
    uint32_t want = frames - done > FM98_WORK_CHUNK ? FM98_WORK_CHUNK : frames - done;
    int16_t *to = buf ? buf + (size_t)done * 2 : g.scratch;
    for (uint32_t made = 0; made < want;) {
      if (g.samples == 0) {
        // the next tick: the driver runs it, and the tempo it leaves says how long it sounds (the library's own order)
        if (!mdx_next_frame(&g.mdx)) g.finished = true;
        else g.ticks++;
        g.samples = tick_frames(&g.mdx);
        g.loops = loop_count(g.mdx.mdx);
        if (g.samples == 0) g.samples = 1;  // a tempo that says no time still moves on (the commands are bounded, not the ticks)
      }
      uint32_t n = want - made;
      if (n > g.samples) n = g.samples;
      mdx_parse_mml_ym2151_make_samples(to + (size_t)made * 2, (int)n, g.mdx.songdata);
      g.samples -= n;
      made += n;
    }
    done += want;
    g.frames += want;
    if ((uint64_t)(uint32_t)(mdx_event_total - g.work_start) > FM98_WORK_BASE + (uint64_t)FM98_WORK_PER_FRAME * g.frames) {
      g.stalled = true;
      return FM98_ERR_STALLED;
    }
  }
  return (int)frames;
}

// PCM: at most FM98_RENDER_MAX_FRAMES a call (4096 to 8192 is the size to use).
API int fm98_mdx_render(int16_t *out, uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_RENDER_MAX_FRAMES) return FM98_ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)frames * 4);
  return make_sound(out, frames);
}

// Runs the song for `frames` frames and throws the sound away (to seek forward). At most FM98_SKIP_MAX_FRAMES (5 seconds) a call.
API int fm98_mdx_skip(uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_SKIP_MAX_FRAMES) return FM98_ERR_ARG;
  return make_sound(0, frames);
}

// bits 0 to 7 of `fm_mask` silence FM tracks 1 to 8, bits 0 to 7 of `pcm_mask` PCM tracks 1 to 8 (the page's FmMask: opna, ppz8).
API void fm98_mdx_set_mask(uint32_t fm, uint32_t pcm) {
  mask_fm = fm & 0xffu;
  mask_pcm = pcm & 0xffu;
  if (g.loaded) {
    ym2151_set_key_mask(mask_fm, g.mdx.songdata);
    pcm8_set_mask(mask_pcm, g.mdx.songdata);
  }
}

// ---------------------------------------------------------------- the length of the song

// Runs a copy of the driver (no chip, no PCM: only its ticks) until the song has gone round its loop `loops` times, the song ends, or
// max_ticks ticks have run (at most FM98_MEASURE_MAX_TICKS). out (4 words): [0] result: 0 the loops were reached, 1 the song ended
// first, 2 the budget ran out (the numbers are then what had run); [1] ticks; [2] frames (at 62500 Hz) to the end of the last loop (or
// of the song); [3] the frame where the song first came round to its loop (0xffffffff if it never did). The song that is being played
// is not touched.
API int fm98_mdx_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (loops < 1 || loops > 0xff || !max_ticks || max_ticks > FM98_MEASURE_MAX_TICKS) return FM98_ERR_ARG;
  if (!in_pool(out, 16) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  static t_mdxmini m;
  if (mdx_open_memory(&m, g.song, (int)g.song_len, 1) < 0) return FM98_ERR_FORMAT;
  m.mdx->max_infinite_loops = 0;
  const uint32_t total_before = mdx_event_total;  // the song that is played has its own count
  const uint32_t start = mdx_event_total;
  uint64_t frames = 0;
  uint64_t ticks = 0;
  uint32_t loop_frames = 0xffffffffu;
  int result = -1;
  while (result < 0) {
    if (ticks >= max_ticks || (uint32_t)(mdx_event_total - start) > FM98_MEASURE_WORK_MAX) {
      result = 2;
      break;
    }
    const bool more = mdx_next_frame(&m) != 0;
    ticks++;
    if (!more) {
      result = 1;
      break;
    }
    const uint32_t l = loop_count(m.mdx);
    if (loop_frames == 0xffffffffu && l >= 1) loop_frames = frames > 0xffffffffu ? 0xffffffffu : (uint32_t)frames;
    if (l >= loops) {
      result = 0;
      break;
    }
    uint32_t samples = tick_frames(&m);
    frames += samples ? samples : 1;
  }
  mdx_close(&m);
  mdx_event_total = total_before;
  out[0] = (uint32_t)result;
  out[1] = ticks > 0xffffffffu ? 0xffffffffu : (uint32_t)ticks;
  out[2] = frames > 0xffffffffu ? 0xffffffffu : (uint32_t)frames;
  out[3] = loop_frames;
  return FM98_OK;
}

// ---------------------------------------------------------------- reading the song

// A line of the song's text: MDX has the title (line 0, as the file has it: Shift_JIS, without the end). Copies at most cap bytes and
// returns the length of the line (more than cap: cut), or -1 when there is no such line.
API int fm98_mdx_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (line >= 256 || !cap || !in_pool(out, cap)) return FM98_ERR_ARG;
  if (line > 0) return -1;
  const char *title = g.mdx.mdx->data_title;
  uint32_t n = 0;
  while (n < MDX_MAX_TITLE_LENGTH && title[n]) n++;
  memcpy(out, title, n < cap ? n : cap);
  return (int)n;
}

API int fm98_mdx_tone_count(void) {
  if (!g.loaded) return FM98_ERR_STATE;
  return (int)g.tone_count;
}

// A tone record of the voice `number` of the song (a voice the song has), from the file.
static void tone_from_voice(uint32_t *out, uint32_t number, const VOICE_DATA *v) {
  memset(out, 0, TONE_WORDS * sizeof(uint32_t));
  out[0] = number;
  out[1] = (uint32_t)v->con & 7;
  out[2] = (uint32_t)v->fl & 7;
  uint32_t extra = 1u << 16;
  for (int s = 0; s < 4; s++) {
    uint32_t *slot = &out[3 + TONE_SLOT_FIELDS * s];
    slot[0] = (uint32_t)v->ar[s] & 0x1f;
    slot[1] = (uint32_t)v->d1r[s] & 0x1f;
    slot[2] = (uint32_t)v->d2r[s] & 0x1f;
    slot[3] = (uint32_t)v->rr[s] & 0x0f;
    slot[4] = (uint32_t)v->sl[s] & 0x0f;
    slot[5] = (uint32_t)v->tl[s] & 0x7f;
    slot[6] = (uint32_t)v->ks[s] & 3;
    slot[7] = (uint32_t)v->mul[s] & 0x0f;
    slot[8] = (uint32_t)v->dt1[s] & 7;
    slot[9] = (uint32_t)v->ame[s] & 1;
    extra |= ((uint32_t)v->dt2[s] & 3) << (2 * s);
  }
  out[43] = extra;
}

// Tone number `index` of the song's voices (in the order of their numbers), as a tone record (TONE_WORDS words). The number is the voice's.
API int fm98_mdx_tone(uint32_t index, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!in_pool(out, TONE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  if (index >= g.tone_count) return FM98_ERR_ARG;
  const uint32_t number = g.tone_numbers[index];
  tone_from_voice(out, number, &g.mdx.mdx->voice[number]);
  return FM98_OK;
}

// ---------------------------------------------------------------- the state

// The slots that sound (bit s: slot s in the chip's register order), by algorithm.
static const uint8_t carriers[8] = {0x8, 0x8, 0x8, 0x8, 0xc, 0xe, 0xe, 0xf};

// The tone channel `ch` has now, from the registers the driver last wrote. The total level of a slot that sounds is made from the
// track's volume every tick (the driver scales it), so for those the song's own voice, when the track has one, gives the level the
// voice was written with; the rest is the chip's.
static void live_tone(uint32_t *out, int ch, const int *r) {
  memset(out, 0, TONE_WORDS * sizeof(uint32_t));
  const MDX_DATA *mdx = g.mdx.mdx;
  const int voice = mdx->track[ch].voice;
  const bool known = voice >= 0 && voice < MDX_MAX_VOICE_NUMBER && mdx->voice_defined[voice];
  const unsigned fl_con = (unsigned)r[0x20 + ch];
  const unsigned alg = fl_con & 7;
  out[0] = known ? (uint32_t)voice : 0;
  out[1] = alg;
  out[2] = (fl_con >> 3) & 7;
  uint32_t extra = (known ? 1u << 16 : 0) | ((((unsigned)r[0x38 + ch]) & 3u) << 8) | (((((unsigned)r[0x38 + ch]) >> 4) & 7u) << 12);
  for (int s = 0; s < 4; s++) {
    const int at = ch + 8 * s;
    uint32_t *slot = &out[3 + TONE_SLOT_FIELDS * s];
    slot[0] = (unsigned)r[0x80 + at] & 0x1f;
    slot[1] = (unsigned)r[0xa0 + at] & 0x1f;
    slot[2] = (unsigned)r[0xc0 + at] & 0x1f;
    slot[3] = (unsigned)r[0xe0 + at] & 0x0f;
    slot[4] = ((unsigned)r[0xe0 + at] >> 4) & 0x0f;
    slot[5] = known && ((carriers[alg] >> s) & 1) ? (uint32_t)mdx->voice[voice].tl[s] & 0x7f : (unsigned)r[0x60 + at] & 0x7f;
    slot[6] = ((unsigned)r[0x80 + at] >> 6) & 3;
    slot[7] = (unsigned)r[0x40 + at] & 0x0f;
    slot[8] = ((unsigned)r[0x40 + at] >> 4) & 7;
    slot[9] = ((unsigned)r[0xa0 + at] >> 7) & 1;
    extra |= (((unsigned)r[0xc0 + at] >> 6) & 3u) << (2 * s);
  }
  out[43] = extra;
}

// Fills the state: STATE_WORDS words (fm98_layout gives the numbers). The levels are the peak since the last read, in the units
// the page's meters take (full scale 1 << 15). Returns the number of words.
API int fm98_mdx_state(uint32_t *out, uint32_t cap_words) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)STATE_WORDS * 4);
  const MDX_DATA *mdx = g.mdx.mdx;
  const int *regs = ym2151_register_map(g.mdx.songdata);
  out[H_VERSION] = FM98_API_VERSION;
  out[H_FLAGS] = 1u | (!g.finished ? 2u : 0) | (g.tone_count ? 16u : 0) | (g.stalled ? 64u : 0) | (mdx->ispcm8mode ? 512u : 0);
  // The page ends a song at its loop count; a song that has no more ticks is over, which the count says by 255 (the PMD engine's way).
  out[H_LOOP_CNT] = g.finished ? 255u : (g.loops > 254u ? 254u : g.loops);
  out[H_TIMERB] = (uint32_t)mdx->tempo;
  out[H_TICKS] = g.ticks > 0xffffffffu ? 0xffffffffu : (uint32_t)g.ticks;
  out[H_FRAMES_LO] = (uint32_t)g.frames;
  out[H_FRAMES_HI] = (uint32_t)(g.frames >> 32);
  out[H_FM_MASK] = mask_fm;
  out[H_PCM_MASK] = mask_pcm;
  out[H_PCM_STATUS] = g.pcm_status;
  out[H_TRACKS] = (uint32_t)mdx->tracks;
  out[H_QUEUED] = 0;
  out[H_EVENTS] = (uint32_t)(mdx_event_total - g.work_start);
  for (int t = 0; t < mdx->tracks && t < FM98_TRACKS; t++) {
    const TRACK_WORK *w = &mdx->track[t];
    uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * t];
    o[T_PLAYING] = w->counter >= 0 ? 1u : 0;
    o[T_NOTE] = (uint32_t)(int32_t)w->note;
    o[T_VOICE] = (uint32_t)w->voice;
    o[T_VOLUME] = (uint32_t)w->volume;
    o[T_GATE] = (uint32_t)(w->gate < 0 ? 0 : w->gate > 0x7fffffff ? 0x7fffffff : w->gate);
    o[T_DETUNE] = (uint32_t)(int32_t)w->detune;
    o[T_PAN] = (uint32_t)w->phase;
    o[T_KEY_ON] = w->note >= 0 ? 1u : 0;
    o[T_TICKS_LEFT] = (uint32_t)(w->counter < 0 ? 0 : w->counter > 0x7fffffff ? 0x7fffffff : w->counter);
    o[T_PLFO] = (uint32_t)w->p_lfo_flag;
    o[T_ALFO] = (uint32_t)w->a_lfo_flag;
    o[T_HLFO] = (uint32_t)w->h_lfo_flag;
    o[T_WAITING] = (uint32_t)w->waiting_sync;
    if (t < FM98_FM_TRACKS) {
      // the chip's level of the channel (what the envelopes allow: Nuked-OPM makes only the mix), in the page's units
      o[T_LEVEL] = (uint32_t)((int64_t)opm_take_peak(t, regs) * 750 / 1024);
    } else {
      o[T_LEVEL] = (uint32_t)(pcm8_take_peak(t - FM98_FM_TRACKS, g.mdx.songdata) / 2);
      o[T_PCM_NOTE] = pcm8_is_playing(t - FM98_FM_TRACKS, g.mdx.songdata) ? 1u : 0;
    }
  }
  for (int c = 0; c < TONE_COUNT; c++) live_tone(&out[TONE_OFF + TONE_WORDS * c], c, regs);
  return STATE_WORDS;
}
