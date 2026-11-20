// The Furnace engine of the FM music viewer: Furnace's own engine (DivEngine, tildearrow/furnace) behind a C API for the page's Worker
// (fm-music-viewer-f10-2026-11-20.md). One WASM for `.fur` (Furnace) and `.dmf` (DefleMask) songs, which the engine reads itself.
//
// What this file adds to Furnace, and nothing else:
//   - the load of ONE module from a buffer, on the main thread, with the dummy audio backend (no audio thread, no `std::thread`: a WASM
//     without pthreads cannot make one; furnace-wasm.patch stops the engine's own start-up thread, the log file's), and the render of
//     PCM by DivEngine::nextBuf, the call Furnace's own audio callback makes
//   - the viewer's state words: for each channel a level, a key and an instrument
//   - the length of the song and of its loop, from the numbers the engine worked out when it loaded the module (DivSubSong::ts)
//   - the limits of a hostile file: the sizes of a call, of the file, of the song's channels and length
// The pool of buffers the page may point the module at is the GME engine's (apps/fm-audio/gme/wrapper.cpp): the module reads only the
// buffers fmfur_alloc gave out.
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <new>
#include <string>
#include <vector>

#include <zlib.h>

#include "engine/engine.h"
#include "engine/fileOps/fileOpsCommon.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

// The engine reports an error it wants a person to see through this (the command line's main.cpp defines it): the module has no person to tell.
void reportError(String what) { (void)what; }

// The engine's log goes to stdout, which this module has not (and the page has no use for it): the level is below the lowest, so nothing is written.
namespace {
struct Quiet {
  Quiet() { logLevel = -1; }
} quiet;
}  // namespace

enum {
  OK = 0,
  ERR_STATE = -1,
  ERR_SIZE = -2,
  ERR_FORMAT = -3,
  ERR_NOMEM = -4,
  ERR_ARG = -5,
  ERR_UNSUPPORTED = -6,
  ERR_STALLED = -7,
};

enum {
  API_VERSION = 1,
  SAMPLE_RATE = 44100,
  POOL_SLOTS = 8,
  POOL_BUFFER_MAX = 8 * 1024 * 1024,
  POOL_TOTAL_MAX = 24 * 1024 * 1024,
  SONG_MAX = 8 * 1024 * 1024,   // the file as it is (a module is zlib-compressed; the engine unpacks it)
  RENDER_MAX = 8192,
  SKIP_MAX = 5 * SAMPLE_RATE,
  VOICE_MAX = 64,               // the mask has 64 bits (two words); a song with more channels plays the rest unmuted
  TEXT_LINES = 16,
  MAX_PLAY_MS = 30 * 60 * 1000,
  FADE_MS = 0,
  LOOPS_MAX = 255,
  TEXT_BYTES = 512,
  CHANS_MAX = 128,              // DIV_MAX_CHANS
  SUBSONGS_MAX = 256,
};

enum { FMT_NONE = 0, FMT_FUR, FMT_DMF };

enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_FRAMES_LO, H_FRAMES_HI, H_TRACK, H_TRACK_COUNT, H_VOICES, H_FORMAT, H_MASK,
  H_END_FRAMES, H_KNOWN, H_LOOPS, H_MASK_HI,
  HEADER_WORDS = 16,

  VOICE_OFF = HEADER_WORDS,
  VOICE_STRIDE = 8,
  // per channel: level (0..32768, the volume the channel's state holds while a note is on) note (semitones from C0; 0xffffffff none)
  // flags (bit 0 has sounded, bit 1 has no key) tone (the instrument; 0xffffffff none) volume (0..255; 0xffffffff none)
  // pitch (the channel's frequency word; 0 none) envelope (0) detail (0)
  V_LEVEL = 0, V_NOTE, V_FLAGS, V_TONE, V_VOLUME, V_PITCH, V_ENV, V_DETAIL,

  SPC_OFF = VOICE_OFF + VOICE_STRIDE * VOICE_MAX,
  SPC_WORDS = 0,

  STATE_WORDS = SPC_OFF + SPC_WORDS,
};
enum { FLAG_LOADED = 1, FLAG_ENDED = 2, FLAG_TRACK_ENDED = 4 };
enum { KNOWN_NONE = 0, KNOWN_LENGTH = 1 };
enum { VF_SOUNDED = 1, VF_NOKEY = 2 };

