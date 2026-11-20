// The register-log engine of the FM music viewer: VGM, VGZ, S98, GYM and DRO behind a C API for the page's Worker
// (fm-music-viewer-f5-2026-11-20.md). The files are logs of what a sound driver wrote to its chips; this module reads them (song.cpp),
// runs the chips (chips.cpp: ymfm's FM chips and two PSGs written for this engine) and makes the sound. The player is ours: nothing of
// libvgm is used.
//
// The limits of a hostile file are in song.h (what a file may be, unpack to, hold) and here (what one call may do). The buffers the page
// may point the module at are the pool of fmvgm_alloc, as the other engines have: the module reads only inside them.
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "chips.h"
#include "song.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

using namespace vgm;

namespace {

enum {
  API_VERSION = 1,
  POOL_SLOTS = 8,
  POOL_BUFFER_MAX = 16 * 1024 * 1024,
  POOL_TOTAL_MAX = 24 * 1024 * 1024,
  RENDER_MAX = 8192,
  SKIP_MAX = 5 * SAMPLE_RATE,
  VOICE_MAX = 64,
  TAIL_FRAMES = SAMPLE_RATE,        // the sound that is left when the log ends (a release) plays on for this long
  LOOPS_MAX = 255,
  FM_RATE_BUDGET = 1000000,         // the sum of the native rates of the FM chips: more is a song that costs more than it is worth
  STREAMS = 8,                      // DAC streams that run at once
  STREAM_RATE_MAX = 192000,
  RHYTHM_SIZE = 8192,
};

// The layout of the state words (the page reads them by fmvgm_layout)
enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_FRAMES_LO, H_FRAMES_HI, H_FORMAT, H_MASK_LO, H_MASK_HI, H_VOICES, H_CHIPS, H_TOTAL, H_LOOPS,
  HEADER_WORDS = 16,
  VOICE_OFF = HEADER_WORDS,
  VOICE_STRIDE = 8,
  // per voice: level (0..32768) note (semitones from C0; 0xffffffff none) flags (bit 0 has sounded, bit 1 has no note) chip (the ChipType)
  // instance (0 or 1) channel (the number in its chip) tone (the YM2413's instrument; 0xffffffff none) reserved
  V_LEVEL = 0, V_NOTE, V_FLAGS, V_CHIP, V_INST, V_CH, V_TONE, V_RESERVED,
  STATE_WORDS = VOICE_OFF + VOICE_STRIDE * VOICE_MAX,
};
enum { FLAG_LOADED = 1, FLAG_ENDED = 2 };
enum { VF_SOUNDED = 1, VF_NOKEY = 2 };

static_assert(STATE_WORDS == 16 + 512, "the layout of the state is part of the API (fmvgm_layout)");

// ---------------------------------------------------------------- the buffers the page gets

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

// ---------------------------------------------------------------- the state of the player

struct Stream {
  int chip = -1;        // the index of the YM2612 it writes to, or -1: not set up
  uint8_t port = 0, reg = 0;
  uint32_t step = 1, base = 0, rate = 0;
  bool active = false, loop = false, reverse = false;
  uint32_t first = 0;   // the position the stream starts at (for a loop)
  uint32_t pos = 0, remaining = 0, count = 0;
  uint64_t acc = 0;
};

uint8_t g_rhythm[RHYTHM_SIZE];
bool g_rhythm_set;
Song g_song;
ChipBase *g_chips[CHIPS_MAX];
int g_nchips;
Cursor g_cur;
bool g_loaded;
uint64_t g_mask;       // survives loads: the page's mute buttons
uint32_t g_loops = 2;  // as asked by fmvgm_measure; survives loads
uint32_t g_eff_loops = 2;

// where each voice is: (chip index, voice in the chip)
struct VoiceRef {
  int8_t chip;
  uint8_t idx;
};
VoiceRef g_voices[VOICE_MAX];
int g_nvoices;
int8_t g_base_of_chip[CHIPS_MAX];
float g_smooth[VOICE_MAX];
bool g_sounded[VOICE_MAX];
char g_names[VOICE_MAX][24];

