// The GME engine of the FM music viewer: Game_Music_Emu (libgme) behind a C API for the page's Worker
// (fm-music-viewer-f8-2026-11-15.md). One WASM for NSF, NSFE, HES, SPC, GBS, AY and SAP.
//
// What this file adds to libgme, and nothing else:
//   - the choice of the file's type by its header (gme_identify_header), and of a track, with a length that is OURS: GME's own
//     "play length" is a fade point; a song with a length of its own plays that, and one with none plays DEFAULT_PASS_MS for each of the
//     viewer's loops, never more than MAX_PLAY_MS
//   - the state the page draws: for each voice a level, a key and a flag; for a SPC the DSP's registers
//   - Voice_Buffer: a Multi_Buffer of one Blip_Buffer set for each voice, which mixes them the way Stereo_Buffer mixes its
//     three (the sound is libgme's own: the golden test compares it with libgme's stock path), and which is where a voice's
//     level and pitch come from (a classic emulator writes each voice to the buffers it is given)
//   - the limits of a hostile file: the sizes of a call, of the file and of the song's length
// The pool of buffers the page may point the module at is the PMD and FMP engines' (apps/fm-audio/common/fm98_common.c) in
// miniature: the module reads only the buffers fmgme_alloc gave out.
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "Blip_Buffer.h"
#include "Data_Reader.h"
#include "Gme_File.h"
#include "Multi_Buffer.h"
#include "Music_Emu.h"
#include "Spc_Emu.h"
#include "gme.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

// ---------------------------------------------------------------- results and limits (the numbers of fm98_common.h)

enum {
  OK = 0,
  ERR_STATE = -1,        // no song
  ERR_SIZE = -2,         // empty, or larger than the limit
  ERR_FORMAT = -3,       // not a file of the seven types, or libgme refused it
  ERR_NOMEM = -4,
  ERR_ARG = -5,          // a pointer outside the buffers of fmgme_alloc, or a number out of range
  ERR_UNSUPPORTED = -6,  // understood, and not played
  ERR_STALLED = -7,
};

enum {
  API_VERSION = 1,
  SAMPLE_RATE = 44100,
  POOL_SLOTS = 8,
  POOL_BUFFER_MAX = 4 * 1024 * 1024,
  POOL_TOTAL_MAX = 12 * 1024 * 1024,
  SONG_MAX = 4 * 1024 * 1024,
  RENDER_MAX = 8192,            // frames in one render call
  SKIP_MAX = 5 * SAMPLE_RATE,   // frames in one skip call
  VOICE_MAX = 32,
  TEXT_LINES = 16,              // lines 0..15 are the song's own text, 16 and on are the names of the voices
  MAX_PLAY_MS = 30 * 60 * 1000, // no song plays longer than this, whatever its header says
  FADE_MS = 3000,
  DEFAULT_PASS_MS = 75 * 1000,  // a song of unknown length: this many ms for each loop (two loops are libgme's own 150 s)
  LOOPS_MAX = 255,
  SPC_CHUNK = 512,              // frames: a SPC is rendered by this much so that its DSP is read several times in a block
};

// The types, in the order of the numbers `fmgme_format` answers.
enum { FMT_NONE = 0, FMT_NSF, FMT_NSFE, FMT_HES, FMT_SPC, FMT_GBS, FMT_AY, FMT_SAP };

// ---------------------------------------------------------------- the layout of the state (32-bit words)

enum {
  H_VERSION, H_FLAGS, H_LOOP_CNT, H_FRAMES_LO, H_FRAMES_HI, H_TRACK, H_TRACK_COUNT, H_VOICES, H_FORMAT, H_MASK,
  H_END_FRAMES, H_KNOWN, H_LOOPS,
  HEADER_WORDS = 16,