static_assert(STATE_WORDS == 16 + 512, "the layout of the state is part of the API (fmfur_layout)");

namespace {

struct PoolSlot {
  uint8_t *ptr;
  uint32_t len;
};
PoolSlot pool[POOL_SLOTS];
uint32_t pool_total;

bool in_pool(const void *p, uint64_t len) {
  if (!p || !len) return false;
  const uintptr_t a = (uintptr_t)p;
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (!pool[i].ptr) continue;
    const uintptr_t base = (uintptr_t)pool[i].ptr;
    if (a >= base && (a - base) <= pool[i].len && len <= (uint64_t)pool[i].len - (a - base)) return true;
  }
  return false;
}

DivEngine eng;
bool engine_ready = false;   // preInit and init done (init needs a module: the first load does both)
bool have_song = false;
int format = FMT_NONE;
int track = 0, track_count = 0;
int chans = 0;
uint32_t mask_lo = 0, mask_hi = 0;
uint64_t frames_done = 0;
int loops_wanted = LOOPS_MAX;
bool sounded[VOICE_MAX];
int prev_row = -1, prev_order = -1;   // where the song was after the last block: a step back is a loop
uint32_t loops_done = 0;
uint64_t end_frames = 0, loop_frame = 0;
bool length_known = false, loopable = false;
std::string text_line[TEXT_LINES];
float *buf_l = nullptr, *buf_r = nullptr;

void apply_mask() {
  for (int c = 0; c < chans && c < VOICE_MAX; c++) {
    const bool muted = c < 32 ? ((mask_lo >> c) & 1) != 0 : ((mask_hi >> (c - 32)) & 1) != 0;
    eng.muteChannel(c, muted);
  }
}

void release() {
  if (have_song) eng.stop();
  have_song = false;
  chans = 0;
  frames_done = 0;
  prev_row = prev_order = -1;
  loops_done = 0;
  memset(sounded, 0, sizeof sounded);
}

// A module is a zlib stream (Furnace and DefleMask write theirs so) or the raw bytes of a Furnace module. The engine reads a dozen other formats
// as well (a tracker module, a MIDI file, anything that looks like a `.mod`); the viewer plays the two of its extensions only, so the first 16 bytes
// of the module, unpacked as far as that, have to be Furnace's mark or DefleMask's.
int kind_of(const uint8_t *d, uint32_t len) {
  uint8_t head[16];
  if (len >= 16 && (memcmp(d, DIV_FUR_MAGIC, 16) == 0 || memcmp(d, DIV_FUR_MAGIC_DS0, 16) == 0)) return FMT_FUR;
  if (len >= 16 && memcmp(d, DIV_DMF_MAGIC, 16) == 0) return FMT_DMF;
  if (len < 2 || (d[0] & 0x0f) != 8) return -1;
  z_stream zl;
  memset(&zl, 0, sizeof zl);
  zl.next_in = (Bytef *)d;
  zl.avail_in = len;
  if (inflateInit(&zl) != Z_OK) return -1;
  zl.next_out = head;
  zl.avail_out = sizeof head;
  const int r = inflate(&zl, Z_SYNC_FLUSH);
  const bool full = zl.avail_out == 0;
  inflateEnd(&zl);
  if ((r != Z_OK && r != Z_STREAM_END) || !full) return -1;
  if (memcmp(head, DIV_FUR_MAGIC, 16) == 0 || memcmp(head, DIV_FUR_MAGIC_DS0, 16) == 0) return FMT_FUR;
  if (memcmp(head, DIV_DMF_MAGIC, 16) == 0) return FMT_DMF;
  return -1;
}

}  // namespace