uint32_t g_wait_left;
bool g_in_tail, g_finished, g_stalled;
uint32_t g_tail_left;
uint32_t g_loop_cnt;      // the times the stream came back to its loop point
uint64_t g_frames;        // the frames made or skipped since the start
uint32_t g_gain_q16 = 0x10000;
Stream g_streams[256];
int g_active_streams;

int effective_loops(uint32_t loops) {
  int64_t eff = (int64_t)loops * (g_song.loop_modifier ? g_song.loop_modifier : 16) / 16 - g_song.loop_base;
  if (eff < 1) eff = 1;
  if (eff > LOOPS_MAX) eff = LOOPS_MAX;
  return (int)eff;
}

void destroy_chips() {
  for (int i = 0; i < CHIPS_MAX; i++) {
    delete g_chips[i];
    g_chips[i] = nullptr;
  }
  g_nchips = 0;
  g_nvoices = 0;
}

void unload() {
  destroy_chips();
  g_song.clear();
  g_loaded = false;
  g_finished = true;
}

void apply_mask() {
  for (int c = 0; c < g_nchips; c++) {
    const int base = g_base_of_chip[c];
    uint32_t local = 0;
    if (base >= 0) {
      const int n = g_chips[c]->voice_count();
      for (int i = 0; i < n && base + i < VOICE_MAX; i++)
        if (g_mask & (1ull << (base + i))) local |= 1u << i;
    }
    g_chips[c]->set_silenced(local);
  }
}

void build_voices() {
  g_nvoices = 0;
  // the chips in the order of their types (the FM chips first), the second of a type after the first
  int order[CHIPS_MAX];
  int n = 0;
  for (int t = 0; t < T_COUNT; t++)
    for (int inst = 0; inst < 2; inst++) {
      const int c = g_song.chip_of[t][inst];
      if (c >= 0 && g_chips[c]) order[n++] = c;
    }
  for (int c = 0; c < CHIPS_MAX; c++) g_base_of_chip[c] = -1;
  for (int k = 0; k < n; k++) {
    const int c = order[k];
    const int count = g_chips[c]->voice_count();
    if (g_nvoices + count > VOICE_MAX) continue;
    g_base_of_chip[c] = (int8_t)g_nvoices;
    for (int i = 0; i < count; i++) {
      g_voices[g_nvoices] = {(int8_t)c, (uint8_t)i};
      g_nvoices++;
    }
  }
}

void names_of_voices() {
  for (int v = 0; v < g_nvoices; v++) {
    const ChipBase *chip = g_chips[g_voices[v].chip];
    char local[16];
    chip->voice_name(g_voices[v].idx, local);
    const char *cn = chip_name(chip->type);
    int k = 0;
    while (*cn && k < 8) g_names[v][k++] = *cn++;
    if (chip->inst) {
      g_names[v][k++] = '#';
      g_names[v][k++] = '2';
    }
    g_names[v][k++] = ' ';
    for (int i = 0; local[i] && k < 23; i++) g_names[v][k++] = local[i];
    g_names[v][k] = 0;
  }
}

void begin_play() {
  g_cur.start(&g_song);
  g_wait_left = 0;
  g_in_tail = g_finished = g_stalled = false;
  g_tail_left = 0;
  g_loop_cnt = 0;
  g_frames = 0;
  for (int i = 0; i < 256; i++) g_streams[i] = Stream();
  g_active_streams = 0;
  for (int i = 0; i < VOICE_MAX; i++) {
    g_smooth[i] = 0;
    g_sounded[i] = false;
  }
  g_eff_loops = (uint32_t)effective_loops(g_loops);
}