  VOICE_OFF = HEADER_WORDS,
  VOICE_STRIDE = 8,
  // per voice: level (0..32768 of the voice alone) note (semitones from C0; 0xffffffff none) flags (bit 0 has sounded,
  // bit 1 has no key: noise or a sample) tone (SPC: the sample number; 0xffffffff none) volume (SPC: 0..127; 0xffffffff none)
  // pitch (SPC: the 14-bit value; 0 none) envelope (SPC: ENVX) detail (not used)
  V_LEVEL = 0, V_NOTE, V_FLAGS, V_TONE, V_VOLUME, V_PITCH, V_ENV, V_DETAIL,

  SPC_OFF = VOICE_OFF + VOICE_STRIDE * VOICE_MAX,
  SPC_WORDS = 32,  // the 128 registers of the DSP, 4 to a word (little endian)

  STATE_WORDS = SPC_OFF + SPC_WORDS,
};
// flags (H_FLAGS)
enum { FLAG_LOADED = 1, FLAG_ENDED = 2, FLAG_TRACK_ENDED = 4 };
// H_KNOWN: how the length was found
enum { KNOWN_NONE = 0, KNOWN_LENGTH = 1 };
enum { VF_SOUNDED = 1, VF_NOKEY = 2 };

static_assert(STATE_WORDS == 16 + 256 + 32, "the layout of the state is part of the API (fmgme_layout)");

// ---------------------------------------------------------------- the buffers the page gets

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

// ---------------------------------------------------------------- the buffer of one Blip_Buffer set for each voice

// Where a classic emulator writes a voice is the channel_t it is given for the voice. A shared Stereo_Buffer would mix the
// voices as they are written; this one keeps each voice's own (three buffers: center, left, right) and mixes them in
// read_samples the way Stereo_Buffer::mix_stereo does, with the sums of the voices' integrators (before the shift to 16
// bits, so that the sum is what one shared buffer would hold). It also keeps what a voice made, for its level and pitch.
class Voice_Buffer : public Multi_Buffer {
 public:
  Voice_Buffer() : Multi_Buffer(2) {
    for (int v = 0; v < VOICE_MAX; v++) {
      chans[v].center = &bufs[v][0];
      chans[v].left = &bufs[v][1];
      chans[v].right = &bufs[v][2];
    }
    count = 0;
    reset_capture();
  }

  blargg_err_t set_channel_count(int n) override {
    if (n < 0 || n > VOICE_MAX) return "too many voices";
    count = n;
    channels_changed();
    return 0;
  }
  int channel_count() const { return count; }

  channel_t channel(int index, int) override {
    // an index outside the voices (a file cannot make one: the emulator's voice count is set_channel_count's) is the last voice
    if (index < 0 || index >= VOICE_MAX) index = VOICE_MAX - 1;
    return chans[index];
  }

  blargg_err_t set_sample_rate(long rate, int msec) override {
    for (int v = 0; v < VOICE_MAX; v++) {
      for (int b = 0; b < 3; b++) {
        blargg_err_t err = bufs[v][b].set_sample_rate(rate, msec);
        if (err) return err;
      }
    }
    return Multi_Buffer::set_sample_rate(bufs[0][0].sample_rate(), bufs[0][0].length());
  }
  void clock_rate(uint32_t rate) override {
    for (int v = 0; v < VOICE_MAX; v++)
      for (int b = 0; b < 3; b++) bufs[v][b].clock_rate(rate);
  }
  void bass_freq(int freq) override {
    for (int v = 0; v < VOICE_MAX; v++)
      for (int b = 0; b < 3; b++) bufs[v][b].bass_freq(freq);
  }
  void clear() override {
    for (int v = 0; v < VOICE_MAX; v++)
      for (int b = 0; b < 3; b++) bufs[v][b].clear();
  }
  void end_frame(blip_time_t t) override {
    for (int v = 0; v < VOICE_MAX; v++)
      for (int b = 0; b < 3; b++) {
        bufs[v][b].clear_modified();
        bufs[v][b].end_frame(t);
      }
  }
  long samples_avail() const override { return bufs[0][0].samples_avail() * 2; }

