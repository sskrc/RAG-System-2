// The songs the GME engine's fuzz makes (included by harness.cpp): a small valid file of each of the seven types, with code that plays
// something, and the ways it is damaged. Not a random byte string: a file of random bytes is refused at its first four, and the
// parts of libgme a hostile file would have to reach (the headers' addresses and sizes, the banks, the chunks, the data blocks, the
// code the CPU emulators run) are behind a header that is right.
//
// The damage is of five kinds, each with the structure in mind:
//   1. a field of the header set to a value that matters (0, 1, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, the size of the file, ...)
//   2. the file cut at a boundary (the header's end, a chunk's end, a block's end) or anywhere
//   3. bytes of the code replaced by random bytes (the CPU emulators run whatever is there: illegal opcodes, jumps, stack)
//   4. bytes of the file replaced, and a part of it copied over another
//   5. the whole file (a chunk, a block) repeated or lengthened
// The same seeds and the same mutations come from the same `--seed`.
#include <stdint.h>
#include <string.h>

#include <vector>

typedef std::vector<uint8_t> Bytes;

struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 0x9E3779B97F4A7C15ull + 0x1234567ull) { next(); next(); }
  uint64_t next() {
    s ^= s >> 12;
    s ^= s << 25;
    s ^= s >> 27;
    return s * 0x2545F4914F6CDD1Dull;
  }
  uint32_t below(uint32_t n) { return n ? (uint32_t)((next() >> 11) % n) : 0; }
  bool chance(uint32_t percent) { return below(100) < percent; }
};

enum { F_NSF = 1, F_NSFE, F_HES, F_SPC, F_GBS, F_AY, F_SAP };

static void put8(Bytes &b, uint32_t v) { b.push_back((uint8_t)v); }
static void put_le16(Bytes &b, uint32_t v) { put8(b, v); put8(b, v >> 8); }
static void put_be16(Bytes &b, uint32_t v) { put8(b, v >> 8); put8(b, v); }
static void put_le32(Bytes &b, uint32_t v) { put_le16(b, v); put_le16(b, v >> 16); }
static void put_str(Bytes &b, const char *s, size_t width) {
  const size_t n = strlen(s);
  for (size_t i = 0; i < width; i++) put8(b, i < n ? (uint8_t)s[i] : 0);
}
static void put_bytes(Bytes &b, const uint8_t *p, size_t n) { b.insert(b.end(), p, p + n); }
static void set_le16(Bytes &b, size_t at, uint32_t v) { if (at + 1 < b.size()) { b[at] = (uint8_t)v; b[at + 1] = (uint8_t)(v >> 8); } }

// How many seeds' programs have random bytes in them (`--chaos`).
static uint32_t g_chaos_percent = 40;
// The fixtures of the tests (`harness seeds`) are plain: no random program, no expansion chip, no banks.
static bool g_plain = false;

// Random bytes in d[from, to): the program the CPU emulator runs. Of the seeds' programs, 40% have some, a sixth of those all the way.
static void chaos(Rng &r, Bytes &d, size_t from, size_t to) {
  if (to > d.size()) to = d.size();
  if (from >= to) return;
  if (g_plain || !r.chance(g_chaos_percent)) return;
  size_t n = to - from;
  if (!r.chance(17)) n = 16u << r.below(6);
  if (n > to - from) n = to - from;
  const size_t at = from + r.below((uint32_t)(to - from - n + 1));
  for (size_t i = 0; i < n; i++) d[at + i] = (uint8_t)r.next();
}

// A field of a header, for the damage of the first kind: where it is, how long (bytes), the name for the report.
struct Field { uint32_t at, width; };

// ---------------------------------------------------------------- NSF (the 6502)

// 6502 that makes a pulse sound: init sets the APU, play moves the pitch.
static const uint8_t NSF_INIT[] = {0xA9, 0x0F, 0x8D, 0x15, 0x40, 0xA9, 0xBF, 0x8D, 0x00, 0x40, 0xA9, 0xC9, 0x8D, 0x02, 0x40, 0xA9, 0x08, 0x8D, 0x03, 0x40, 0x60};
static const uint8_t NSF_PLAY[] = {0xEE, 0x02, 0x40, 0xA9, 0x00, 0x8D, 0x03, 0x40, 0x60};