int make_chips() {
  g_song.rhythm_rom = g_rhythm_set ? g_rhythm : nullptr;
  g_song.rhythm_len = RHYTHM_SIZE;
  uint64_t budget = 0;
  for (int i = 0; i < g_song.nchips; i++) {
    const int t = g_song.chips[i].type;
    if (t != T_SN76489 && t != T_AY8910) budget += chip_rate(t, g_song.chips[i].clock);
  }
  // a file whose chips are none that is played has nothing to play (the page says the file is understood and not played)
  if (g_song.nchips == 0 || budget > FM_RATE_BUDGET) return ERR_UNSUPPORTED;
  for (int i = 0; i < g_song.nchips; i++) {
    g_chips[i] = make_chip(g_song.chips[i], g_song);
    if (!g_chips[i]) {
      destroy_chips();
      return ERR_NOMEM;
    }
    g_nchips = i + 1;
  }
  build_voices();
  names_of_voices();
  apply_mask();
  // the volume modifier of the header: 2^(v/32), from 0.25 to 64
  int vm = g_song.volume_modifier;
  if (vm == -63) vm = -64;
  g_gain_q16 = (uint32_t)(65536.0 * exp2((double)vm / 32.0));
  return OK;
}

// ---------------------------------------------------------------- the DAC streams (the YM2612's)

void stream_start(Stream &s, uint32_t start, uint32_t count, bool loop, bool reverse) {
  s.first = start;
  s.pos = start;
  s.count = count;
  s.remaining = count;
  s.loop = loop;
  s.reverse = reverse;
  s.acc = 0;
  const bool was = s.active;
  s.active = s.chip >= 0 && count > 0 && (was || g_active_streams < (int)STREAMS);
  if (s.active && !was) g_active_streams++;
  if (!s.active && was) g_active_streams--;
}

void stream_stop(Stream &s) {
  if (s.active) g_active_streams--;
  s.active = false;
}

void do_stream(const Op &op) {
  const uint32_t id = op.a[0] & 0xff;
  Stream &s = g_streams[id];
  switch (op.sub) {
    case 0x90: {  // ss tt pp cc
      stream_stop(s);
      const unsigned tt = op.a[1];
      s.chip = -1;
      if ((tt & 0x7f) == 2) s.chip = g_song.chip_of[T_YM2612][(tt >> 7) & 1];
      s.port = (uint8_t)op.a[2];
      s.reg = (uint8_t)op.a[3];
      break;
    }
    case 0x91:  // ss dd ll bb: only the bank 0 (type 0 blocks) is read
      s.step = op.a[2] ? op.a[2] : 1;
      s.base = op.a[3];
      if (op.a[1] != 0) s.chip = -1;
      break;
    case 0x92:
      s.rate = op.a[1] > STREAM_RATE_MAX ? STREAM_RATE_MAX : op.a[1];
      break;
    case 0x93: {  // ss aa mm ll
      const uint32_t mode = op.a[2];
      uint32_t at = op.a[1];
      const bool reverse = (mode & 0x10) != 0, loop = (mode & 0x80) != 0;
      if (at == 0xffffffffu) at = s.pos;
      else at = at + s.base;
      uint64_t count;
      switch (mode & 3) {
        case 0: s.pos = at; return;
        case 1: count = op.a[3]; break;
        case 2: count = (uint64_t)op.a[3] * s.rate / 1000; break;
        default: count = at < g_song.bank_len ? (g_song.bank_len - at + s.step - 1) / s.step : 0; break;
      }
      if (count > 0xffffffffull) count = 0xffffffffull;
      stream_start(s, at, (uint32_t)count, loop, reverse);
      break;
    }
    case 0x94:
      if (id == 0xff) {
        for (int i = 0; i < 256; i++) stream_stop(g_streams[i]);
      } else {
        stream_stop(s);
      }
      break;
    case 0x95: {  // ss bb ff: a data block, by number
      const uint32_t block = op.a[1];
      if (block >= (uint32_t)g_song.nblocks) break;
      const Block &b = g_song.blocks[block];
      const uint32_t step = s.step ? s.step : 1;
      stream_start(s, b.start, (b.len + step - 1) / step, (op.a[2] & 1) != 0, (op.a[2] & 0x10) != 0);
      break;
    }
    default: break;
  }
}