API uint8_t *fmfur_alloc(uint32_t len) {
  if (len == 0 || len > POOL_BUFFER_MAX) return nullptr;
  if ((uint64_t)pool_total + len > POOL_TOTAL_MAX) return nullptr;
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (pool[i].ptr) continue;
    uint8_t *p = (uint8_t *)calloc(len, 1);
    if (!p) return nullptr;
    pool[i].ptr = p;
    pool[i].len = len;
    pool_total += len;
    return p;
  }
  return nullptr;
}

API int fmfur_free(uint8_t *ptr) {
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (pool[i].ptr && pool[i].ptr == ptr) {
      pool_total -= pool[i].len;
      free(pool[i].ptr);
      pool[i] = PoolSlot{};
      return OK;
    }
  }
  return ERR_ARG;
}

API int fmfur_version() { return API_VERSION; }
API int fmfur_sample_rate() { return SAMPLE_RATE; }

API int fmfur_layout(uint32_t index) {
  static const int values[] = {STATE_WORDS, HEADER_WORDS, VOICE_OFF, VOICE_STRIDE, VOICE_MAX, SPC_OFF, SPC_WORDS,
                               RENDER_MAX, SKIP_MAX, SONG_MAX, POOL_BUFFER_MAX, TEXT_LINES, SAMPLE_RATE};
  return index < sizeof values / sizeof values[0] ? values[index] : -1;
}

API void fmfur_unload() { release(); }

// Loads a module and starts a subsong (-1: the first). The engine reads the file itself (a Furnace module or a DefleMask one, any version it knows,
// compressed or not); what it refuses is an error, and a module that was refused leaves no song.
static int load_impl(const uint8_t *data, uint32_t len, int32_t subsong) {
  release();
  if (len == 0 || len > SONG_MAX) return ERR_SIZE;
  if (!in_pool(data, len)) return ERR_ARG;
  if (subsong < -1 || subsong >= SUBSONGS_MAX) return ERR_ARG;
  const int kind = kind_of(data, len);
  if (kind < 0) return ERR_FORMAT;
  if (!engine_ready) {
    // the first load: the engine's start-up (it reads no file the page has) and a dummy audio backend, which starts no thread
    eng.preInit(true);
    eng.setAudio(DIV_AUDIO_DUMMY);
  }
  // the engine keeps the buffer it is given until the module is unloaded: a copy it owns (`load` deletes it)
  unsigned char *copy = new (std::nothrow) unsigned char[len];
  if (!copy) return ERR_NOMEM;
  memcpy(copy, data, len);
  if (!eng.load(copy, (size_t)len, kind == FMT_DMF ? "module.dmf" : "module.fur")) return ERR_FORMAT;
  if (!engine_ready) {
    if (!eng.init()) return ERR_STATE;
    engine_ready = true;
  }
  const int count = (int)eng.song.subsong.size();
  const int chosen = subsong < 0 ? 0 : subsong;
  if (count < 1 || chosen >= count) return ERR_ARG;
  if (chosen != 0) eng.changeSongP((size_t)chosen);
  track = chosen;
  track_count = count;
  chans = eng.song.chans;
  if (chans < 1) return ERR_FORMAT;
  if (chans > CHANS_MAX) chans = CHANS_MAX;
  format = kind;
  // the engine works the length out when a subsong is chosen by the GUI; here it is asked to, for the subsong playing
  eng.calcSongTimestamps();
  DivSubSong *sub = eng.song.subsong[chosen];
  const double seconds = sub->ts.totalTime.seconds + sub->ts.totalTime.micros / 1e6;
  length_known = sub->ts.totalTicks > 0 && seconds > 0.0;
  const double capped = fmin(seconds, MAX_PLAY_MS / 1000.0);
  end_frames = (uint64_t)(capped * SAMPLE_RATE);
  loopable = sub->ts.isLoopable;
  const double start = sub->ts.loopStartTime.seconds + sub->ts.loopStartTime.micros / 1e6;
  loop_frame = (uint64_t)(fmin(start, capped) * SAMPLE_RATE);
  text_line[0] = eng.song.name;
  text_line[1] = eng.song.author;
  text_line[2] = eng.song.category;
  text_line[3] = eng.song.systemName;
  text_line[4] = "";
  text_line[5] = "";
  text_line[6] = sub->name;
  text_line[7] = eng.song.notes.substr(0, TEXT_BYTES);
  eng.setLoops(loops_wanted);
  apply_mask();
  eng.play();
  have_song = true;
  return OK;
}