static Bytes nsf_header(Rng &r, uint32_t chips, bool banked) {
  Bytes b;
  put_str(b, "NESM", 4);
  put8(b, 0x1A);
  put8(b, 1);
  put8(b, 1 + r.below(4));  // track_count
  put8(b, 1);               // first_track
  put_le16(b, 0x8000);      // load
  put_le16(b, 0x8000);      // init
  put_le16(b, 0x8100);      // play
  put_str(b, "Fuzz game", 32);
  put_str(b, "Fuzz author", 32);
  put_str(b, "Fuzz copyright", 32);
  put_le16(b, 0x411A);  // ntsc speed
  for (int i = 0; i < 8; i++) put8(b, banked ? i : 0);
  put_le16(b, 0x4E20);  // pal speed
  put8(b, 0);           // speed flags
  put8(b, chips);
  put_le32(b, 0);
  return b;
}

static Bytes nsf_data(Rng &r) {
  Bytes d(0x1000, 0xEA);
  memcpy(&d[0], NSF_INIT, sizeof(NSF_INIT));
  memcpy(&d[0x100], NSF_PLAY, sizeof(NSF_PLAY));
  // some of the program is random: the CPU runs it
  chaos(r, d, 0x15, 0x1000);
  return d;
}

static Bytes make_nsf(Rng &r) {
  const uint32_t chips = (r.chance(60) ? (uint32_t)r.below(64) : 0) * (g_plain ? 0 : 1);
  const bool banked = r.chance(30) && !g_plain;
  Bytes b = nsf_header(r, chips, banked);
  Bytes d = nsf_data(r);
  if (banked) d.resize(0x2000 * (1 + r.below(4)), 0xEA);
  put_bytes(b, d.data(), d.size());
  return b;
}

static const Field NSF_FIELDS[] = {{5, 1}, {6, 1}, {7, 1}, {8, 2}, {10, 2}, {12, 2}, {0x6E, 2}, {0x70, 8}, {0x78, 2}, {0x7A, 1}, {0x7B, 1}, {0x7C, 4}};

// ---------------------------------------------------------------- NSFE (chunks)

static void chunk(Bytes &b, const char *tag, const Bytes &body) {
  put_le32(b, (uint32_t)body.size());
  put_bytes(b, (const uint8_t *)tag, 4);
  b.insert(b.end(), body.begin(), body.end());
}

static Bytes make_nsfe(Rng &r) {
  Bytes b;
  put_str(b, "NSFE", 4);
  Bytes info;
  put_le16(info, 0x8000);
  put_le16(info, 0x8000);
  put_le16(info, 0x8100);
  put8(info, 0);                                  // speed flags
  put8(info, (r.chance(50) ? r.below(64) : 0) * (g_plain ? 0 : 1));     // chips
  put8(info, 1 + r.below(5));                     // track count
  put8(info, 0);                                  // first track
  for (int i = 0; i < 6; i++) put8(info, 0);
  chunk(b, "INFO", info);
  if (r.chance(40)) {
    Bytes banks;
    for (int i = 0; i < 8; i++) put8(banks, i);
    chunk(b, "BANK", banks);
  }
  if (r.chance(60)) {
    Bytes a;
    const char *strs[] = {"Game", "Author", "Copyright", "Dumper"};
    for (const char *s : strs) { put_bytes(a, (const uint8_t *)s, strlen(s)); put8(a, 0); }
    chunk(b, "auth", a);
  }
  if (r.chance(50)) {
    Bytes t;
    for (int i = 0; i < 4; i++) put_le32(t, 20000 + 1000 * i);
    chunk(b, "time", t);
  }
  if (r.chance(40)) {
    Bytes f;
    for (int i = 0; i < 4; i++) put_le32(f, 3000);
    chunk(b, "fade", f);
  }
  if (r.chance(50)) {
    Bytes l;
    const char *s[] = {"one", "two", "three"};
    for (const char *x : s) { put_bytes(l, (const uint8_t *)x, strlen(x)); put8(l, 0); }
    chunk(b, "tlbl", l);
  }
  if (r.chance(30)) {
    Bytes p;
    for (int i = 0; i < 5; i++) put8(p, i % 3);
    chunk(b, "plst", p);
  }
  chunk(b, "DATA", nsf_data(r));
  chunk(b, "NEND", Bytes());
  return b;
}