  long read_samples(blip_sample_t *out, long count_) override {
    long frames = (unsigned long)count_ / 2;
    const long avail = bufs[0][0].samples_avail();
    if (frames > avail) frames = avail;
    long done = 0;
    while (done < frames) {
      const int n = (int)(frames - done < CHUNK ? frames - done : CHUNK);
      int64_t sum[3][CHUNK];
      memset(sum, 0, sizeof(sum));
      for (int v = 0; v < count; v++) {
        int32_t one[3][CHUNK];
        for (int b = 0; b < 3; b++) {
          Blip_Buffer &buf = bufs[v][b];
          const int bass = buf.bass_shift_;
          const Blip_Buffer::buf_t_ *p = buf.buffer_;
          blip_long accum = buf.reader_accum_;
          for (int i = 0; i < n; i++) {
            sum[b][i] += accum;
            one[b][i] = (int32_t)(accum >> (blip_sample_bits - 16));
            accum += *p++ - (accum >> bass);
          }
          buf.reader_accum_ = accum;
          buf.remove_samples(n);
        }
        if (capture) {
          int peak = 0;
          int16_t *dst = captured[v];
          for (int i = 0; i < n; i++) {
            const int32_t l = one[0][i] + one[1][i], r = one[0][i] + one[2][i];
            const int32_t m = (l + r) / 2;
            const int a = abs(l) > abs(r) ? abs(l) : abs(r);
            if (a > peak) peak = a;
            if (cap_len + i < CAPTURE_MAX) dst[cap_len + i] = (int16_t)(m > 32767 ? 32767 : m < -32768 ? -32768 : m);
          }
          if (peak > peaks[v]) peaks[v] = peak > 32768 ? 32768 : peak;
        }
      }
      for (int i = 0; i < n; i++) {
        const int32_t c = (int32_t)(sum[0][i] >> (blip_sample_bits - 16));
        int32_t l = c + (int32_t)(sum[1][i] >> (blip_sample_bits - 16));
        int32_t r = c + (int32_t)(sum[2][i] >> (blip_sample_bits - 16));
        if ((int16_t)l != l) l = 0x7FFF - (l >> 24);
        if ((int16_t)r != r) r = 0x7FFF - (r >> 24);
        out[(done + i) * 2] = (blip_sample_t)l;
        out[(done + i) * 2 + 1] = (blip_sample_t)r;
      }
      if (capture && cap_len < CAPTURE_MAX) cap_len += (n < CAPTURE_MAX - cap_len ? n : CAPTURE_MAX - cap_len);
      done += n;
    }
    return done * 2;
  }

  // what a render call makes: the peak of each voice and the samples (mono) of the call
  enum { CHUNK = 512, CAPTURE_MAX = RENDER_MAX + 4096 };
  void reset_capture() {
    memset(peaks, 0, sizeof(peaks));
    cap_len = 0;
  }
  bool capture = true;
  int peaks[VOICE_MAX];
  int cap_len;
  int16_t captured[VOICE_MAX][CAPTURE_MAX];

 private:
  Blip_Buffer bufs[VOICE_MAX][3];
  channel_t chans[VOICE_MAX];
  int count;
};

// ---------------------------------------------------------------- the song

struct Song {
  Music_Emu *emu = nullptr;
  Voice_Buffer *vbuf = nullptr;
  gme_type_t type = nullptr;
  int format = FMT_NONE;
  int voices = 0;
  int track = 0;
  int track_count = 0;
  track_info_t info;
  uint64_t frames = 0;  // made or skipped since the track was started
  uint32_t loops = 2;
  uint32_t mask = 0;
  uint32_t known = KNOWN_NONE;
  uint32_t end_frames = 0;
  bool ended = false;
  uint32_t voice[VOICE_MAX][VOICE_STRIDE];
  uint8_t dsp[128];
};
Song g;
bool have_song = false;
// What the page set, kept across loads: a rewind loads the song again and the mask and the loop count stay.
uint32_t kept_mask = 0;
uint32_t kept_loops = 2;