API int fmfur_load(const uint8_t *data, uint32_t len, int32_t subsong) {
  // a module the engine refuses is an exception in its code (an end of file, a bad index, no memory): none may leave the module as a WebAssembly exception
  try {
    return load_impl(data, len, subsong);
  } catch (const std::bad_alloc &) {
    release();
    return ERR_NOMEM;
  } catch (...) {
    release();
    return ERR_FORMAT;
  }
}

API void fmfur_set_mask(uint32_t lo, uint32_t hi) {
  mask_lo = lo;
  mask_hi = hi;
  try {
    if (have_song) apply_mask();
  } catch (...) {
  }
}

static int render_impl(int16_t *out, uint32_t frames) {
  if (!have_song) return ERR_STATE;
  static float left[1024], right[1024];
  uint32_t done = 0;
  while (done < frames) {
    const uint32_t n = frames - done < 1024 ? frames - done : 1024;
    float *outs[DIV_MAX_OUTPUTS] = {left, right};
    eng.nextBuf(NULL, outs, 0, 2, n);
    // Furnace counts its loops for the audio export only (getLoopsLeft is the export's): the song's place going back, to the start or to a 0Bxx loop point, is one
    int row = 0, order = 0;
    eng.getCurSongPos(row, order);
    if (prev_order >= 0 && (order < prev_order || (order == prev_order && row < prev_row)) && loops_done < LOOPS_MAX) loops_done++;
    prev_row = row;
    prev_order = order;
    if (out) {
      for (uint32_t i = 0; i < n; i++) {
        // libsndfile's own conversion of a float to 16 bits (what Furnace's WAV export makes): scaled by 32767, rounded to the nearest, clamped
        float l = left[i] * 32767.0f, r = right[i] * 32767.0f;
        if (!(l == l)) l = 0;
        if (!(r == r)) r = 0;
        long li = lrintf(l), ri = lrintf(r);
        out[(done + i) * 2] = (int16_t)(li > 32767 ? 32767 : li < -32768 ? -32768 : li);
        out[(done + i) * 2 + 1] = (int16_t)(ri > 32767 ? 32767 : ri < -32768 ? -32768 : ri);
      }
    }
    done += n;
  }
  frames_done += frames;
  for (int c = 0; c < chans && c < VOICE_MAX; c++) {
    DivChannelState *st = eng.getChanState(c);
    if (st && st->note >= 0 && st->volume > 0) sounded[c] = true;
  }
  return (int)frames;
}

static int render_frames(int16_t *out, uint32_t frames) {
  try {
    return render_impl(out, frames);
  } catch (...) {
    // the engine threw in the middle of a tick: its state is not one to go on with
    release();
    return ERR_STATE;
  }
}

API int fmfur_render(int16_t *out, uint32_t frames) {
  if (frames == 0 || frames > RENDER_MAX) return ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4)) return ERR_ARG;
  return render_frames(out, frames);
}

API int fmfur_skip(uint32_t frames) {
  if (frames == 0 || frames > SKIP_MAX) return ERR_ARG;
  return render_frames(nullptr, frames);
}