// ---------------------------------------------------------------- SPC (the SPC700 and the DSP)

static Bytes make_spc(Rng &r) {
  Bytes b(0x10200, 0);
  const char *tag = "SNES-SPC700 Sound File Data v0.30";
  memcpy(&b[0], tag, strlen(tag));
  b[0x21] = 0x1A;
  b[0x22] = 0x1A;
  b[0x23] = 0x1A;  // has id666
  b[0x24] = 30;
  b[0x25] = 0x00;  // pc 0x0200
  b[0x26] = 0x02;
  b[0x2B] = 0xEF;  // sp
  memcpy(&b[0x2E], "Fuzz song", 9);
  memcpy(&b[0x4E], "Fuzz game", 9);
  memcpy(&b[0xA9], r.chance(60) ? "010" : "000", 3);  // length in seconds
  memcpy(&b[0xAC], "03000", 5);                         // fade
  memcpy(&b[0xB1], "Fuzz author", 11);
  uint8_t *ram = &b[0x100];
  uint8_t *dsp = &b[0x10100];
  // the program: loop for ever
  ram[0x200] = 0x2F;
  ram[0x201] = 0xFE;
  // the sample directory at 0x1000, one BRR block at 0x2000 that loops on itself
  ram[0x1000] = 0x00; ram[0x1001] = 0x20; ram[0x1002] = 0x00; ram[0x1003] = 0x20;
  ram[0x2000] = 0xC3;
  for (int i = 1; i < 9; i++) ram[0x2000 + i] = (uint8_t)(i & 1 ? 0x7F : 0x81);
  dsp[0x0C] = 0x7F; dsp[0x1C] = 0x7F;      // main volume
  dsp[0x5D] = 0x10;                        // DIR
  dsp[0x6C] = 0x20;                        // FLG: echo off
  dsp[0x7D] = 0;                           // EDL
  const int voices = 1 + r.below(8);
  uint32_t kon = 0;
  for (int v = 0; v < voices; v++) {
    uint8_t *vr = dsp + v * 0x10;
    vr[0] = 0x40; vr[1] = 0x40;            // volume
    vr[2] = (uint8_t)(0x00 + v * 0x13); vr[3] = (uint8_t)(0x04 + r.below(8));  // pitch
    vr[4] = 0;                             // SRCN
    vr[5] = 0x8F; vr[6] = 0xE0;            // ADSR
    vr[7] = 0;
    kon |= 1u << v;
  }
  dsp[0x4C] = (uint8_t)kon;
  if (r.chance(40) && !g_plain) dsp[0x2D] = (uint8_t)r.next();  // pitch modulation
  if (r.chance(40) && !g_plain) dsp[0x3D] = (uint8_t)r.next();  // noise
  if (r.chance(30) && !g_plain) {                               // echo on, with a buffer
    dsp[0x6C] = 0x00; dsp[0x7D] = (uint8_t)r.below(16); dsp[0x6D] = (uint8_t)r.below(256); dsp[0x2C] = 0x40; dsp[0x3C] = 0x40; dsp[0x4D] = 0xFF;
    for (int i = 0; i < 8; i++) dsp[0x0F + i * 0x10] = (uint8_t)r.next();
  }
  // the random part of the program (and of the sample and the tables)
  {
    Bytes ramv(ram, ram + 0x10000);
    chaos(r, ramv, 0x202, 0x1000);
    chaos(r, ramv, 0x2000, 0x2100);
    memcpy(ram, ramv.data(), 0x10000);
  }
  return b;
}
static const Field SPC_FIELDS[] = {{0x21, 3}, {0x24, 1}, {0x25, 2}, {0x27, 1}, {0x28, 1}, {0x29, 1}, {0x2A, 1}, {0x2B, 1}, {0xA9, 3}, {0xAC, 4}, {0x100, 0x200}, {0x10100, 0x80}, {0x10180, 0x40}};

