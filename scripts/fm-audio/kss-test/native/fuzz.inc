// The fuzz of harness.c (included there): KSS songs the engine must survive, and calls it must refuse.
//
//   harness fuzz --seed S --count N [--seeds A.kss,B.mgs,...] [--structured PERCENT] [--drivers DIR] [--frames K]
//
// A case: a song (a damaged copy of a seed song, a KSS file whose Z80 code writes the registers of the chips and switches banks and
// jumps about, one of the files of the formats that go with a driver (MGS, MPK, OPX, BGM, MoonBlaster's), or bytes); a handful of
// calls with sizes that are right, wrong and absurd; the file a song names; the mask; and pointers the module did not give out.
// --structured PERCENT is the share of the cases made of Z80 code and of the structures of the formats (the rest damages the seeds
// and makes noise). The sanitizers say what goes wrong; a hang is the caller's timeout.

static uint32_t fz_state;
static uint32_t rnd(void) {
  fz_state += 0x6d2b79f5u;
  uint32_t t = fz_state;
  t = (t ^ (t >> 15)) * (1u | t);
  t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
  return t ^ (t >> 14);
}
static uint32_t below(uint32_t n) { return n ? rnd() % n : 0; }

static void put16(uint8_t *d, uint32_t at, uint32_t v) {
  d[at] = (uint8_t)v;
  d[at + 1] = (uint8_t)(v >> 8);
}

enum { SONG_BUF = 0x24000 };

// ---------------------------------------------------------------- Z80 code

// the ports a song writes: the chips', the bank switch, the song's own (0x40 to 0x44), the DAC, and any
static uint8_t pick_port(void) {
  static const uint8_t ports[] = {0xa0, 0xa1, 0xa0, 0xa1, 0x7c, 0x7d, 0x7c, 0x7d, 0xf0, 0xf1, 0xc0, 0xc1, 0xc0, 0xc1, 0x7e, 0x7f, 0x06, 0xfe, 0xfe,
                                  0x40, 0x41, 0x42, 0x43, 0x44, 0xaa, 0xab, 0xa2};
  return below(6) ? ports[below(sizeof(ports))] : (uint8_t)rnd();
}

static uint16_t pick_addr(void) {
  switch (below(12)) {
  case 0: return 0x9000;
  case 1: return 0xb000;
  case 2: return 0xbffe;
  case 3: return (uint16_t)(0x9800 + below(0x100));
  case 4: return (uint16_t)(0xb800 + below(0x100));
  case 5: return (uint16_t)(0x5000 + below(0x1000));
  case 6: return (uint16_t)(0x6000 + below(0x2000));
  case 7: return (uint16_t)(0xc000 + below(0x4000));
  case 8: return (uint16_t)(0x7ff0 + below(16));
  default: return (uint16_t)rnd();
  }
}