uint32_t spc_dsp_reads;

void clear_voices() {
  memset(g.voice, 0, sizeof(g.voice));
  for (int v = 0; v < VOICE_MAX; v++) {
    g.voice[v][V_NOTE] = 0xffffffffu;
    g.voice[v][V_TONE] = 0xffffffffu;
    g.voice[v][V_VOLUME] = 0xffffffffu;
  }
  memset(g.dsp, 0, sizeof(g.dsp));
}

void release() {
  if (g.emu) delete g.emu;
  if (g.vbuf) delete g.vbuf;
  g.emu = nullptr;
  g.vbuf = nullptr;
  g.type = nullptr;
  g.format = FMT_NONE;
  have_song = false;
}

int format_of(gme_type_t type) {
  if (type == gme_nsf_type) return FMT_NSF;
  if (type == gme_nsfe_type) return FMT_NSFE;
  if (type == gme_hes_type) return FMT_HES;
  if (type == gme_spc_type) return FMT_SPC;
  if (type == gme_gbs_type) return FMT_GBS;
  if (type == gme_ay_type) return FMT_AY;
  if (type == gme_sap_type) return FMT_SAP;
  return FMT_NONE;
}

// The song's length in frames for the loop count `loops`, and how it was found. A song with a length of its own (an NSFE's time, a SPC's
// seconds, an AY's frames) plays that and the loop count does not change it; one with none plays DEFAULT_PASS_MS for each loop. (The
// seven formats name no loop of their own: libgme reads intro and loop lengths only from an .m3u playlist, which the viewer does not load.)
void work_out_length() {
  const long length = g.info.length;
  int64_t end_ms;
  if (length > 0) {
    end_ms = length;
    g.known = KNOWN_LENGTH;
  } else {
    end_ms = (int64_t)g.loops * DEFAULT_PASS_MS;
    g.known = KNOWN_NONE;
  }
  if (end_ms > MAX_PLAY_MS) end_ms = MAX_PLAY_MS;
  if (end_ms < 1000) end_ms = 1000;
  g.end_frames = (uint32_t)(end_ms * SAMPLE_RATE / 1000);
}

void apply_fade() {
  if (!g.emu) return;
  const int64_t end_ms = (int64_t)g.end_frames * 1000 / SAMPLE_RATE;
  int64_t fade = FADE_MS;
  if (fade > end_ms / 2) fade = end_ms / 2;
  g.emu->set_fade((long)(end_ms - fade), (long)fade);
}

bool is_keyless(const char *name) {
  if (!name) return false;
  // "Noise" and the sample channels have no key: NES "Noise" and "DMC", the others' noise
  for (const char *p = name; *p; p++) {
    if ((p[0] == 'N' || p[0] == 'n') && (p[1] == 'o' || p[1] == 'O') && (p[2] == 'i' || p[2] == 'I') && (p[3] == 's' || p[3] == 'S')) return true;
    if (p[0] == 'D' && p[1] == 'M' && p[2] == 'C') return true;
  }
  return false;
}

