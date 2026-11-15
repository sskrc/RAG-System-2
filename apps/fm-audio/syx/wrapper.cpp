// The SysEx voice engine of the FM music viewer (fm-music-viewer-f14a-2026-11-15.md): a voice of a `.syx` file played from a keyboard.
//
// There is no song in a `.syx`: it holds voices, and the page gives notes (note on, note off). Two synthesizers are here, one of
// which the page starts (fm98_syx_start), because the page makes one audio context at one sample rate for a Worker:
//
//   kind 0  DX7: six operators, msfa (Google's DX7 engine, Apache-2.0: the modules dx7note, env, fm_core, fm_op_kernel, freqlut,
//           lfo, pitchenv, sin, exp2 and patch of the pinned commit, with patches/msfa-safety.patch). 44100 Hz: msfa's envelopes
//           move a fixed number of steps for each block of 64 samples, which is the DX7's time at that rate.
//   kind 1  DX21 / TX81Z / DX11: four operators, ymfm's OPZ (YM2414, BSD-3-Clause) at the chip's own rate for a 3.579545 MHz clock.
//
// A voice is given as the 128 bytes the bulk dump holds (what a SysEx file has), and is checked here, whatever the page already did:
// the module is the one that would break on a number out of range (a table index, a negative shift). Nothing here allocates after
// the module has started (the notes and the chip are static), so no call fails for want of memory.
//
// Every call answers 0 or a positive number, or one of the negative codes below (the same numbers as the other engines'). The audio
// of one call is at most FM98_SYX_RENDER_MAX frames.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <new>

#include "synth.h"
#include "controllers.h"
#include "freqlut.h"
#include "sin.h"
#include "exp2.h"
#include "pitchenv.h"
#include "lfo.h"
#include "patch.h"
#include "dx7note.h"

#include "ymfm_opz.h"

