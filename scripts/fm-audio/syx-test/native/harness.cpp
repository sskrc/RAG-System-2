// The native harness of the SysEx voice engine (fm-music-viewer-f14a-2026-11-15.md): the engine's own wrapper.cpp compiled into this program (so that the code is the
// one the WASM is built from), driven by a script or by the fuzzer, to
//   run   <kind> <script>                       play a script of calls and write the PCM it makes to stdout (the golden of the WASM is this one's)
//   fuzz  <kind> <seed> <count> [structured]    call the engine with voices and notes made by a random generator, under the sanitizers
//   ratio                                      print the 64 coarse-frequency pairs in the order wrapper.cpp works out (in order of their frequency)
// The script is text, a call to a line:  voice <256 hex digits>  |  on <note> <velocity>  |  off <note>  |  alloff  |  render <frames>  |  state
// (`state` prints the words as hex to stderr). Anything a call refuses is reported on stderr with its number, and the run goes on.
//
// The fuzzer is told what the engine takes in: `structured` makes a voice whose every field is one of the values that decide something (0, the largest
// that is allowed, one more than that, 127, and the bit that the 7-bit byte does not have), in a layout that is right for the machine, and notes at the
// ends of the keyboard with the extreme frequency ratios; the plain mode makes the 128 bytes at random. Every voice is given to the engine (a refused
// one is counted: the engine has to say no and go on), and a voice it took is played.
#include "../../../../apps/fm-audio/syx/wrapper.cpp"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>

namespace {

struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 0x9e3779b97f4a7c15ull + 0x1234567ull) {}
  uint64_t next() {
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
    return s;
  }
  uint32_t below(uint32_t n) { return static_cast<uint32_t>(next() % n); }
};