// The level and key of each voice from what the voices made in the call.
void analyse_voices() {
  const Voice_Buffer *vb = g.vbuf;
  if (!vb) return;
  const char **names = g.emu->voice_names();
  const int n = vb->cap_len < Voice_Buffer::CAPTURE_MAX ? vb->cap_len : Voice_Buffer::CAPTURE_MAX;
  for (int v = 0; v < g.voices && v < VOICE_MAX; v++) {
    uint32_t *w = g.voice[v];
    w[V_LEVEL] = (uint32_t)vb->peaks[v];
    if (vb->peaks[v] > 24) w[V_FLAGS] |= VF_SOUNDED;
    w[V_NOTE] = 0xffffffffu;
    if (names && is_keyless(names[v])) {
      w[V_FLAGS] |= VF_NOKEY;
      continue;
    }
    const int16_t *x = vb->captured[v];
    int mn = 32767, mx = -32768;
    for (int i = 0; i < n; i++) {
      if (x[i] < mn) mn = x[i];
      if (x[i] > mx) mx = x[i];
    }
    if (mx - mn < 48) continue;
    // the rising edges through the middle (with a margin: a square wave's edges ring)
    const int mid = (mx + mn) / 2, margin = (mx - mn) / 6;
    bool high = x[0] > mid + margin;
    int edges = 0, first = -1, last = -1;
    for (int i = 1; i < n; i++) {
      if (!high && x[i] > mid + margin) {
        high = true;
        edges++;
        if (first < 0) first = i;
        last = i;
      } else if (high && x[i] < mid - margin) {
        high = false;
      }
    }
    if (edges < 2 || last <= first) continue;
    const double period = (double)(last - first) / (double)(edges - 1);
    const double hz = (double)SAMPLE_RATE / period;
    if (!(hz >= 16.0 && hz <= 12000.0)) continue;
    int note = (int)floor(12.0 * log2(hz / 16.3516) + 0.5);
    if (note < 0) note = 0;
    if (note > 119) note = 119;
    w[V_NOTE] = (uint32_t)note;
  }
}

// A SPC's voices from the DSP's registers.
void read_spc(bool first_of_block) {
  Spc_Emu *spc = static_cast<Spc_Emu *>(g.emu);
  const Snes_Spc &apu = spc->snes_spc();
  const Spc_Dsp &dsp = apu.dsp_state();
  uint8_t regs[128];
  for (int i = 0; i < 128; i++) regs[i] = (uint8_t)dsp.read(i);
  memcpy(g.dsp, regs, sizeof(regs));
  spc_dsp_reads++;
  for (int v = 0; v < 8; v++) {
    uint32_t *w = g.voice[v];
    const uint8_t *r = &regs[v * 0x10];
    const int vol_l = (int8_t)r[0], vol_r = (int8_t)r[1];
    const uint32_t pitch = (uint32_t)r[2] | ((uint32_t)(r[3] & 0x3f) << 8);
    const int envx = r[8] & 0x7f;
    const int outx = abs((int8_t)r[9]);
    int vol = abs(vol_l) > abs(vol_r) ? abs(vol_l) : abs(vol_r);
    if (vol > 127) vol = 127;
    // the voice alone: its output (OUTX is 8 bits of a 16-bit sample) times its volume
    uint32_t level = (uint32_t)(outx << 8) * (uint32_t)vol / 128;
    if (first_of_block) w[V_LEVEL] = 0;
    if (level > w[V_LEVEL]) w[V_LEVEL] = level > 32768 ? 32768 : level;
    w[V_TONE] = r[4];
    w[V_VOLUME] = (uint32_t)vol;
    w[V_PITCH] = pitch;
    w[V_ENV] = (uint32_t)envx;
    if (envx > 0 && vol > 0) w[V_FLAGS] |= VF_SOUNDED;
    // not a key of the song: a SPC's pitch is a rate of a sample (0x1000 is the sample's own), shown as a key with 0x1000 as C4
    if (pitch > 0 && envx > 0) {
      int note = (int)floor(12.0 * log2((double)pitch / 4096.0) + 48.0 + 0.5);
      if (note < 0) note = 0;
      if (note > 119) note = 119;
      w[V_NOTE] = (uint32_t)note;
    } else {
      w[V_NOTE] = 0xffffffffu;
    }
  }
}

bool track_ended() { return g.emu && g.emu->track_ended(); }

void update_ended() {
  if (g.frames >= g.end_frames || track_ended()) g.ended = true;
}

}  // namespace