// ---------------------------------------------------------------- GBS (the Game Boy's CPU)

static Bytes make_gbs(Rng &r) {
  Bytes b;
  put_str(b, "GBS", 3);
  put8(b, 1);
  put8(b, 1 + r.below(4));  // track count
  put8(b, 1);               // first track
  put_le16(b, 0x0400);      // load
  put_le16(b, 0x0400);      // init
  put_le16(b, 0x0440);      // play
  put_le16(b, 0xFFFE);      // sp
  put8(b, r.chance(50) ? 0 : r.below(256));  // timer modulo
  put8(b, r.chance(50) ? 0 : r.below(256));  // timer control
  put_str(b, "Fuzz game", 32);
  put_str(b, "Fuzz author", 32);
  put_str(b, "Fuzz copyright", 32);
  // LD A,0x80; LDH (0x26),A; LD A,0x77; LDH (0x24),A; LD A,0xFF; LDH (0x25),A; LD A,0x80; LDH (0x11),A; LD A,0xF0; LDH (0x12),A;
  // LD A,0; LDH (0x13),A; LD A,0x87; LDH (0x14),A; RET
  static const uint8_t init[] = {0x3E, 0x80, 0xE0, 0x26, 0x3E, 0x77, 0xE0, 0x24, 0x3E, 0xFF, 0xE0, 0x25, 0x3E, 0x80, 0xE0, 0x11, 0x3E, 0xF0, 0xE0, 0x12, 0x3E, 0x00, 0xE0, 0x13, 0x3E, 0x87, 0xE0, 0x14, 0xC9};
  Bytes d(0x1000, 0x00);
  memcpy(&d[0], init, sizeof(init));
  d[0x40] = 0xC9;
  chaos(r, d, 0x1D, 0x1000);
  put_bytes(b, d.data(), d.size());
  return b;
}
static const Field GBS_FIELDS[] = {{3, 1}, {4, 1}, {5, 1}, {6, 2}, {8, 2}, {10, 2}, {12, 2}, {14, 1}, {15, 1}};

// ---------------------------------------------------------------- HES (the HuC6280)

static Bytes make_hes(Rng &r) {
  Bytes b;
  put_str(b, "HESM", 4);
  put8(b, 0);
  put8(b, 0);          // first track
  put_le16(b, 0x4000); // init
  static const uint8_t banks[8] = {0xFF, 0xF8, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05};
  put_bytes(b, banks, 8);
  put_str(b, "DATA", 4);
  Bytes d(0x2000 * (1 + r.below(3)), 0xEA);
  // select channel 0 (STA $0800), the balance (STA $0801), the control off (STA $0804) so that the waveform can be written (STA $0806 32 times),
  // the period (STA $0802 and $0803), the channel's balance (STA $0805), the control on with the volume (STA $0804), RTS
  Bytes code;
  auto store = [&](uint32_t value, uint32_t addr) { put8(code, 0xA9); put8(code, value); put8(code, 0x8D); put_le16(code, addr); };
  store(0x00, 0x0800);
  store(0xFF, 0x0801);
  store(0x00, 0x0804);
  for (int k = 0; k < 32; k++) store(k < 16 ? 0x1F : 0x00, 0x0806);
  store(0xE8, 0x0802);
  store(0x01, 0x0803);
  store(0xFF, 0x0805);
  store(0x9F, 0x0804);
  put8(code, 0x60);
  memcpy(&d[0], code.data(), code.size());
  chaos(r, d, code.size(), d.size());
  put_le32(b, (uint32_t)d.size());
  put_le32(b, 0);  // addr
  put_le32(b, 0);
  put_bytes(b, d.data(), d.size());
  return b;
}
static const Field HES_FIELDS[] = {{4, 1}, {5, 1}, {6, 2}, {8, 8}, {16, 4}, {20, 4}, {24, 4}};

// ---------------------------------------------------------------- AY (the Z80)