void streams_tick() {
  for (int i = 0; i < 256 && g_active_streams > 0; i++) {
    Stream &s = g_streams[i];
    if (!s.active) continue;
    s.acc += s.rate;
    while (s.acc >= SAMPLE_RATE && s.active) {
      s.acc -= SAMPLE_RATE;
      if (s.pos >= g_song.bank_len) {
        stream_stop(s);
        break;
      }
      if (g_chips[s.chip]) g_chips[s.chip]->write(s.port, s.reg, g_song.bank[s.pos]);
      if (s.reverse) {
        if (s.pos < s.step) s.pos = g_song.bank_len;  // past the start: the next read stops the stream
        else s.pos -= s.step;
      } else {
        const uint64_t next = (uint64_t)s.pos + s.step;
        s.pos = next > 0xffffffffull ? g_song.bank_len : (uint32_t)next;
      }
      if (s.remaining > 0 && --s.remaining == 0) {
        if (s.loop) {
          s.pos = s.first;
          s.remaining = s.count;
        } else {
          stream_stop(s);
        }
      }
    }
  }
}

// ---------------------------------------------------------------- the player

void begin_tail() {
  g_in_tail = true;
  g_tail_left = TAIL_FRAMES;
}

// Runs the stream's operations until a wait that takes time, or the end. False: the song has ended (the tail has begun).
bool fetch_wait() {
  uint32_t instant = 0;
  for (;;) {
    if (g_frames >= (uint64_t)LENGTH_MAX) {
      begin_tail();
      return false;
    }
    const Op op = g_cur.next();
    switch (op.kind) {
      case OP_WAIT:
        if (op.n > 0) {
          g_wait_left = op.n;
          return true;
        }
        break;
      case OP_WRITE:
        if (op.chip < g_nchips && g_chips[op.chip]) g_chips[op.chip]->write(op.port, op.reg, op.val);
        break;
      case OP_STREAM:
        do_stream(op);
        break;
      case OP_END:
        if (g_song.has_loop) {
          g_loop_cnt++;
          if (g_loop_cnt >= g_eff_loops) {
            begin_tail();
            return false;
          }
          g_cur.jump_loop();
        } else {
          begin_tail();
          return false;
        }
        break;
      default: break;
    }
    if (++instant > INSTANT_OPS_MAX) {
      g_stalled = true;
      begin_tail();
      return false;
    }
  }
}

uint32_t reported_loops() {
  // what the session compares with the loops it asked for: it stops the song when this reaches them, so the last loop is not reported until
  // the tail is done (the session's loops, not the effective ones: the header's loop base and modifier change how many loops there are)
  if (g_finished) return g_loops;
  const uint32_t cap = g_loops > 0 ? g_loops - 1 : 0;
  return g_loop_cnt < cap ? g_loop_cnt : cap;
}