// ---------------------------------------------------------------- the API

API uint8_t *fmgme_alloc(uint32_t len) {
  if (!len || len > POOL_BUFFER_MAX) return 0;
  if (pool_total + len > POOL_TOTAL_MAX) return 0;
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (pool[i].ptr) continue;
    uint8_t *p = (uint8_t *)calloc(1, len);
    if (!p) return 0;
    pool[i].ptr = p;
    pool[i].len = len;
    pool_total += len;
    return p;
  }
  return 0;
}

API int fmgme_free(uint8_t *ptr) {
  for (int i = 0; i < POOL_SLOTS; i++) {
    if (pool[i].ptr && pool[i].ptr == ptr) {
      pool_total -= pool[i].len;
      free(pool[i].ptr);
      pool[i].ptr = 0;
      pool[i].len = 0;
      return OK;
    }
  }
  return ERR_ARG;
}

API int fmgme_version() { return API_VERSION; }
API int fmgme_sample_rate() { return SAMPLE_RATE; }

// The numbers the page needs, by index (the page's GME_LAYOUT_KEYS).
API int fmgme_layout(uint32_t index) {
  static const int values[] = {
      STATE_WORDS, HEADER_WORDS, VOICE_OFF, VOICE_STRIDE, VOICE_MAX, SPC_OFF, SPC_WORDS,
      RENDER_MAX, SKIP_MAX, SONG_MAX, POOL_BUFFER_MAX, TEXT_LINES, SAMPLE_RATE,
  };
  if (index >= sizeof(values) / sizeof(values[0])) return ERR_ARG;
  return values[index];
}

API void fmgme_unload() { release(); }

// Loads a song and starts a track (track < 0: the first). Returns the format (FMT_*) or a refusal. A load that fails leaves no song.
API int fmgme_load(const uint8_t *data, uint32_t len, int32_t track) {
  release();
  if (len < 4 || len > SONG_MAX) return ERR_SIZE;
  if (!in_pool(data, len)) return ERR_ARG;
  gme_type_t type = gme_identify_extension(gme_identify_header(data));
  const int format = type ? format_of(type) : FMT_NONE;
  if (format == FMT_NONE) return ERR_FORMAT;

  Music_Emu *emu = type->new_emu();
  if (!emu) return ERR_NOMEM;
  Voice_Buffer *vbuf = nullptr;
  // a classic emulator (AY GBS HES NSF NSFE SAP) writes its voices to a buffer it is given; a SPC has its own
  if (type->flags_ & 1) {
    vbuf = new (std::nothrow) Voice_Buffer;
    if (!vbuf) {
      delete emu;
      return ERR_NOMEM;
    }
    emu->set_buffer(vbuf);
  }
  if (emu->set_sample_rate(SAMPLE_RATE)) {
    delete emu;
    delete vbuf;
    return ERR_NOMEM;
  }
  g = Song();
  g.emu = emu;
  g.vbuf = vbuf;
  g.type = type;
  g.format = format;
  g.mask = kept_mask;
  g.loops = kept_loops;
  // the mask before the file: start_track plays up to two seconds of silence away, and the first sound it finds is already in libgme's buffer
  // when it returns, so a voice muted after the start would be heard for its first 2048 samples (post_load applies the mask libgme was given)
  emu->mute_voices((int)g.mask);
  Mem_File_Reader reader(data, (long)len);
  if (emu->load(reader)) {
    release();
    return ERR_FORMAT;
  }
  g.track_count = emu->track_count();
  if (g.track_count < 1) {
    release();
    return ERR_FORMAT;
  }
  int t = track < 0 ? 0 : track;
  if (t >= g.track_count) {
    release();
    return ERR_ARG;
  }
  g.track = t;
  g.voices = emu->voice_count();
  if (g.voices < 0) g.voices = 0;
  if (g.voices > VOICE_MAX) g.voices = VOICE_MAX;
  memset(&g.info, 0, sizeof(g.info));
  g.info.length = g.info.intro_length = g.info.loop_length = g.info.fade_length = g.info.repeat_count = -1;
  emu->track_info(&g.info, t);
  if (emu->start_track(t)) {
    // the track ended as it started (a song with no init, or an error of the file): there is nothing to play
    release();
    return ERR_UNSUPPORTED;
  }
  have_song = true;
  clear_voices();
  g.frames = 0;
  g.ended = false;
  work_out_length();
  apply_fade();
  return format;
}