static Bytes make_ay(Rng &r) {
  Bytes b;
  const int tracks = 1 + r.below(3);
  put_str(b, "ZXAYEMUL", 8);
  put8(b, 0);
  put8(b, 0);
  put_le16(b, 0);
  // 12 author (rel), 14 comment (rel), 16 max track, 17 first, 18 track list (rel)
  const size_t author_at = b.size();
  put_be16(b, 0); put_be16(b, 0);
  put8(b, tracks - 1);
  put8(b, 0);
  const size_t list_at = b.size();
  put_be16(b, 0);
  // the strings
  const size_t author = b.size(); put_bytes(b, (const uint8_t *)"Author\0", 7);
  const size_t comment = b.size(); put_bytes(b, (const uint8_t *)"Comment\0", 8);
  const size_t song = b.size(); put_bytes(b, (const uint8_t *)"Song\0", 5);
  // the code
  static const uint8_t init[] = {0x01, 0xFD, 0xFF, 0x3E, 0x00, 0xED, 0x79, 0x06, 0xBF, 0x3E, 0xFE, 0xED, 0x79,
                                  0x06, 0xFF, 0x3E, 0x07, 0xED, 0x79, 0x06, 0xBF, 0x3E, 0x38, 0xED, 0x79,
                                  0x06, 0xFF, 0x3E, 0x08, 0xED, 0x79, 0x06, 0xBF, 0x3E, 0x0F, 0xED, 0x79, 0xC9};
  Bytes code(init, init + sizeof(init));
  code.resize(0x100, 0xC9);
  chaos(r, code, 0x26, 0x100);
  const size_t code_at = b.size();
  put_bytes(b, code.data(), code.size());
  // the track list
  const size_t list = b.size();
  std::vector<size_t> data_at;
  for (int t = 0; t < tracks; t++) {
    put_be16(b, (uint32_t)(song - b.size()));          // name, relative to this field
    data_at.push_back(b.size());
    put_be16(b, 0);                                    // data (patched)
  }
  // per track: 14 bytes, then 6 bytes (sp init play), then blocks
  for (int t = 0; t < tracks; t++) {
    const size_t d = b.size();
    put_be16(b, 0); put_be16(b, 0);                    // unknown
    put_be16(b, 50 * (5 + t));                         // length in frames
    put_be16(b, 50);                                   // fade
    put8(b, 0); put8(b, 0);                            // a ... flags
    const size_t more_ref = b.size(); put_be16(b, 0);  // -> more data
    const size_t blocks_ref = b.size(); put_be16(b, 0);// -> blocks
    const size_t more = b.size();
    put_be16(b, 0xF000); put_be16(b, 0x8000); put_be16(b, r.chance(60) ? 0 : 0x8080);
    const size_t blocks = b.size();
    put_be16(b, 0x8000);                               // addr
    put_be16(b, (uint32_t)code.size());
    const size_t ptr_ref = b.size(); put_be16(b, 0);   // -> data
    put_be16(b, 0);                                    // end
    put_be16(b, 0); put_be16(b, 0);
    auto rel = [](size_t from, size_t to) { return (uint32_t)((int)to - (int)from) & 0xFFFF; };
    b[more_ref] = (uint8_t)(rel(more_ref, more) >> 8); b[more_ref + 1] = (uint8_t)rel(more_ref, more);
    b[blocks_ref] = (uint8_t)(rel(blocks_ref, blocks) >> 8); b[blocks_ref + 1] = (uint8_t)rel(blocks_ref, blocks);
    b[ptr_ref] = (uint8_t)(rel(ptr_ref, code_at) >> 8); b[ptr_ref + 1] = (uint8_t)rel(ptr_ref, code_at);
    b[data_at[t]] = (uint8_t)(rel(data_at[t], d) >> 8); b[data_at[t] + 1] = (uint8_t)rel(data_at[t], d);
  }
  auto rel = [](size_t from, size_t to) { return (uint32_t)((int)to - (int)from) & 0xFFFF; };
  b[author_at] = (uint8_t)(rel(author_at, author) >> 8); b[author_at + 1] = (uint8_t)rel(author_at, author);
  b[author_at + 2] = (uint8_t)(rel(author_at + 2, comment) >> 8); b[author_at + 3] = (uint8_t)rel(author_at + 2, comment);
  b[list_at] = (uint8_t)(rel(list_at, list) >> 8); b[list_at + 1] = (uint8_t)rel(list_at, list);
  return b;
}
static const Field AY_FIELDS[] = {{8, 1}, {9, 1}, {12, 2}, {14, 2}, {16, 1}, {17, 1}, {18, 2}};