void run(int16_t *out, uint32_t frames) {
  for (uint32_t f = 0; f < frames; f++) {
    if (g_finished) {
      if (out) {
        out[2 * f] = 0;
        out[2 * f + 1] = 0;
      }
      g_frames++;
      continue;
    }
    if (!g_in_tail && g_wait_left == 0) fetch_wait();
    if (g_active_streams > 0 && !g_in_tail) streams_tick();
    int32_t l = 0, r = 0;
    for (int c = 0; c < g_nchips; c++) g_chips[c]->render1(&l, &r);
    if (out) {
      int64_t a = ((int64_t)l * g_gain_q16) >> 16, b = ((int64_t)r * g_gain_q16) >> 16;
      if (a > 32767) a = 32767;
      if (a < -32768) a = -32768;
      if (b > 32767) b = 32767;
      if (b < -32768) b = -32768;
      out[2 * f] = (int16_t)a;
      out[2 * f + 1] = (int16_t)b;
    }
    if (g_in_tail) {
      if (--g_tail_left == 0) g_finished = true;
    } else if (g_wait_left > 0) {
      g_wait_left--;
    }
    g_frames++;
  }
  // the voices as of now
  const double decay = exp2(-(double)frames / (0.1 * SAMPLE_RATE));
  for (int v = 0; v < g_nvoices; v++) {
    VoiceInfo info;
    g_chips[g_voices[v].chip]->voice(g_voices[v].idx, &info);
    const float target = info.key ? (float)info.level : 0.0f;
    g_smooth[v] = target > g_smooth[v] * (float)decay ? target : g_smooth[v] * (float)decay;
    if (info.key) g_sounded[v] = true;
  }
  for (int c = 0; c < g_nchips; c++) g_chips[c]->decay(frames);
}

}  // namespace

// ---------------------------------------------------------------- the API

API int fmvgm_api_version(void) { return API_VERSION; }
API int fmvgm_sample_rate(void) { return SAMPLE_RATE; }

API uint8_t *fmvgm_alloc(uint32_t len) {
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

API int fmvgm_free(uint8_t *p) {
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (pool[i].ptr == p && p) {
      pool_total -= pool[i].len;
      free(p);
      pool[i].ptr = nullptr;
      pool[i].len = 0;
      return OK;
    }
  }
  return ERR_ARG;
}

API int fmvgm_layout(int i) {
  switch (i) {
    case 0: return STATE_WORDS;
    case 1: return HEADER_WORDS;
    case 2: return VOICE_OFF;
    case 3: return VOICE_STRIDE;
    case 4: return VOICE_MAX;
    case 5: return RENDER_MAX;
    case 6: return SKIP_MAX;
    case 7: return SONG_MAX;
    case 8: return POOL_BUFFER_MAX;
    case 9: return TEXT_LINES;
    case 10: return SAMPLE_RATE;
    default: return -1;
  }
}

API uint8_t *fmvgm_rhythm_ptr(void) { return g_rhythm; }
API int fmvgm_rhythm_size(void) { return RHYTHM_SIZE; }
// The rhythm image in the buffer above is used by the YM2608 of the songs loaded after this (nonzero), or the rhythm is silent (0).
API void fmvgm_set_rhythm(int present) { g_rhythm_set = present != 0; }

API void fmvgm_unload(void) { unload(); }

API int fmvgm_load(const uint8_t *song, uint32_t len, int track) {
  (void)track;  // one song in a file
  unload();
  if (len == 0 || len > SONG_MAX) return ERR_SIZE;
  if (!in_pool(song, len)) return ERR_ARG;
  int r = g_song.load(song, len);
  if (r == OK) r = make_chips();
  if (r != OK) {
    unload();
    return r;
  }
  g_loaded = true;
  begin_play();
  return OK;
}

API void fmvgm_set_mask(uint32_t lo, uint32_t hi) {
  g_mask = ((uint64_t)hi << 32) | lo;
  if (g_loaded) apply_mask();
}

API int fmvgm_render(int16_t *out, uint32_t frames) {
  if (!g_loaded) return ERR_STATE;
  if (frames == 0 || frames > RENDER_MAX) return ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4)) return ERR_ARG;
  run(out, frames);
  return g_stalled ? ERR_STALLED : (int)frames;
}

API int fmvgm_skip(uint32_t frames) {
  if (!g_loaded) return ERR_STATE;
  if (frames == 0 || frames > SKIP_MAX) return ERR_ARG;
  run(nullptr, frames);
  return g_stalled ? ERR_STALLED : OK;
}