// A few instructions of Z80: writes to the chips, to memory, jumps, loops, the block instructions, and bytes.
static void gen_z80(uint8_t *d, uint32_t *at, uint32_t limit, uint32_t base) {
  while (*at + 16 < limit) {
    const uint32_t roll = below(100);
    uint8_t *p = d + *at;
    if (roll < 28) {  // a chip register: LD A,r  OUT (a),A  LD A,v  OUT (d),A
      static const uint8_t pairs[][2] = {{0xa0, 0xa1}, {0x7c, 0x7d}, {0xc0, 0xc1}, {0xf0, 0xf1}};
      const uint8_t *pr = pairs[below(4)];
      uint8_t reg = (uint8_t)(below(3) ? below(0x40) : rnd());
      if (pr[0] == 0xc0 && below(2)) reg = (uint8_t)(0x07 + below(0x10));  // the ADPCM's
      p[0] = 0x3e; p[1] = reg; p[2] = 0xd3; p[3] = pr[0]; p[4] = 0x3e; p[5] = (uint8_t)rnd(); p[6] = 0xd3; p[7] = pr[1];
      *at += 8;
    } else if (roll < 38) {  // a byte to the SN76489 / a port
      p[0] = 0x3e; p[1] = (uint8_t)rnd(); p[2] = 0xd3; p[3] = pick_port();
      *at += 4;
    } else if (roll < 52) {  // a byte to memory (the SCC's addresses, the bank registers, the DAC)
      const uint16_t a = pick_addr();
      p[0] = 0x3e; p[1] = (uint8_t)(below(3) ? below(0x40) : rnd()); p[2] = 0x32; p[3] = (uint8_t)a; p[4] = (uint8_t)(a >> 8);
      *at += 5;
    } else if (roll < 58) {  // a block instruction: LD HL,nn  LD DE,nn  LD BC,nn  LDIR / LDDR / OTIR / INIR ...
      static const uint8_t blocks[] = {0xb0, 0xb8, 0xb3, 0xbb, 0xb2, 0xba, 0xb1, 0xb9};
      const uint16_t hl = (uint16_t)(below(2) ? base + below(0x400) : rnd()), de = pick_addr();
      p[0] = 0x21; put16(p, 1, hl); p[3] = 0x11; put16(p, 4, de); p[6] = 0x01; put16(p, 7, below(4) ? below(0x300) : rnd());
      p[9] = 0xed; p[10] = blocks[below(sizeof(blocks))];
      *at += 11;
    } else if (roll < 68) {  // a jump
      switch (below(6)) {
      case 0: p[0] = 0xc3; put16(p, 1, below(2) ? base + below(0x800) : rnd()); *at += 3; break;
      case 1: p[0] = 0x18; p[1] = (uint8_t)rnd(); *at += 2; break;
      case 2: p[0] = 0x10; p[1] = (uint8_t)rnd(); *at += 2; break;
      case 3: p[0] = 0xcd; put16(p, 1, below(2) ? base + below(0x800) : rnd()); *at += 3; break;
      case 4: p[0] = (uint8_t)(0xc7 | (below(8) << 3)); *at += 1; break;  // RST
      default: p[0] = 0xc9; *at += 1; break;
      }
    } else if (roll < 74) {  // the CPU's own: HALT, DI, EI, IM, the stack
      static const uint8_t own[] = {0x76, 0xf3, 0xfb, 0xe5, 0xd5, 0xc5, 0xf5, 0xe1, 0xd1, 0xc1, 0xf1, 0x08, 0xd9, 0xe3, 0xf9};
      if (below(4) == 0) { p[0] = 0x31; put16(p, 1, rnd()); *at += 3; }
      else if (below(4) == 0) { p[0] = 0xed; p[1] = (uint8_t)(0x46 + 8 * below(4)); *at += 2; }
      else { p[0] = own[below(sizeof(own))]; *at += 1; }
    } else if (roll < 78) {  // a read of a port
      p[0] = 0xdb; p[1] = pick_port(); *at += 2;
    } else if (roll < 84) {  // a prefix and a byte (DD FD ED CB)
      static const uint8_t prefixes[] = {0xdd, 0xfd, 0xed, 0xcb, 0xdd, 0xfd};
      p[0] = prefixes[below(sizeof(prefixes))]; p[1] = (uint8_t)rnd(); p[2] = (uint8_t)rnd(); *at += 3;
    } else if (roll < 88) {  // a run of one prefix
      const uint32_t n = 1 + below(12);
      memset(p, below(2) ? 0xdd : 0xfd, n);
      *at += n;
    } else {
      p[0] = (uint8_t)rnd();
      *at += 1;
    }
  }
}

// ---------------------------------------------------------------- the songs