API void fmgme_set_mask(uint32_t mask) {
  kept_mask = mask;
  g.mask = mask;
  if (have_song) g.emu->mute_voices((int)mask);
}

API int fmgme_render(int16_t *out, uint32_t frames) {
  if (!have_song) return ERR_STATE;
  if (frames == 0 || frames > RENDER_MAX) return ERR_ARG;
  if (!in_pool(out, (uint64_t)frames * 4) || ((uintptr_t)out & 1)) return ERR_ARG;
  if (g.vbuf) g.vbuf->reset_capture();
  if (g.format == FMT_SPC) {
    // by chunks: the DSP is read after each, and a block's meter is the highest of them
    uint32_t done = 0;
    bool first = true;
    while (done < frames) {
      const uint32_t n = frames - done < SPC_CHUNK ? frames - done : SPC_CHUNK;
      if (g.emu->play((long)n * 2, out + (size_t)done * 2)) return ERR_STALLED;
      read_spc(first);
      first = false;
      done += n;
    }
  } else {
    if (g.emu->play((long)frames * 2, out)) return ERR_STALLED;
    analyse_voices();
  }
  g.frames += frames;
  update_ended();
  return OK;
}

API int fmgme_skip(uint32_t frames) {
  if (!have_song) return ERR_STATE;
  if (frames == 0 || frames > SKIP_MAX) return ERR_ARG;
  if (g.emu->skip((long)frames * 2)) return ERR_STALLED;
  g.frames += frames;
  // what was last made says nothing of where the song is now
  for (int v = 0; v < VOICE_MAX; v++) {
    g.voice[v][V_LEVEL] = 0;
    g.voice[v][V_NOTE] = 0xffffffffu;
  }
  if (g.format == FMT_SPC) read_spc(true);
  update_ended();
  return OK;
}

API int fmgme_state(uint32_t *out, uint32_t cap_words) {
  if (!have_song) return ERR_STATE;
  if (cap_words < STATE_WORDS || !in_pool(out, (uint64_t)STATE_WORDS * 4) || ((uintptr_t)out & 3)) return ERR_ARG;
  memset(out, 0, STATE_WORDS * sizeof(uint32_t));
  // the passes the song has gone through (only a song of unknown length has them: DEFAULT_PASS_MS each); 255 when it is over (the session ends the
  // song at the loop count it asked for)
  uint32_t loop_cnt = 0;
  if (g.known == KNOWN_NONE && g.end_frames > 0) loop_cnt = (uint32_t)(g.frames * g.loops / g.end_frames);
  if (loop_cnt >= g.loops) loop_cnt = g.loops - 1;
  if (g.ended) loop_cnt = 255;
  out[H_VERSION] = API_VERSION;
  out[H_FLAGS] = FLAG_LOADED | (g.ended ? FLAG_ENDED : 0) | (track_ended() ? FLAG_TRACK_ENDED : 0);
  out[H_LOOP_CNT] = loop_cnt;
  out[H_FRAMES_LO] = (uint32_t)g.frames;
  out[H_FRAMES_HI] = (uint32_t)(g.frames >> 32);
  out[H_TRACK] = (uint32_t)g.track;
  out[H_TRACK_COUNT] = (uint32_t)g.track_count;
  out[H_VOICES] = (uint32_t)g.voices;
  out[H_FORMAT] = (uint32_t)g.format;
  out[H_MASK] = g.mask;
  out[H_END_FRAMES] = g.end_frames;
  out[H_KNOWN] = g.known;
  out[H_LOOPS] = g.loops;
  for (int v = 0; v < VOICE_MAX; v++)
    for (int k = 0; k < VOICE_STRIDE; k++) out[VOICE_OFF + v * VOICE_STRIDE + k] = g.voice[v][k];
  for (int i = 0; i < 128; i++) out[SPC_OFF + i / 4] |= (uint32_t)g.dsp[i] << (8 * (i % 4));
  return OK;
}