int hexval(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

int run(int kind, const char* path) {
  FILE* f = fopen(path, "r");
  if (!f) { perror(path); return 2; }
  int rate = fm98_syx_start(kind);
  if (rate < 0) { fprintf(stderr, "start %d\n", rate); return 2; }
  static int16_t pcm[kRenderMax * 2];
  char line[1024];
  while (fgets(line, sizeof(line), f)) {
    char cmd[16];
    if (sscanf(line, "%15s", cmd) != 1) continue;
    int r = 0;
    if (!strcmp(cmd, "voice")) {
      uint8_t bytes[kVoiceBytes];
      const char* p = line + 5;
      while (*p == ' ') p++;
      int n = 0;
      while (hexval(p[0]) >= 0 && hexval(p[1]) >= 0 && n < kVoiceBytes) { bytes[n++] = static_cast<uint8_t>(hexval(p[0]) * 16 + hexval(p[1])); p += 2; }
      r = fm98_syx_set_voice(bytes, n);
    } else if (!strcmp(cmd, "on")) {
      int note, vel;
      sscanf(line, "%*s %d %d", &note, &vel);
      r = fm98_syx_note_on(note, vel);
    } else if (!strcmp(cmd, "off")) {
      int note;
      sscanf(line, "%*s %d", &note);
      r = fm98_syx_note_off(note);
    } else if (!strcmp(cmd, "alloff")) {
      r = fm98_syx_all_off();
    } else if (!strcmp(cmd, "render")) {
      int frames;
      sscanf(line, "%*s %d", &frames);
      r = fm98_syx_render(pcm, frames);
      if (r == 0) fwrite(pcm, 4, static_cast<size_t>(frames), stdout);
    } else if (!strcmp(cmd, "state")) {
      uint32_t words[kStateWords];
      r = fm98_syx_state(words, kStateWords);
      for (int i = 0; i < kStateWords; i++) fprintf(stderr, "%08x ", words[i]);
      fprintf(stderr, "\n");
    }
    if (r < 0) fprintf(stderr, "%s: %d\n", cmd, r);
  }
  fclose(f);
  return 0;
}

// One byte of a field: a value that decides something. A voice is made in one of two ways (`g_bad`): every field in its range (the ends, the middle, one off an end), or with
// a chance for each field of one past its range or the largest a byte of the dump can be (127), so that most voices are taken and some are refused.
int g_bad = 0;  // the chance, in percent, that a field is out of its range

uint8_t pick(Rng& rng, int max, bool seven_bit) {
  if (g_bad > 0 && static_cast<int>(rng.below(100)) < g_bad) return rng.below(2) ? static_cast<uint8_t>(max + 1) : static_cast<uint8_t>(seven_bit ? 127 : rng.below(256));
  switch (rng.below(6)) {
    case 0: return 0;
    case 1: return static_cast<uint8_t>(max);
    case 2: return static_cast<uint8_t>(max / 2);
    case 3: return static_cast<uint8_t>(max > 0 ? max - 1 : 0);
    default: return static_cast<uint8_t>(rng.below(static_cast<uint32_t>(max) + 1));
  }
}

void field_bits(uint8_t* b, int at, int shift, int width, int max, Rng& rng) {
  int mask = (1 << width) - 1;
  int v = pick(rng, max, true) & mask;
  b[at] = static_cast<uint8_t>((b[at] & ~(mask << shift)) | (v << shift));
}

void structured_dx7(uint8_t* b, Rng& rng) {
  for (int i = 0; i < kVoiceBytes; i++) b[i] = static_cast<uint8_t>(rng.below(128));
  for (int op = 0; op < 6; op++) {
    uint8_t* o = b + op * 17;
    for (int k = 0; k < 8; k++) o[k] = pick(rng, 99, true) & 0x7f;
    o[8] = pick(rng, 99, true) & 0x7f; o[9] = pick(rng, 99, true) & 0x7f; o[10] = pick(rng, 99, true) & 0x7f;
    field_bits(o, 11, 0, 2, 3, rng); field_bits(o, 11, 2, 2, 3, rng);
    field_bits(o, 12, 0, 3, 7, rng); field_bits(o, 12, 3, 4, 14, rng);
    field_bits(o, 13, 0, 2, 3, rng); field_bits(o, 13, 2, 3, 7, rng);
    o[14] = pick(rng, 99, true) & 0x7f;
    field_bits(o, 15, 0, 1, 1, rng); field_bits(o, 15, 1, 5, 31, rng);
    o[16] = pick(rng, 99, true) & 0x7f;
  }
  for (int k = 0; k < 8; k++) b[102 + k] = pick(rng, 99, true) & 0x7f;
  b[110] = pick(rng, 31, true) & 0x7f;
  field_bits(b, 111, 0, 3, 7, rng); field_bits(b, 111, 3, 1, 1, rng);
  for (int k = 0; k < 4; k++) b[112 + k] = pick(rng, 99, true) & 0x7f;
  field_bits(b, 116, 0, 1, 1, rng); field_bits(b, 116, 1, 3, 5, rng); field_bits(b, 116, 4, 3, 7, rng);
  b[117] = pick(rng, 48, true) & 0x7f;
}

void structured_opz(uint8_t* b, Rng& rng) {
  for (int i = 0; i < kVoiceBytes; i++) b[i] = static_cast<uint8_t>(rng.below(128));
  for (int k = 0; k < 4; k++) {
    uint8_t* o = b + k * 10;
    o[0] = pick(rng, 31, true) & 0x7f; o[1] = pick(rng, 31, true) & 0x7f; o[2] = pick(rng, 31, true) & 0x7f;
    o[3] = pick(rng, 15, true) & 0x7f; o[4] = pick(rng, 15, true) & 0x7f; o[5] = pick(rng, 99, true) & 0x7f;
    o[6] = static_cast<uint8_t>(rng.below(128));
    o[7] = pick(rng, 99, true) & 0x7f; o[8] = pick(rng, 63, true) & 0x7f;
    field_bits(o, 9, 0, 3, 6, rng); field_bits(o, 9, 3, 2, 3, rng);
    b[73 + k * 2] = static_cast<uint8_t>(rng.below(128)); b[74 + k * 2] = static_cast<uint8_t>(rng.below(128));
  }
  field_bits(b, 40, 0, 3, 7, rng); field_bits(b, 40, 3, 3, 7, rng); field_bits(b, 40, 6, 1, 1, rng);
  for (int k = 41; k < 45; k++) b[k] = pick(rng, 99, true) & 0x7f;
  field_bits(b, 45, 0, 2, 3, rng); field_bits(b, 45, 2, 2, 3, rng); field_bits(b, 45, 4, 3, 7, rng);
  b[46] = pick(rng, 48, true) & 0x7f; b[47] = pick(rng, 12, true) & 0x7f;
  b[81] = pick(rng, 7, true) & 0x7f;
}

int fuzz(int kind, uint64_t seed, int count, bool structured) {
  Rng rng(seed);
  int rate = fm98_syx_start(kind);
  if (rate < 0) return 2;
  static int16_t pcm[kRenderMax * 2];
  int taken = 0, refused = 0, wrong_state = 0;
  // calls before there is a voice: all refuse
  if (fm98_syx_note_on(60, 100) != ERR_STATE || fm98_syx_render(pcm, 64) != ERR_STATE) { fprintf(stderr, "no voice: the calls did not refuse\n"); return 3; }
  for (int i = 0; i < count; i++) {
    uint8_t voice[kVoiceBytes];
    if (structured) {
      // three in four voices are in range everywhere, the others have fields out of it
      g_bad = rng.below(4) == 0 ? 3 : 0;
      if (kind == 0) structured_dx7(voice, rng); else structured_opz(voice, rng);
      // one in sixteen has a byte with the high bit: refused as a format error
      if (rng.below(16) == 0) voice[rng.below(kVoiceBytes)] |= 0x80;
    } else {
      for (int k = 0; k < kVoiceBytes; k++) voice[k] = static_cast<uint8_t>(rng.below(256));
      // a half of them are 7-bit clean, as the page makes them
      if (rng.below(2)) for (int k = 0; k < kVoiceBytes; k++) voice[k] &= 0x7f;
    }
    int r = fm98_syx_set_voice(voice, kVoiceBytes);
    if (r < 0) { refused++; if (r != ERR_ARG && r != ERR_FORMAT) { fprintf(stderr, "voice: unexpected %d\n", r); return 3; } }
    else taken++;
    // the engine has a voice from now on (a refused one leaves the one before; before any, the calls refuse)
    int notes = 1 + rng.below(6);
    for (int n = 0; n < notes; n++) {
      int note = rng.below(4) == 0 ? (rng.below(2) ? 127 : 0) : static_cast<int>(rng.below(128));
      int vel = 1 + static_cast<int>(rng.below(127));
      int rn = fm98_syx_note_on(note, vel);
      if (rn < 0 && rn != ERR_STATE) { fprintf(stderr, "note_on: %d\n", rn); return 3; }
      if (rn == ERR_STATE) wrong_state++;
      if (rng.below(3) == 0) fm98_syx_note_off(static_cast<int>(rng.below(128)));
      int frames = 1 + static_cast<int>(rng.below(300));
      int rr = fm98_syx_render(pcm, frames);
      if (rr < 0 && rr != ERR_STATE) { fprintf(stderr, "render: %d\n", rr); return 3; }
    }
    // calls out of range
    if (fm98_syx_note_on(128, 100) >= 0 || fm98_syx_note_on(-1, 100) >= 0 || fm98_syx_note_on(60, 0) >= 0 || fm98_syx_note_on(60, 128) >= 0) { fprintf(stderr, "note range: accepted\n"); return 3; }
    if (fm98_syx_render(pcm, 0) >= 0 || fm98_syx_render(pcm, kRenderMax + 1) >= 0 || fm98_syx_render(nullptr, 8) >= 0) { fprintf(stderr, "render range: accepted\n"); return 3; }
    if (fm98_syx_set_voice(voice, kVoiceBytes - 1) >= 0 || fm98_syx_set_voice(nullptr, kVoiceBytes) >= 0) { fprintf(stderr, "voice size: accepted\n"); return 3; }
    if (rng.below(4) == 0) fm98_syx_all_off();
    if (rng.below(8) == 0) { uint32_t w[kStateWords]; if (fm98_syx_state(w, kStateWords) < 0 || fm98_syx_state(w, kStateWords - 1) >= 0) { fprintf(stderr, "state\n"); return 3; } }
    if (rng.below(40) == 0) { int s = fm98_syx_start(kind); if (s != rate) { fprintf(stderr, "restart rate %d\n", s); return 3; } }
  }
  printf("taken=%d refused=%d wrong_state=%d\n", taken, refused, wrong_state);
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc >= 2 && !strcmp(argv[1], "ratio")) {
    // the table of coarse frequencies as wrapper.cpp works it out: the 64 values, one line
    build_ratios();
    for (int i = 0; i < 64; i++) printf("%d%c", kRatio[i], i == 63 ? '\n' : ',');
    return 0;
  }
  if (argc >= 4 && !strcmp(argv[1], "run")) return run(atoi(argv[2]), argv[3]);
  if (argc >= 5 && !strcmp(argv[1], "fuzz")) return fuzz(atoi(argv[2]), strtoull(argv[3], nullptr, 10), atoi(argv[4]), argc > 5 && !strcmp(argv[5], "structured"));
  fprintf(stderr, "usage: harness run <kind> <script> | fuzz <kind> <seed> <count> [structured]\n");
  return 2;
}