// A KSS file: a header of the format (the first 0x10 bytes of KSCC, and the extra header of KSSX), Z80 code, and banks.
static uint32_t make_kss(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  const int kssx = below(4) != 0;
  memcpy(d, below(30) ? (kssx ? "KSSX" : "KSCC") : "KSC?", 4);
  static const uint16_t loads[] = {0x4000, 0x4000, 0x0100, 0x8000, 0x6000, 0xc000, 0x0000, 0xfff0, 0x7f00};
  const uint16_t load = below(5) ? loads[below(sizeof(loads) / sizeof(loads[0]))] : (uint16_t)rnd();
  uint32_t body = below(4) ? 0x100 + below(0x1000) : below(0x10000);
  if (body > 0xffff) body = 0xffff;
  const uint32_t extra = !kssx ? 0 : below(8) ? 0x10 : below(256);
  uint32_t at = 0x10 + extra;
  put16(d, 4, load);
  put16(d, 6, body);
  put16(d, 8, below(6) ? load + below(0x100) : rnd());
  put16(d, 10, below(6) ? load + 0x100 + below(0x100) : rnd());
  d[0xc] = (uint8_t)(below(3) == 0 ? rnd() : below(3));
  const uint32_t banks = below(3) == 0 ? below(10) : below(60) == 0 ? 127 : 0;
  d[0xd] = (uint8_t)(banks | (below(3) == 0 ? 0x80 : 0));
  d[0xe] = (uint8_t)extra;
  // flags: the valid ones most of the time; the mode of the SN76489, MSX-AUDIO, RAM, PAL, FM
  d[0xf] = (uint8_t)(below(8) ? (below(2) ? (0x02 | (below(0x10) & 0x0d) | (below(2) ? 0x40 : 0)) : (below(0x20) | (below(2) ? 0x40 : 0))) : rnd());
  if (extra >= 0x10) {
    put16(d, 0x18, below(4) ? 0 : below(8));
    put16(d, 0x1a, below(4) ? below(4) : below(300));
    for (int k = 0; k < 4; k++) d[0x1c + k] = (uint8_t)(below(3) ? 0 : rnd());
  }
  const uint32_t code_at = at;
  gen_z80(d, &at, at + (below(3) ? 0x100 : 0x400), load);
  // the init and play routines: code at the addresses the header says, and the rest is data or more code
  if (below(2)) memset(d + at, 0, 0x10);
  const uint32_t routine2 = code_at + 0x100;
  uint32_t at2 = routine2 < SONG_BUF - 0x1000 ? routine2 : code_at;
  if (at2 > at) at = at2;
  gen_z80(d, &at, at + 0x200, load);
  while (at < 0x10 + extra + body && at < SONG_BUF - 0x6000) d[at++] = (uint8_t)(below(3) ? 0 : rnd());
  if (at < 0x10 + extra + body) at = 0x10 + extra + body;
  if (at > SONG_BUF - 0x20000) at = SONG_BUF - 0x20000;
  // banks: pieces of data (or of code that switches banks)
  const uint32_t bank_bytes = (d[0xd] & 0x80) ? 0x2000 : 0x4000;
  const uint32_t keep = banks > 3 ? 3 : banks;
  for (uint32_t b = 0; b < keep; b++) {
    const uint32_t from = at;
    for (uint32_t i = 0; i < bank_bytes && at + 4 < SONG_BUF; i++) d[at++] = (uint8_t)(below(4) ? 0 : rnd());
    if (below(2)) { uint32_t z = from; gen_z80(d, &z, from + 0x100, load); }
  }
  // an INFO block, where the extra header says it is (or says it is somewhere else)
  if (extra >= 0x10 && below(2)) {
    const uint32_t info = at;
    memcpy(d + at, "INFO", 4);
    put16(d, at + 8, below(3) ? below(4) : below(0x10000));
    at += 0x10;
    for (uint32_t k = below(5); k > 0 && at + 40 < SONG_BUF; k--) {
      d[at++] = (uint8_t)rnd(); d[at++] = (uint8_t)rnd();
      for (int q = 0; q < 8; q++) d[at++] = (uint8_t)rnd();
      for (uint32_t q = below(40); q > 0; q--) d[at++] = (uint8_t)(1 + below(255));
      d[at++] = below(10) ? 0 : 1;
    }
    d[0x10] = (uint8_t)(below(8) ? info - 0x10 : rnd());
    d[0x11] = (uint8_t)(below(8) ? (info - 0x10) >> 8 : rnd());
    d[0x12] = (uint8_t)(below(8) ? (info - 0x10) >> 16 : rnd());
    d[0x13] = (uint8_t)(below(8) ? 0 : rnd());
  } else if (extra >= 0x10) {
    put16(d, 0x10, below(3) ? at - 0x10 : rnd());
    d[0x12] = (uint8_t)(below(2) ? 1 : below(256));
    d[0x13] = (uint8_t)(below(4) == 0 ? rnd() : 0);
  }
  return below(10) == 0 ? below(at) : at;
}