// The song's length for a loop count: out[0] 1 = it ends at its length, 2 = its length is not known (a pass of DEFAULT_PASS_MS for each
// loop; 0 is the PMD engines' "ended after the loops", which no GME format has); out[1] 0; out[2] frames; out[3] 0xffffffff (no loop point).
// (The page's FmMeasure. maxTicks is the PMD engines' bound on a scan: there is no scan here, a length is worked out from the header's numbers.)
API int fmgme_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  if (!have_song) return ERR_STATE;
  if (loops < 1 || loops > LOOPS_MAX || max_ticks == 0) return ERR_ARG;
  if (!in_pool(out, 16) || ((uintptr_t)out & 3)) return ERR_ARG;
  g.loops = loops;
  kept_loops = loops;
  work_out_length();
  apply_fade();
  update_ended();
  out[0] = g.known == KNOWN_LENGTH ? 1 : 2;
  out[1] = 0;
  out[2] = g.end_frames;
  out[3] = 0xffffffffu;
  return OK;
}

// Text line `line` of the song: 0 song, 1 author, 2 game, 3 system, 4 copyright, 5 dumper, 6 comment, 7 the format's name; 16 and on the
// names of the voices. Returns the length (without a terminator) or -1 when there is no such line.
API int fmgme_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!have_song) return ERR_STATE;
  if (cap == 0 || !in_pool(out, cap)) return ERR_ARG;
  const char *s = nullptr;
  size_t max = 256;
  switch (line) {
    case 0: s = g.info.song; break;
    case 1: s = g.info.author; break;
    case 2: s = g.info.game; break;
    case 3: s = g.info.system; break;
    case 4: s = g.info.copyright; break;
    case 5: s = g.info.dumper; break;
    case 6: s = g.info.comment; break;
    case 7: {
      static const char *const names[] = {"", "NSF", "NSFE", "HES", "SPC", "GBS", "AY", "SAP"};
      s = names[g.format];
      max = 8;
      break;
    }
    default:
      if (line >= (uint32_t)TEXT_LINES && line < (uint32_t)TEXT_LINES + (uint32_t)g.voices) {
        const char **names = g.emu->voice_names();
        if (names) s = names[line - TEXT_LINES];
        max = 64;
      }
  }
  if (!s || !*s) return -1;
  size_t n = 0;
  while (n < max && s[n]) n++;
  if (n > cap) n = cap;
  memcpy(out, s, n);
  return (int)n;
}

// The live 64 KiB of RAM of a SPC (the file's RAM as the SPC700 has left it). `out` is a buffer of 65536 bytes.
API int fmgme_spc_ram(uint8_t *out, uint32_t cap) {
  if (!have_song) return ERR_STATE;
  if (g.format != FMT_SPC) return ERR_UNSUPPORTED;
  if (cap < 0x10000 || !in_pool(out, 0x10000)) return ERR_ARG;
  Spc_Emu *spc = static_cast<Spc_Emu *>(g.emu);
  memcpy(out, spc->snes_spc_mut().smp_ram(), 0x10000);
  return OK;
}

API int fmgme_format() { return have_song ? g.format : FMT_NONE; }
API int fmgme_track() { return have_song ? g.track : -1; }
API int fmgme_track_count() { return have_song ? g.track_count : 0; }