namespace {

enum { ERR_STATE = -1, ERR_SIZE = -2, ERR_FORMAT = -3, ERR_NOMEM = -4, ERR_ARG = -5 };

constexpr int kRenderMax = 4096;
constexpr int kAllocMax = 1 << 20;
constexpr int kAllocSlots = 16;
constexpr int kVoiceBytes = 128;
constexpr int kStateWords = 8;
constexpr int kDx7Rate = 44100;
constexpr uint32_t kOpzClock = 3579545;

enum Kind { kNone = -1, kDx7 = 0, kOpz = 1 };

void* allocs[kAllocSlots];

// The words the page reads (stateLayout in syxCore.ts): [0] the loop count (a keyboard has none: always 0), [1..4] the keys held (bit n
// of the 128 notes), [5] how many keys are held, [6] and [7] the peak of the left and the right since the last read.
struct Shared {
  Kind kind = kNone;
  bool have_voice = false;
  uint32_t held[4] = {0, 0, 0, 0};
  uint32_t peak[2] = {0, 0};
  int transpose = 24;  // the voice's own (24 is none): both synthesizers play a note at its place plus this
  void note_down(int n, bool down) {
    uint32_t bit = 1u << (n & 31);
    if (down) held[n >> 5] |= bit; else held[n >> 5] &= ~bit;
  }
  int held_count() const {
    int c = 0;
    for (uint32_t w : held) c += __builtin_popcount(w);
    return c;
  }
  void clear() {
    memset(held, 0, sizeof(held));
    peak[0] = peak[1] = 0;
  }
  void see(int16_t l, int16_t r) {
    uint32_t a = l < 0 ? 0u - static_cast<uint32_t>(static_cast<int32_t>(l)) : static_cast<uint32_t>(l);
    uint32_t b = r < 0 ? 0u - static_cast<uint32_t>(static_cast<int32_t>(r)) : static_cast<uint32_t>(r);
    if (a > peak[0]) peak[0] = a;
    if (b > peak[1]) peak[1] = b;
  }
};
Shared g;

int shifted(int note) {
  int n = note + (g.transpose - 24);
  return n < 0 ? 0 : n > 127 ? 127 : n;
}

// ---------------------------------------------------------------- DX7 (msfa)

constexpr int kDx7Voices = 16;  // synth_unit.cc's max_active_notes

struct Slot {
  Dx7Note note;
  int midi;
  bool keydown;
  bool live;
};
Slot slots[kDx7Voices];
char dx7_patch[156];
Lfo dx7_lfo;
Controllers dx7_controllers;
int dx7_next = 0;
// the blocks are 64 samples (msfa's N); a call asks for any number of frames, so a block is kept for the next call
int16_t dx7_stage[N];
int dx7_staged = 0;  // samples of the block not yet taken

// The fields of the unpacked patch (patch.cc's layout: 21 bytes for each operator, OP6 first, then the voice) that a table lookup or a
// shift depends on, and the largest value each may have. A byte of a bulk dump is 7 bits (a set high bit is a format error).
bool dx7_valid(const char* p) {
  for (int op = 0; op < 6; op++) {
    const char* o = p + op * 21;
    for (int i = 0; i < 8; i++) if (o[i] < 0 || o[i] > 99) return false;  // EG rates and levels
    if (o[8] < 0 || o[8] > 99) return false;                               // break point
    if (o[9] < 0 || o[9] > 99 || o[10] < 0 || o[10] > 99) return false;    // scaling depths
    if (o[11] < 0 || o[11] > 3 || o[12] < 0 || o[12] > 3) return false;    // curves
    if (o[13] < 0 || o[13] > 7) return false;                              // rate scaling
    if (o[14] < 0 || o[14] > 3) return false;                              // amplitude modulation sensitivity
    if (o[15] < 0 || o[15] > 7) return false;                              // key velocity sensitivity
    if (o[16] < 0 || o[16] > 99) return false;                             // output level
    if (o[17] < 0 || o[17] > 1) return false;                              // oscillator mode
    if (o[18] < 0 || o[18] > 31) return false;                             // frequency coarse
    if (o[19] < 0 || o[19] > 99) return false;                             // frequency fine
    if (o[20] < 0 || o[20] > 14) return false;                             // detune
  }
  for (int i = 126; i < 134; i++) if (p[i] < 0 || p[i] > 99) return false;  // pitch EG
  if (p[134] < 0 || p[134] > 31) return false;                              // algorithm
  if (p[135] < 0 || p[135] > 7) return false;                               // feedback
  if (p[136] < 0 || p[136] > 1) return false;                               // oscillator key sync
  for (int i = 137; i < 141; i++) if (p[i] < 0 || p[i] > 99) return false;  // LFO speed, delay, pitch and amplitude depth
  if (p[141] < 0 || p[141] > 1) return false;                               // LFO key sync
  if (p[142] < 0 || p[142] > 5) return false;                               // LFO waveform
  if (p[143] < 0 || p[143] > 7) return false;                               // pitch modulation sensitivity
  if (p[144] < 0 || p[144] > 48) return false;                              // transpose
  return true;
}

void dx7_start() {
  Freqlut::init(kDx7Rate);
  Exp2::init();
  Sin::init();
  Lfo::init(kDx7Rate);
  PitchEnv::init(kDx7Rate);
  memset(static_cast<void*>(slots), 0, sizeof(slots));
  memset(dx7_patch, 0, sizeof(dx7_patch));
  memset(static_cast<void*>(&dx7_lfo), 0, sizeof(dx7_lfo));
  memset(static_cast<void*>(&dx7_controllers), 0, sizeof(dx7_controllers));
  dx7_controllers.values_[kControllerPitch] = 0x2000;
  dx7_next = 0;
  dx7_staged = 0;
}

// The bits of each byte of the bulk dump that a field is read from (patch.cc's UnpackPatch takes every bit of a byte for the field it unpacks, the unused ones too:
// a one in a bit the format does not use is not a number out of range, it is nothing).
uint8_t dx7_mask(int i) {
  if (i < 102) {
    switch (i % 17) {
      case 11: return 0x0f;  // the two curves
      case 13: return 0x1f;  // amplitude modulation sensitivity and velocity sensitivity
      case 15: return 0x3f;  // the mode and the coarse frequency
      default: return 0x7f;
    }
  }
  return i == 111 ? 0x0f : 0x7f;  // feedback and oscillator sync
}

int dx7_set_voice(const uint8_t* given) {
  for (int i = 0; i < kVoiceBytes; i++) if (given[i] > 0x7f) return ERR_FORMAT;
  uint8_t bytes[kVoiceBytes];
  for (int i = 0; i < kVoiceBytes; i++) bytes[i] = given[i] & dx7_mask(i);
  char unpacked[156];
  UnpackPatch(reinterpret_cast<const char*>(bytes), unpacked);
  if (!dx7_valid(unpacked)) return ERR_ARG;
  // the notes that sound are let go: a new voice is for the notes to come
  for (int i = 0; i < kDx7Voices; i++) {
    if (slots[i].live && slots[i].keydown) {
      slots[i].note.keyup();
      slots[i].keydown = false;
    }
  }
  memcpy(dx7_patch, unpacked, sizeof(unpacked));
  dx7_lfo.reset(dx7_patch + 137);
  g.transpose = dx7_patch[144];
  // the notes that were let go go on with the voice they began with (msfa keeps a patch for each note)
  return 0;
}

int dx7_note_on(int note, int velocity) {
  int slot = -1;
  int at = dx7_next;
  for (int i = 0; i < kDx7Voices; i++) {
    if (!slots[at].keydown) {
      slot = at;
      dx7_next = (at + 1) % kDx7Voices;
      break;
    }
    at = (at + 1) % kDx7Voices;
  }
  if (slot < 0) return 0;  // sixteen keys are held: the seventeenth is not played, as synth_unit.cc does
  dx7_lfo.keydown();
  Slot& s = slots[slot];
  memset(static_cast<void*>(&s.note), 0, sizeof(s.note));  // Dx7Note::init leaves the feedback memory as it was
  s.midi = note;
  s.keydown = true;
  s.live = true;
  s.note.init(dx7_patch, shifted(note), velocity);
  return 0;
}

void dx7_note_off(int note) {
  for (int i = 0; i < kDx7Voices; i++) {
    if (slots[i].live && slots[i].keydown && slots[i].midi == note) {
      slots[i].note.keyup();
      slots[i].keydown = false;
    }
  }
}

void dx7_block() {
  alignas(16) int32_t buf[N];
  for (int j = 0; j < N; j++) buf[j] = 0;
  int32_t lfovalue = dx7_lfo.getsample();
  int32_t lfodelay = dx7_lfo.getdelay();
  for (int i = 0; i < kDx7Voices; i++) {
    if (slots[i].live) slots[i].note.compute(buf, lfovalue, lfodelay, &dx7_controllers);
  }
  for (int j = 0; j < N; j++) {
    // synth_unit.cc's conversion: Q24 to 16 bits, clipped
    int32_t val = buf[j] >> 4;
    dx7_stage[j] = static_cast<int16_t>(val < -(1 << 24) ? -0x8000 : val >= (1 << 24) ? 0x7fff : val >> 9);
  }
  dx7_staged = N;
}

void dx7_render(int16_t* out, int frames) {
  for (int i = 0; i < frames; i++) {
    if (dx7_staged == 0) dx7_block();
    int16_t v = dx7_stage[N - dx7_staged];
    dx7_staged--;
    out[2 * i] = v;
    out[2 * i + 1] = v;
    g.see(v, v);
  }
}

// ---------------------------------------------------------------- 4 operators (ymfm's OPZ)

class Host final : public ymfm::ymfm_interface {};
Host opz_host;
alignas(ymfm::ym2414) unsigned char opz_storage[sizeof(ymfm::ym2414)];
ymfm::ym2414* opz = nullptr;
uint32_t opz_rate = 0;

constexpr int kOpzChannels = 8;

// One voice as the bulk dump has it (TX81Z's VMEM: apps/fm-audio/syx/wrapper.cpp is where the layout is read, syxVoice.ts the page's reader).
// The operators are in the chip's register order (the dump's own: OP4, OP2, OP3, OP1).
struct Op4 {
  uint8_t ar, d1r, d2r, rr, d1l, ls, ame, ebs, kvs, out, crs, rs, det;
  uint8_t fix, fixrg, fine, osw, shft;
};
struct Voice4 {
  Op4 op[4];
  uint8_t alg, fb, sync, lfs, lfd, pmd, amd, pms, ams, lfw, transpose, rev;
};
Voice4 v4;
int opz_note[kOpzChannels];   // the note a channel holds, -1: none
bool opz_down[kOpzChannels];
int opz_next = 0;
int opz_vel[kOpzChannels];

// TX81Z's output level curve for 0 to 19 (TL: 127 is silence; from 20 on the TL is 99 - level). **This table is taken from vgm2syx (MIT, Masanao Takeuchi): `LOW_TL` in
// vgm2syx.py of the commit engines.json pins** (the firmware's values, which no specification gives); the notices say so (engines.json, upstream vgm2syx).
const uint8_t kLowTl[20] = {127, 122, 118, 114, 110, 107, 104, 102, 100, 98, 96, 94, 92, 90, 88, 86, 85, 84, 82, 81};

// The coarse frequency (0 to 63) as the chip's multiple (4 bits) and second detune (2 bits), in the order of the frequency: the chip's value is multiple * 4 + detune2.
// Worked out here and not taken from a table: the frequency ratio of a pair is the multiple (0 is a half) times the second detune's ratio (the OPM manual's 1, 1.41, 1.57
// and 1.73), sorted from the lowest. Both are kept in hundredths of a half (an integer: no two pairs have the same one, so the order does not depend on how a sort treats a tie).
uint8_t kRatio[64];

void build_ratios() {
  static const int kDetune2Hundredths[4] = {100, 141, 157, 173};
  int keys[64];
  for (int m = 0; m < 16; m++) {
    for (int d = 0; d < 4; d++) {
      keys[m * 4 + d] = (m == 0 ? 1 : 2 * m) * kDetune2Hundredths[d];
      kRatio[m * 4 + d] = static_cast<uint8_t>(m * 4 + d);
    }
  }
  // an insertion sort of the 64 pairs by their ratio
  for (int i = 1; i < 64; i++) {
    uint8_t pair = kRatio[i];
    int j = i;
    while (j > 0 && keys[kRatio[j - 1]] > keys[pair]) {
      kRatio[j] = kRatio[j - 1];
      j--;
    }
    kRatio[j] = pair;
  }
}

void w(unsigned reg, unsigned val) {
  opz->write(0, static_cast<uint8_t>(reg));
  opz->write(1, static_cast<uint8_t>(val));
}

int out_to_tl(int out) { return out < 20 ? kLowTl[out] : 99 - out; }

// The chip's detune for the voice's 0 to 6 (3 is none): 4 to 7 are the negative ones.
int det_to_dt1(int det) { return det >= 3 ? det - 3 : 7 - det; }

bool opz_valid(const uint8_t* b) {
  for (int op = 0; op < 4; op++) {
    const uint8_t* o = b + op * 10;
    if (o[0] > 31 || o[1] > 31 || o[2] > 31 || o[3] > 15 || o[4] > 15 || o[5] > 99) return false;
    if (o[7] > 99 || o[8] > 63) return false;
    if ((o[9] & 7) > 6) return false;
  }
  if ((b[41] > 99) || b[42] > 99 || b[43] > 99 || b[44] > 99) return false;
  if (b[46] > 48 || b[47] > 12) return false;
  // the second set of fields (bytes 73 to 80: shift, fixed mode and range, waveform and fine) are all taken by their bit widths, so none is out of range
  if (b[81] > 7) return false;
  return true;
}

void opz_unpack(const uint8_t* b) {
  for (int k = 0; k < 4; k++) {
    const uint8_t* o = b + k * 10;
    Op4& p = v4.op[k];
    p.ar = o[0]; p.d1r = o[1]; p.d2r = o[2]; p.rr = o[3]; p.d1l = o[4]; p.ls = o[5];
    p.ame = (o[6] >> 6) & 1; p.ebs = (o[6] >> 3) & 7; p.kvs = o[6] & 7;
    p.out = o[7]; p.crs = o[8];
    p.rs = (o[9] >> 3) & 3; p.det = o[9] & 7;
    uint8_t a = b[73 + k * 2], c = b[74 + k * 2];
    p.shft = (a >> 4) & 3; p.fix = (a >> 3) & 1; p.fixrg = a & 7;
    p.osw = (c >> 4) & 7; p.fine = c & 15;
  }
  v4.sync = (b[40] >> 6) & 1; v4.fb = (b[40] >> 3) & 7; v4.alg = b[40] & 7;
  v4.lfs = b[41]; v4.lfd = b[42]; v4.pmd = b[43]; v4.amd = b[44];
  v4.pms = (b[45] >> 4) & 7; v4.ams = (b[45] >> 2) & 3; v4.lfw = b[45] & 3;
  v4.transpose = b[46]; v4.rev = b[81];
}

void opz_write_voice() {
  w(0x18, (v4.lfs * 255 + 49) / 99);
  w(0x19, (v4.amd * 127 + 49) / 99);
  w(0x19, 0x80 | ((v4.pmd * 127 + 49) / 99));
  w(0x1b, (v4.sync << 4) | v4.lfw);
  for (int ch = 0; ch < kOpzChannels; ch++) {
    for (int k = 0; k < 4; k++) {
      const Op4& p = v4.op[k];
      unsigned off = ch + 8 * k;
      int mul, dt2;
      if (p.fix) {
        mul = (p.crs >> 2) & 15;  // the fixed frequency: the coarse value's upper four bits (an approximation: the chip's range register says the rest)
        dt2 = 0;
        w(0x40 + off, (p.fixrg << 4) | mul);
      } else {
        mul = kRatio[p.crs] >> 2;
        dt2 = kRatio[p.crs] & 3;
        w(0x40 + off, (det_to_dt1(p.det) << 4) | mul);
      }
      w(0x40 + off, 0x80 | (p.osw << 4) | p.fine);
      w(0x80 + off, (p.rs << 6) | (p.fix << 5) | p.ar);
      w(0xa0 + off, (p.ame << 7) | p.d1r);
      w(0xc0 + off, (dt2 << 6) | p.d2r);
      w(0xc0 + off, (p.shft << 6) | 0x20 | v4.rev);
      w(0xe0 + off, (p.d1l << 4) | p.rr);
      w(0x60 + off, out_to_tl(p.out));
    }
    w(0x38 + ch, (v4.pms << 4) | v4.ams);
    w(0x20 + ch, 0x80 | (v4.fb << 3) | v4.alg);
  }
}

// The key code of the chip for a MIDI note (octave and the note's code: C# D D# E F F# G G# A A# B C are 0 1 2 4 5 6 8 9 10 12 13 14).
unsigned key_code(int note) {
  static const uint8_t code[12] = {0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14};
  int s = note - 61;  // C#4 is the first of octave 4
  int oct = (s >= 0 ? s / 12 : -((11 - s) / 12)) + 4;
  int n = s - (oct - 4) * 12;
  if (oct < 0) { oct = 0; n = 0; }
  if (oct > 7) { oct = 7; n = 11; }
  return (static_cast<unsigned>(oct) << 4) | code[n];
}

void opz_key(int ch, bool on) {
  w(0x08, ch);
  w(0x20 + ch, 0x80 | (on ? 0x40 : 0) | (v4.fb << 3) | v4.alg);
}

void opz_start() {
  build_ratios();
  if (opz) opz->~ym2414();
  // a chip made again from zero bytes: ymfm's reset() keeps some counters (the LFO, the envelope clock) where they were
  memset(opz_storage, 0, sizeof(opz_storage));
  opz = new (opz_storage) ymfm::ym2414(opz_host);
  opz->reset();
  opz_rate = opz->sample_rate(kOpzClock);
  for (int i = 0; i < kOpzChannels; i++) { opz_note[i] = -1; opz_down[i] = false; opz_vel[i] = 0; }
  opz_next = 0;
  memset(&v4, 0, sizeof(v4));
}

int opz_set_voice(const uint8_t* bytes) {
  for (int i = 0; i < kVoiceBytes; i++) if (bytes[i] > 0x7f) return ERR_FORMAT;
  if (!opz_valid(bytes)) return ERR_ARG;
  // the notes that sound are stopped: the new voice is written over their channels
  for (int ch = 0; ch < kOpzChannels; ch++) if (opz_down[ch]) opz_key(ch, false);
  opz_unpack(bytes);
  g.transpose = v4.transpose;
  opz_write_voice();
  for (int ch = 0; ch < kOpzChannels; ch++) { opz_note[ch] = -1; opz_down[ch] = false; }
  return 0;
}

int opz_note_on(int note, int velocity) {
  int ch = -1;
  for (int i = 0; i < kOpzChannels; i++) {
    int at = (opz_next + i) % kOpzChannels;
    if (!opz_down[at]) { ch = at; break; }
  }
  if (ch < 0) return 0;  // eight keys are held: the ninth is not played
  opz_next = (ch + 1) % kOpzChannels;
  int n = shifted(note);
  opz_key(ch, false);
  for (int k = 0; k < 4; k++) {
    const Op4& p = v4.op[k];
    // key velocity sensitivity: the louder the key, the less each operator with a sensitivity is attenuated (an approximation: the chip has no such register)
    int att = ((127 - velocity) * p.kvs) >> 4;
    int tl = out_to_tl(p.out) + att;
    w(0x60 + ch + 8 * k, tl > 127 ? 127 : tl);
  }
  unsigned kc = key_code(n);
  w(0x28 + ch, kc);
  w(0x30 + ch, 1);  // the key fraction 0, and the mono bit: ymfm's OPZ sends a channel to the left only with it (the right with the pan bit of register 0x20)
  opz_key(ch, true);
  opz_note[ch] = note;
  opz_down[ch] = true;
  opz_vel[ch] = velocity;
  return 0;
}

void opz_note_off(int note) {
  for (int ch = 0; ch < kOpzChannels; ch++) {
    if (opz_down[ch] && opz_note[ch] == note) {
      opz_key(ch, false);
      opz_down[ch] = false;
    }
  }
}

void opz_render(int16_t* out, int frames) {
  for (int i = 0; i < frames; i++) {
    ymfm::ym2414::output_data o;
    opz->generate(&o, 1);
    int32_t l = o.data[0], r = o.data[1];
    int16_t a = static_cast<int16_t>(l < -32768 ? -32768 : l > 32767 ? 32767 : l);
    int16_t b = static_cast<int16_t>(r < -32768 ? -32768 : r > 32767 ? 32767 : r);
    out[2 * i] = a;
    out[2 * i + 1] = b;
    g.see(a, b);
  }
}

}  // namespace