static int state_impl(uint32_t *out, uint32_t cap_words) {
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4)) return ERR_ARG;
  memset(out, 0, (size_t)STATE_WORDS * 4);
  if (!have_song) return ERR_STATE;
  const bool ended = !eng.isPlaying();
  out[H_VERSION] = API_VERSION;
  out[H_FLAGS] = FLAG_LOADED | (ended ? (FLAG_ENDED | FLAG_TRACK_ENDED) : 0);
  out[H_LOOP_CNT] = loops_done;
  out[H_FRAMES_LO] = (uint32_t)(frames_done & 0xffffffffu);
  out[H_FRAMES_HI] = (uint32_t)(frames_done >> 32);
  out[H_TRACK] = (uint32_t)track;
  out[H_TRACK_COUNT] = (uint32_t)track_count;
  const int voices = chans < VOICE_MAX ? chans : VOICE_MAX;
  out[H_VOICES] = (uint32_t)voices;
  out[H_FORMAT] = (uint32_t)format;
  out[H_MASK] = mask_lo;
  out[H_MASK_HI] = mask_hi;
  out[H_END_FRAMES] = (uint32_t)(end_frames > 0xfffffffeu ? 0xfffffffeu : end_frames);
  out[H_KNOWN] = length_known ? KNOWN_LENGTH : KNOWN_NONE;
  out[H_LOOPS] = (uint32_t)loops_wanted;
  for (int c = 0; c < voices; c++) {
    uint32_t *v = out + VOICE_OFF + VOICE_STRIDE * c;
    DivChannelState *st = eng.getChanState(c);
    const bool on = st && st->note >= 0 && st->volume > 0 && !((c < 32 ? mask_lo >> c : mask_hi >> (c - 32)) & 1);
    const int vmax = st && st->volMax > 0 ? st->volMax : 0x7f00;
    long level = on ? (long)(32768.0 * (double)st->volume / (double)vmax) : 0;
    if (level < 0) level = 0;
    if (level > 32768) level = 32768;
    v[V_LEVEL] = (uint32_t)level;
    v[V_NOTE] = on && st->note >= 60 ? (uint32_t)(st->note - 60) : 0xffffffffu;
    v[V_FLAGS] = (sounded[c] ? VF_SOUNDED : 0) | (st && st->note < 60 ? VF_NOKEY : 0);
    v[V_TONE] = st && st->lastIns >= 0 ? (uint32_t)st->lastIns : 0xffffffffu;
    v[V_VOLUME] = st && st->volume >= 0 ? (uint32_t)(st->volume >> 8) : 0xffffffffu;
    v[V_PITCH] = 0;
  }
  return OK;
}

API int fmfur_state(uint32_t *out, uint32_t cap_words) {
  try {
    return state_impl(out, cap_words);
  } catch (...) {
    return ERR_STATE;
  }
}

// The length of the track for `loops` loops, from the numbers of the module (no scan). out: result (0 loops, 1 ended, 2 budget), ticks, frames, loop frame.
API int fmfur_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  (void)max_ticks;
  if (!have_song) return ERR_STATE;
  if (loops == 0 || loops > LOOPS_MAX || !in_pool(out, 16)) return ERR_ARG;
  if (!length_known) {
    out[0] = 2; out[1] = 0; out[2] = 0; out[3] = 0xffffffffu;
    return OK;
  }
  uint64_t frames = end_frames;
  if (loopable) {
    const uint64_t body = end_frames > loop_frame ? end_frames - loop_frame : end_frames;
    frames = end_frames + (uint64_t)(loops - 1) * body;
  }
  const uint64_t cap = (uint64_t)MAX_PLAY_MS * SAMPLE_RATE / 1000;
  if (frames > cap) frames = cap;
  out[0] = loopable ? 0 : 1;
  out[1] = 0;
  out[2] = (uint32_t)frames;
  out[3] = loopable ? (uint32_t)loop_frame : 0xffffffffu;
  return OK;
}

API int fmfur_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!have_song) return ERR_STATE;
  if (!in_pool(out, cap)) return ERR_ARG;
  std::string s;
  if (line < TEXT_LINES) s = text_line[line];
  else if (line - TEXT_LINES < (uint32_t)chans && line - TEXT_LINES < VOICE_MAX) s = eng.getChannelName((int)(line - TEXT_LINES));
  else return -1;
  if (s.empty()) return -1;
  if (s.size() > cap) s.resize(cap);
  memcpy(out, s.data(), s.size());
  return (int)s.size();
}

API int fmfur_format() { return have_song ? format : FMT_NONE; }
API int fmfur_track() { return have_song ? track : -1; }
API int fmfur_track_count() { return have_song ? track_count : 0; }