// ---------------------------------------------------------------- SAP (text lines, then blocks of the 6502)

static Bytes make_sap(Rng &r) {
  Bytes b;
  auto line = [&](const char *s) { put_bytes(b, (const uint8_t *)s, strlen(s)); put8(b, 0x0D); put8(b, 0x0A); };
  line("SAP");
  line("AUTHOR \"Fuzz author\"");
  line("NAME \"Fuzz name\"");
  line("DATE \"2026\"");
  if (r.chance(50)) line("SONGS 3");
  if (r.chance(30)) line("STEREO");
  const bool type_c = r.chance(25);
  line(type_c ? "TYPE C" : "TYPE B");
  if (r.chance(40)) line("FASTPLAY 156");
  line("INIT 0600");
  line(type_c ? "PLAYER 0700" : "PLAYER 0640");
  if (type_c) line("MUSIC 0800");
  put8(b, 0xFF); put8(b, 0xFF);
  // a block 0x0600-0x07FF: init sets POKEY (AUDF1 D200, AUDC1 D201, AUDCTL D208, SKCTL D20F), play changes the pitch
  Bytes code(0x200, 0xEA);
  static const uint8_t init[] = {0xA9, 0x00, 0x8D, 0x08, 0xD2, 0xA9, 0x03, 0x8D, 0x0F, 0xD2, 0xA9, 0x40, 0x8D, 0x00, 0xD2, 0xA9, 0xAF, 0x8D, 0x01, 0xD2, 0x60};
  memcpy(&code[0], init, sizeof(init));
  static const uint8_t play[] = {0xEE, 0x00, 0xD2, 0x60};
  memcpy(&code[0x40], play, sizeof(play));
  if (type_c) { code[0x100] = 0x60; code[0x103] = 0x60; code[0x106] = 0x60; }
  chaos(r, code, 0x15, 0x200);
  put_le16(b, 0x0600);
  put_le16(b, 0x0600 + (uint32_t)code.size() - 1);
  put_bytes(b, code.data(), code.size());
  return b;
}
static const Field SAP_FIELDS[] = {{0, 5}, {5, 8}, {13, 8}, {21, 8}, {29, 8}, {37, 8}, {45, 8}, {60, 8}, {80, 8}};

// ---------------------------------------------------------------- the seeds and the damage

static Bytes make_seed(Rng &r, int *format) {
  int f = 1 + (int)r.below(7);
  if (*format > 0) f = *format;
  *format = f;
  switch (f) {
    case F_NSF: return make_nsf(r);
    case F_NSFE: return make_nsfe(r);
    case F_HES: return make_hes(r);
    case F_SPC: return make_spc(r);
    case F_GBS: return make_gbs(r);
    case F_AY: return make_ay(r);
    default: return make_sap(r);
  }
}

static const uint32_t SPECIAL[] = {0, 1, 2, 3, 7, 8, 0x7F, 0x80, 0xFF, 0x100, 0x1FF, 0x7FFF, 0x8000, 0x8001, 0xFFFE, 0xFFFF, 0x10000, 0x7FFFFFFF, 0x80000000u, 0xFFFFFFFEu, 0xFFFFFFFFu};

static void set_field(Rng &r, Bytes &b, uint32_t at, uint32_t width, uint32_t v) {
  if (at >= b.size()) return;
  for (uint32_t i = 0; i < width && at + i < b.size(); i++) b[at + i] = (uint8_t)(v >> (8 * (i % 4)));
  (void)r;
}