// MGS: "MGS", the version, a title that ends at a CR, then Z80 data the driver reads.
static uint32_t make_mgs(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  memcpy(d, "MGS", 3);
  memcpy(d + 3, below(2) ? "3.20" : "2.00", 4);
  d[7] = (uint8_t)rnd();
  uint32_t at = 8;
  for (uint32_t n = below(40); n > 0; n--) d[at++] = (uint8_t)(below(5) ? 0x20 + below(0x5f) : rnd());
  d[at++] = below(10) ? 0x0d : (uint8_t)rnd();
  d[at++] = 0x0a;
  while (at < 0x20 + below(0x400)) d[at++] = (uint8_t)rnd();
  const uint32_t n = below(4) ? below(0x1000) : below(0x6000);
  for (uint32_t i = 0; i < n; i++) d[at++] = (uint8_t)(below(3) ? rnd() : below(0x20));
  return at;
}

// MPK: "MPK" and three digits, title, composer, arranger and memo (each ends at CR LF), then the song.
static uint32_t make_mpk(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  memcpy(d, "MPK", 3);
  memcpy(d + 3, below(2) ? "106" : below(2) ? "103" : "000", 3);
  d[6] = 0x0d; d[7] = 0x0a;
  uint32_t at = 8;
  for (int part = 0; part < 4; part++) {
    for (uint32_t n = below(below(8) ? 40 : 300); n > 0; n--) d[at++] = (uint8_t)(below(5) ? 0x20 + below(0x5f) : rnd());
    d[at++] = below(10) ? 0x0d : (uint8_t)rnd();
    d[at++] = below(10) ? 0x0a : (uint8_t)rnd();
  }
  const uint32_t n = below(4) ? below(0x1000) : below(0x6000);
  for (uint32_t i = 0; i < n; i++) d[at++] = (uint8_t)(below(3) ? rnd() : below(0x20));
  return at;
}

// OPX: the 128-byte header (CR LF at 0x35, 0x6c, 0x7b..; 0x1a at 0x7d), the information block, 12 pointers to the tracks, the music.
static uint32_t make_opx(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  for (int i = 0; i < 0x35; i++) d[i] = (uint8_t)(0x20 + below(0x5f));
  d[0x35] = 0x0d; d[0x36] = 0x0a;
  for (int i = 0x37; i < 0x6c; i++) d[i] = (uint8_t)(0x20 + below(0x5f));
  d[0x6c] = 0x0d; d[0x6d] = 0x0a;
  for (int i = 0x6e; i < 0x7a; i++) d[i] = (uint8_t)(0x20 + below(0x5f));
  memcpy(d + 0x7a, " \r\n\x1a", 4);
  d[0x80] = (uint8_t)rnd(); d[0x82] = (uint8_t)below(64); d[0x84] = (uint8_t)below(64); d[0x85] = (uint8_t)rnd();
  d[0x86] = (uint8_t)below(2);
  for (int i = 0; i < 12; i++) put16(d, 0x87 + 2 * i, below(8) ? 0x9f + below(0x1000) : below(0x4000));
  uint32_t at = 0xa0;
  const uint32_t n = below(4) ? below(0x1000) : below(0x4000);
  for (uint32_t i = 0; i < n; i++) d[at++] = (uint8_t)(below(3) ? rnd() : below(0x20));
  if (below(4) == 0) {  // larger than the 32 KiB the song may fill
    for (uint32_t i = 0; i < 0x8000 && at < SONG_BUF - 0x100; i++) d[at++] = (uint8_t)rnd();
  }
  if (below(3) == 0) d[0] = 4;
  return at;
}