extern "C" {

// The sizes the page asks for (index: 0 the largest render in frames, 1 the words of the state, 2 the bytes of a voice).
int fm98_syx_layout(int index) {
  switch (index) {
    case 0: return kRenderMax;
    case 1: return kStateWords;
    case 2: return kVoiceBytes;
    default: return ERR_ARG;
  }
}

// The page's buffers: at most kAllocSlots at a time, each a pointer this module gave out; fm98_free takes back only those (a pointer the module did not give, or one
// already given back, is refused and nothing is freed).
void* fm98_alloc(int length) {
  if (length <= 0 || length > kAllocMax) return nullptr;
  for (int i = 0; i < kAllocSlots; i++) {
    if (!allocs[i]) {
      allocs[i] = malloc(static_cast<size_t>(length));
      return allocs[i];
    }
  }
  return nullptr;
}

int fm98_free(void* pointer) {
  if (!pointer) return ERR_ARG;
  for (int i = 0; i < kAllocSlots; i++) {
    if (allocs[i] == pointer) {
      free(pointer);
      allocs[i] = nullptr;
      return 0;
    }
  }
  return ERR_ARG;
}

// Starts a synthesizer (0 the DX7's, 1 the DX21/TX81Z's) and forgets everything of the one before. Returns the sample rate of its PCM.
int fm98_syx_start(int kind) {
  if (kind != kDx7 && kind != kOpz) return ERR_ARG;
  g = Shared();
  g.kind = static_cast<Kind>(kind);
  if (kind == kDx7) { dx7_start(); return kDx7Rate; }
  opz_start();
  return static_cast<int>(opz_rate);
}

// Takes a voice: the 128 bytes of a bulk dump's voice (the page reads and clamps a file; this refuses what a table or a shift would not survive).
int fm98_syx_set_voice(const uint8_t* bytes, int length) {
  if (g.kind == kNone) return ERR_STATE;
  if (!bytes) return ERR_ARG;
  if (length != kVoiceBytes) return ERR_SIZE;
  int r = g.kind == kDx7 ? dx7_set_voice(bytes) : opz_set_voice(bytes);
  if (r < 0) return r;
  g.clear();
  g.have_voice = true;
  return 0;
}

int fm98_syx_note_on(int note, int velocity) {
  if (g.kind == kNone || !g.have_voice) return ERR_STATE;
  if (note < 0 || note > 127 || velocity < 1 || velocity > 127) return ERR_ARG;
  int r = g.kind == kDx7 ? dx7_note_on(note, velocity) : opz_note_on(note, velocity);
  if (r < 0) return r;
  g.note_down(note, true);
  return 0;
}

int fm98_syx_note_off(int note) {
  if (g.kind == kNone || !g.have_voice) return ERR_STATE;
  if (note < 0 || note > 127) return ERR_ARG;
  if (g.kind == kDx7) dx7_note_off(note); else opz_note_off(note);
  g.note_down(note, false);
  return 0;
}

int fm98_syx_all_off() {
  if (g.kind == kNone || !g.have_voice) return ERR_STATE;
  for (int n = 0; n < 128; n++) {
    if (g.held[n >> 5] & (1u << (n & 31))) {
      if (g.kind == kDx7) dx7_note_off(n); else opz_note_off(n);
      g.note_down(n, false);
    }
  }
  return 0;
}

// Stereo interleaved int16, `frames` frames (1 to FM98_SYX_RENDER_MAX).
int fm98_syx_render(int16_t* out, int frames) {
  if (g.kind == kNone || !g.have_voice) return ERR_STATE;
  if (!out) return ERR_ARG;
  if (frames <= 0 || frames > kRenderMax) return ERR_ARG;
  if (g.kind == kDx7) dx7_render(out, frames); else opz_render(out, frames);
  return 0;
}

// The state words (cap at least kStateWords): the peak is of what was made since the last call.
int fm98_syx_state(uint32_t* out, int cap) {
  if (g.kind == kNone) return ERR_STATE;
  if (!out || cap < kStateWords) return ERR_ARG;
  out[0] = 0;
  for (int i = 0; i < 4; i++) out[1 + i] = g.held[i];
  out[5] = static_cast<uint32_t>(g.held_count());
  out[6] = g.peak[0];
  out[7] = g.peak[1];
  g.peak[0] = g.peak[1] = 0;
  return 0;
}

}  // extern "C"