static void field_damage(Rng &r, Bytes &b, int f) {
  const Field *table = nullptr;
  size_t n = 0;
  switch (f) {
    case F_NSF: table = NSF_FIELDS; n = sizeof(NSF_FIELDS) / sizeof(Field); break;
    case F_HES: table = HES_FIELDS; n = sizeof(HES_FIELDS) / sizeof(Field); break;
    case F_SPC: table = SPC_FIELDS; n = sizeof(SPC_FIELDS) / sizeof(Field); break;
    case F_GBS: table = GBS_FIELDS; n = sizeof(GBS_FIELDS) / sizeof(Field); break;
    case F_AY: table = AY_FIELDS; n = sizeof(AY_FIELDS) / sizeof(Field); break;
    case F_SAP: table = SAP_FIELDS; n = sizeof(SAP_FIELDS) / sizeof(Field); break;
    default: break;
  }
  if (n == 0) {
    // NSFE: the chunk sizes and tags are where its structure is: walk them and damage one
    size_t at = 4;
    std::vector<size_t> at_sizes;
    while (at + 8 <= b.size() && at_sizes.size() < 32) {
      at_sizes.push_back(at);
      const uint32_t size = b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | ((uint32_t)b[at + 3] << 24);
      if (size > b.size()) break;
      at += 8 + size;
    }
    if (at_sizes.empty()) return;
    const size_t chosen = at_sizes[r.below((uint32_t)at_sizes.size())];
    if (r.chance(70)) set_field(r, b, (uint32_t)chosen, 4, SPECIAL[r.below(sizeof(SPECIAL) / 4)]);
    else set_field(r, b, (uint32_t)chosen + 4, 4, r.next());
    return;
  }
  const Field &fld = table[r.below((uint32_t)n)];
  uint32_t w = fld.width > 4 ? 1 + r.below(4) : fld.width;
  set_field(r, b, fld.at + (fld.width > 4 ? r.below(fld.width) : 0), w, r.chance(70) ? SPECIAL[r.below(sizeof(SPECIAL) / 4)] : (uint32_t)r.next());
}

static void mutate(Rng &r, Bytes &b, int f) {
  const int rounds = r.chance(70) ? 1 : 2 + r.below(2);
  for (int k = 0; k < rounds; k++) {
    // field damage 30%, cut 10%, the code 30%, anywhere 10%, copy 10%, lengthen 10%
    static const uint8_t KIND[10] = {0, 0, 0, 3, 4, 4, 4, 5, 6, 7};
    switch (KIND[r.below(10)]) {
      case 0:
        field_damage(r, b, f);
        break;
      case 3:  // cut
        if (!b.empty()) {
          static const size_t cuts[] = {0, 1, 3, 4, 5, 8, 16, 0x10, 0x14, 0x20, 0x70, 0x80, 0x100, 0x180, 0x200, 0x10000, 0x10100, 0x10180, 0x101FF};
          size_t at = r.chance(60) ? cuts[r.below(sizeof(cuts) / sizeof(cuts[0]))] : r.below((uint32_t)b.size());
          if (at < b.size()) b.resize(at ? at : 1);
        }
        break;
      case 4:  // random bytes of the part after the header
        if (b.size() > 8) {
          const size_t from = r.chance(50) ? b.size() / 2 : 8;
          const uint32_t n = 1 + r.below(64);
          for (uint32_t i = 0; i < n; i++) b[from + r.below((uint32_t)(b.size() - from))] = (uint8_t)r.next();
        }
        break;
      case 5:  // random bytes anywhere
        if (!b.empty()) {
          const uint32_t n = 1 + r.below(16);
          for (uint32_t i = 0; i < n; i++) b[r.below((uint32_t)b.size())] = (uint8_t)r.next();
        }
        break;
      case 6:  // a part copied over another
        if (b.size() > 32) {
          const size_t n = 1 + r.below(64), from = r.below((uint32_t)(b.size() - n)), to = r.below((uint32_t)(b.size() - n));
          memmove(&b[to], &b[from], n);
        }
        break;
      default:  // lengthened: a part repeated, or a tail of random bytes
        if (b.size() < 0x400000) {
          if (r.chance(50) && b.size() > 16) {
            const size_t n = 1 + r.below(0x400 < (uint32_t)b.size() ? 0x400 : (uint32_t)b.size() - 1);
            const size_t from = r.below((uint32_t)(b.size() - n));
            Bytes part(b.begin() + from, b.begin() + from + n);
            b.insert(b.end(), part.begin(), part.end());
          } else {
            const uint32_t n = 1 + r.below(0x400);
            for (uint32_t i = 0; i < n; i++) b.push_back((uint8_t)r.next());
          }
        }
        break;
    }
  }
}