// MuSICA's .bgm: a BSAVE file (0xfe, the base, the end, the start), a loop byte, 17 pointers to the channels' lists of blocks, and the blocks.
static uint32_t make_bgm(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  const uint32_t base = below(4) ? 0x8000 : below(3) ? 0x4000 + below(0xc000) : below(0x10000);
  const uint32_t n = 100 + (below(4) ? below(0x800) : below(0x6000));
  d[0] = 0xfe;
  put16(d, 1, base);
  put16(d, 3, base + n - 1);
  const uint32_t entry = 0x40 + below(8);
  put16(d, 5, base + entry);
  uint32_t p = 7 + entry;  // the loop byte, then 17 pointers
  d[p] = (uint8_t)below(3);
  uint32_t flows = p + 1 + 34;
  if (below(2)) memcpy(d + 0x50, "BTO", 3);
  for (int i = 0; i < 17; i++) {
    if (below(3) == 0) continue;
    put16(d, p + 1 + 2 * i, flows - 7 + base);
    // the list of blocks of the channel: (pointer, repeat) and the end
    for (uint32_t k = below(5); k > 0; k--) { put16(d, flows, (flows + 0x20 + below(0x100) - 7 + base) & 0xffff); d[flows + 2] = (uint8_t)below(4); flows += 3; }
    put16(d, flows, 0);
    flows += 2;
  }
  for (uint32_t i = flows; i < n + 7 && i < SONG_BUF - 0x100; i++) d[i] = (uint8_t)(below(20) == 0 ? 0xff : rnd());
  return below(8) == 0 ? below(n + 7) : n + 7;
}

// MoonBlaster's: no mark; the name says. The title is at 0xcf, the name of its MBK at 0x140.
static uint32_t make_mbm(uint8_t *d) {
  memset(d, 0, SONG_BUF);
  const uint32_t n = 0x200 + below(below(4) ? 0x2000 : 0x9000);
  for (uint32_t i = 0; i < n; i++) d[i] = (uint8_t)(below(3) ? rnd() : below(0x10));
  for (int i = 0; i < 40; i++) d[0xcf + i] = (uint8_t)(below(8) ? 0x20 + below(0x5f) : rnd());
  for (int i = 0; i < 8; i++) d[0x140 + i] = (uint8_t)(below(4) ? 'A' + below(26) : below(8) ? ' ' : rnd());
  return below(30) == 0 ? below(0x300) : n;
}

// A damaged copy of a seed song.
static uint32_t damage(uint8_t *out, const uint8_t *seed, uint32_t len) {
  memset(out, 0, SONG_BUF);
  if (len > SONG_BUF - 0x100) len = SONG_BUF - 0x100;
  memcpy(out, seed, len);
  uint32_t n = len;
  switch (below(9)) {
  case 0: n = 1 + below(len); break;
  case 1: for (int k = 0; k < 24; k++) if (rnd() & 1) out[below(len < 0x20 ? len : 0x20)] = (uint8_t)rnd(); break;  // the header
  case 2: for (uint32_t k = 0, m = 1 + below(40); k < m; k++) out[below(len)] = (uint8_t)rnd(); break;
  case 3: for (uint32_t k = 0, m = 1 + below(8); k < m; k++) out[below(len)] = (uint8_t)(0x80 + below(128)); break;
  case 4: for (uint32_t k = 0, m = below(3000); k < m && n < SONG_BUF - 0x6000; k++) out[n++] = (uint8_t)rnd(); break;  // a tail
  case 5: out[0xc] = (uint8_t)rnd(); out[0xd] = (uint8_t)rnd(); out[0xe] = (uint8_t)rnd(); out[0xf] = (uint8_t)rnd(); break;  // banks, extra header, chips
  case 6: for (int k = 4; k < 12; k++) if (rnd() & 1) out[k] = (uint8_t)rnd(); break;  // the addresses
  case 7: for (uint32_t k = 0x10; k < 0x20 && k < len; k++) if (rnd() & 1) out[k] = (uint8_t)rnd(); break;  // the extra header
  default: { uint32_t z = below(len); gen_z80(out, &z, len < 0x40 ? len : z + 0x40, 0x4000); break; }
  }
  return n;
}

static uint8_t *pool_bytes(uint32_t len, int fill) {
  uint8_t *p = fm98_alloc(len ? len : 1);
  if (!p) return 0;
  for (uint32_t i = 0; i < len; i++) p[i] = fill < 0 ? (uint8_t)rnd() : (uint8_t)fill;
  return p;
}