API int fmvgm_state(uint32_t *out, uint32_t cap_words) {
  if (!g_loaded) return ERR_STATE;
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4)) return ERR_ARG;
  memset(out, 0, STATE_WORDS * 4);
  out[H_VERSION] = API_VERSION;
  out[H_FLAGS] = FLAG_LOADED | (g_finished ? FLAG_ENDED : 0);
  out[H_LOOP_CNT] = reported_loops();
  out[H_FRAMES_LO] = (uint32_t)g_frames;
  out[H_FRAMES_HI] = (uint32_t)(g_frames >> 32);
  out[H_FORMAT] = g_song.fmt;
  out[H_MASK_LO] = (uint32_t)g_mask;
  out[H_MASK_HI] = (uint32_t)(g_mask >> 32);
  out[H_VOICES] = (uint32_t)g_nvoices;
  out[H_CHIPS] = (uint32_t)g_nchips;
  out[H_TOTAL] = g_song.total_frames;
  out[H_LOOPS] = g_eff_loops;
  for (int v = 0; v < g_nvoices; v++) {
    VoiceInfo info;
    const ChipBase *chip = g_chips[g_voices[v].chip];
    chip->voice(g_voices[v].idx, &info);
    uint32_t *w = out + VOICE_OFF + VOICE_STRIDE * v;
    int level = (int)g_smooth[v];
    if (level > 32768) level = 32768;
    w[V_LEVEL] = (uint32_t)level;
    w[V_NOTE] = info.note < 0 ? 0xffffffffu : (uint32_t)info.note;
    w[V_FLAGS] = (g_sounded[v] ? VF_SOUNDED : 0) | (info.no_key ? VF_NOKEY : 0);
    w[V_CHIP] = chip->type;
    w[V_INST] = chip->inst;
    w[V_CH] = g_voices[v].idx;
    w[V_TONE] = info.tone < 0 ? 0xffffffffu : (uint32_t)info.tone;
  }
  return OK;
}

// out4: result (0 the loops were reached, 1 the song ends, 2 gave up), 0, frames (to the end of the last tail), the frame of the loop point (0xffffffff: none)
API int fmvgm_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out4) {
  (void)max_ticks;  // the length is worked out from the scan; there is nothing to give up
  if (!g_loaded) return ERR_STATE;
  if (loops == 0 || loops > LOOPS_MAX) return ERR_ARG;
  if (!in_pool(out4, 16)) return ERR_ARG;
  g_loops = loops;
  g_eff_loops = (uint32_t)effective_loops(loops);
  uint64_t frames;
  if (g_song.has_loop) {
    frames = (uint64_t)g_song.loop_frame + (uint64_t)g_eff_loops * g_song.loop_frames;
  } else {
    frames = g_song.total_frames;
  }
  if (frames > (uint64_t)LENGTH_MAX) frames = LENGTH_MAX;
  frames += TAIL_FRAMES;
  out4[0] = g_song.has_loop ? 0 : 1;
  out4[1] = 0;
  out4[2] = (uint32_t)frames;
  out4[3] = g_song.has_loop ? g_song.loop_frame : 0xffffffffu;
  return OK;
}

// The song's text: lines 0..15 are the song's (song.h TextLine); from 16 on, the name of each voice. Returns the bytes written (at most cap), or -1 for no line.
API int fmvgm_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!g_loaded) return ERR_STATE;
  if (!in_pool(out, cap)) return ERR_ARG;
  const uint8_t *src;
  uint32_t n;
  if (line < (uint32_t)TEXT_LINES) {
    src = g_song.text[line];
    n = g_song.text_len[line];
  } else if (line - TEXT_LINES < (uint32_t)g_nvoices) {
    src = (const uint8_t *)g_names[line - TEXT_LINES];
    n = (uint32_t)strlen(g_names[line - TEXT_LINES]);
  } else {
    return -1;
  }
  if (n == 0) return -1;
  if (n > cap) n = cap;
  memcpy(out, src, n);
  return (int)n;
}

API int fmvgm_track_count(void) { return 1; }
API int fmvgm_track(void) { return 0; }