static uint32_t fuzz_sizes[] = {0, 1, 2, 3, 4, 7, 64, 100, 1023, 1024, 1025, 4095, 4096, 4097, 8191, 8192, 8193, 16384, 16385, 65535, 65536, 0xffffffffu, 0x80000000u};

static int cmd_fuzz(int argc, char **argv) {
  uint32_t seed = 1, count = 100, structured = 70, frames_max = 16384;
  const char *seed_list = 0, *drivers = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--seed") && i + 1 < argc) seed = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--count") && i + 1 < argc) count = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--structured") && i + 1 < argc) structured = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames_max = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--seeds") && i + 1 < argc) seed_list = argv[++i];
    else if (!strcmp(argv[i], "--drivers") && i + 1 < argc) drivers = argv[++i];
    else return 2;
  }
  if (frames_max < 1 || frames_max > 16384) frames_max = 16384;
  fz_state = seed;
  int given = 0;
  if (drivers) {
    given = give_drivers(drivers);
    if (given < 0) return 2;
  }
  uint8_t *seeds[8];
  uint32_t seed_len[8];
  int seed_count = 0;
  if (seed_list) {
    char *copy = strdup(seed_list);
    for (char *tok = strtok(copy, ","); tok && seed_count < 8; tok = strtok(0, ",")) {
      seeds[seed_count] = read_file(tok, &seed_len[seed_count]);
      if (seed_len[seed_count] > 0x10) seed_count++;
    }
    free(copy);
  }
  static uint8_t song[SONG_BUF];
  uint32_t loaded = 0, refused = 0, calls = 0, by_kind[8] = {0};
  uint8_t *state = (uint8_t *)fm98_alloc(464 * 4);
  uint8_t *pcm = fm98_alloc(16384 * 4);
  uint8_t *text = fm98_alloc(1024);
  uint8_t *name = fm98_alloc(32);
  uint8_t *meas = fm98_alloc(16);
  uint8_t *tone = fm98_alloc(44 * 4);
  if (!state || !pcm || !text || !name || !meas || !tone) return 2;
  for (uint32_t c = 0; c < count; c++) {
    uint32_t len;
    int mbm = 0;
    unsigned kind;
    if (seed_count && below(100) >= structured) {
      const uint32_t k = below((uint32_t)seed_count);
      len = damage(song, seeds[k], seed_len[k]);
      kind = 6;
    } else if (below(100) < structured) {
      kind = below(10);
      kind = kind < 4 ? 0 : kind - 3;  // the KSS file is the most of them
      if (kind == 1) len = make_mgs(song);
      else if (kind == 2) len = make_mpk(song);
      else if (kind == 3) len = make_opx(song);
      else if (kind == 4) len = make_bgm(song);
      else if (kind == 5) { len = make_mbm(song); mbm = 1; }
      else len = make_kss(song);
    } else {
      kind = 7;
      len = below(0x2000);
      for (uint32_t i = 0; i < len; i++) song[i] = (uint8_t)rnd();
      if (below(2) && len > 4) memcpy(song, below(2) ? "KSSX" : "KSCC", 4);
    }
    by_kind[kind]++;
    uint8_t *copy = pool_bytes(len ? len : 1, 0);
    if (!copy) continue;
    memcpy(copy, song, len);
    fm98_kss_set_mask(below(4) ? 0 : (uint32_t)rnd(), below(4) ? 0 : (uint32_t)rnd());
    int r = mbm ? fm98_kss_load_mbm(copy, len) : fm98_kss_load(copy, len);
    calls++;
    fm98_free(copy);
    if (r != 0) { refused++; continue; }
    loaded++;
    // the file a song names: the MBK of a MoonBlaster song (and a file for a song that names none)
    if (mbm || below(10) == 0) {
      const uint32_t n = below(3) ? 0x8038 : below(0x9000);
      uint8_t *f = pool_bytes(n ? n : 1, -1);
      if (f) { fm98_kss_load_pcm(below(8) ? 0 : below(5), f, n); fm98_free(f); calls++; }
    }
    const uint32_t blocks = 1 + below(5);
    int song_gone = 0;
    for (uint32_t b = 0; b < blocks && !song_gone; b++) {
      const uint32_t n = below(4) ? 1 + below(frames_max) : fuzz_sizes[below(sizeof(fuzz_sizes) / sizeof(fuzz_sizes[0]))];
      fm98_kss_render((int16_t *)(below(8) ? pcm : pcm + 2), n);
      calls++;
      if (below(4) == 0) { fm98_kss_skip(1 + below(below(4) ? 20000 : 48000 * 5 + 10)); calls++; }
      if (below(3) == 0) { fm98_kss_state((uint32_t *)state, below(8) ? 464 : below(470)); calls++; }
      if (below(4) == 0) { fm98_kss_set_core(below(3), below(3)); calls++; }
      if (below(5) == 0) fm98_kss_set_mask((uint32_t)rnd(), (uint32_t)rnd());
      if (below(14) == 0) {  // a song loaded on top of the song that plays
        len = (seed_count && below(2)) ? damage(song, seeds[0], seed_len[0]) : make_kss(song);
        uint8_t *again = pool_bytes(len ? len : 1, 0);
        if (again) {
          memcpy(again, song, len);
          if (fm98_kss_load(again, len) != 0) song_gone = 1;
          fm98_free(again);
        }
      }
    }
    if (!song_gone) {
      // the readers
      for (uint32_t k = 0; k < 4; k++) fm98_kss_text(k == 0 ? below(24) : k, text, below(4) ? 1024 : below(1100));
      const int tc = fm98_kss_tone_count();
      if (tc > 0) fm98_kss_tone(below((uint32_t)tc + 2), (uint32_t *)tone);
      fm98_kss_pcm_name(below(6), name, below(4) ? 16 : below(20));
      fm98_kss_pcm_status(below(6));
      // the length: short asks mostly (a measure runs the song as fast as the chips go)
      fm98_kss_measure(1 + below(4), below(5) ? 1 + below(300) : below(2) ? 1 + below(0x200000) : 5000, (uint32_t *)meas);
      fm98_kss_measure(below(300), below(0x200000), (uint32_t *)(meas + 1 + below(8)));
      fm98_kss_text(0, text, 0);
    }
    // the drivers, from outside: sizes and pointers that are wrong; the real ones are given again after
    if (drivers && below(25) == 0) {
      const uint32_t n = fuzz_sizes[below(sizeof(fuzz_sizes) / sizeof(fuzz_sizes[0]))];
      uint8_t *f = n <= 20000 ? pool_bytes(n ? n : 1, -1) : 0;
      if (f) { fm98_kss_set_driver(below(8), f, n); fm98_free(f); }
      fm98_kss_set_driver(below(8), (const uint8_t *)&n, 4);
      give_drivers(drivers);
    }
    // pointers the module did not give out (a stack address, a null, the middle of a buffer, past the end)
    int local = 0;
    fm98_kss_render((int16_t *)&local, 100);
    fm98_kss_render(0, 100);
    fm98_kss_render((int16_t *)(pcm + 16384 * 4 - 2), 1);
    fm98_kss_state((uint32_t *)&local, 464);
    fm98_kss_text(0, (uint8_t *)&local, 4);
    fm98_kss_load((const uint8_t *)&local, 4);
    fm98_kss_load_pcm(0, (const uint8_t *)((uintptr_t)text + 1000), 500);
    fm98_kss_set_driver(0, (const uint8_t *)&local, 4);
    fm98_kss_measure(1, 10, (uint32_t *)&local);
    calls += 9;
  }
  printf("fuzz seed %u: %u cases (kss %u, mgs %u, mpk %u, opx %u, bgm %u, mbm %u, damaged %u, noise %u), %u songs loaded, %u refused, %u calls, %d drivers\n", seed,
         count, by_kind[0], by_kind[1], by_kind[2], by_kind[3], by_kind[4], by_kind[5], by_kind[6], by_kind[7], loaded, refused, calls, given);
  return 0;
}
