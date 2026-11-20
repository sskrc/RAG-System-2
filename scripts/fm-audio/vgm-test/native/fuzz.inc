// The fuzz of the register-log engine: damaged songs of the five formats, built to reach into the parsers (fm-music-viewer-f5-2026-11-20.md).
//
// A random file reaches the magic number and stops there. So the files are made of valid songs (the fixtures: `--seeds DIR`, made by
// make_fixtures.py) that are damaged where the format has something to damage:
//   VGM   the header's numbers (clocks with the dual and T6W28 bits, the data offset, the loop offset, the GD3 offset, the end offset, the extra header's
//         offset, the volume and loop fields), the stream (random valid commands of every length class: data blocks with sizes that run past the file, the
//         DAC streams' commands with bank and block numbers out of range, the PCM seeks, the dual-chip commands, the reserved commands), cut short,
//         and as a gzip (stored blocks with the sizes right and wrong; the real streams are the fixtures')
//   S98   the header's offsets, the timer's numbers, the device table (types, clocks, a count too big), the stream (variable syncs of 1 to 6 bytes,
//         commands for devices that are not there)
//   GYM   the stream (every byte value as a command), GYMX's header (loop frame, the unpacked size) with a zlib stream (stored) that is right and wrong
//   DRO   the version, the hardware, the lengths, the codemap, the codes of the data (short and long delays, the second chip)
// and cut, extended, and flipped at random. Each file is loaded, measured, played a little with calls between that do not belong (a render before
// the load, a render with a pointer that is not the module's, a mask, a state), and unloaded. A case that takes more than SLOW_MS is reported.
#include <stdlib.h>

enum { SLOW_MS = 4000 };

struct Rng {
  uint64_t s;
  explicit Rng(uint64_t seed) : s(seed * 0x9E3779B97F4A7C15ull + 0x1234567ull) {}
  uint32_t next() {
    s ^= s << 13;
    s ^= s >> 7;
    s ^= s << 17;
    return (uint32_t)(s >> 16);
  }
  uint32_t below(uint32_t n) { return n ? next() % n : 0; }
  bool chance(uint32_t percent) { return below(100) < percent; }
};

static const uint32_t SPECIAL[] = {0, 1, 2, 3, 0x7f, 0x80, 0xff, 0x100, 0xffff, 0x10000, 0x7fffffff, 0x80000000u, 0xffffffffu, 0x40000000u, 0xc0000000u,
                                   3579545, 7670454, 7987200, 14318180, 0x40000000u | 3579545, 0x80000000u | 8000000, 1000, 100, 144, 72, 0xfffffff0u};

static uint32_t special(Rng &r) { return r.chance(60) ? SPECIAL[r.below(sizeof(SPECIAL) / sizeof(SPECIAL[0]))] : r.next(); }

static void put32(Bytes &b, size_t off, uint32_t v) {
  if (off + 4 > b.size()) return;
  for (int i = 0; i < 4; i++) b[off + i] = (uint8_t)(v >> (8 * i));
}

static void append32(Bytes &b, uint32_t v) {
  for (int i = 0; i < 4; i++) b.push_back((uint8_t)(v >> (8 * i)));
}

static uint32_t get32(const Bytes &b, size_t off) {
  uint32_t v = 0;
  for (int i = 0; i < 4 && off + i < b.size(); i++) v |= (uint32_t)b[off + i] << (8 * i);
  return v;
}

// A gzip member that holds `data` in stored blocks (RFC 1951 block type 0), with `mode`: 0 right, 1 a block length that is wrong, 2 cut, 3 a header flag
// that names fields that are not there, 4 two blocks and the second one short.
static Bytes gzip_stored(const Bytes &data, Rng &r, int mode) {
  Bytes g = {0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3};
  if (mode == 3) g[3] = (uint8_t)(r.next() & 0x1f);
  size_t pos = 0;
  do {
    size_t n = data.size() - pos;
    if (n > 65535) n = 65535;
    if (mode == 4 && n > 1) n = 1 + r.below((uint32_t)n);
    const bool last = pos + n >= data.size();
    g.push_back(last ? 1 : 0);
    uint16_t len = (uint16_t)n, nlen = (uint16_t)~len;
    if (mode == 1) len = (uint16_t)(len + 1 + r.below(100));
    g.push_back((uint8_t)len);
    g.push_back((uint8_t)(len >> 8));
    g.push_back((uint8_t)nlen);
    g.push_back((uint8_t)(nlen >> 8));
    g.insert(g.end(), data.begin() + pos, data.begin() + pos + n);
    pos += n;
  } while (pos < data.size());
  for (int i = 0; i < 8; i++) g.push_back(0);
  if (mode == 2 && g.size() > 12) g.resize(12 + r.below((uint32_t)g.size() - 12));
  return g;
}

static Bytes zlib_stored(const Bytes &data, Rng &r, bool wrong) {
  Bytes g = {0x78, 0x01};
  if (wrong && r.chance(50)) g[1] = (uint8_t)r.next();
  static const int modes[3] = {0, 1, 4};  // (a cut one has no trailer to take off)
  Bytes inner = gzip_stored(data, r, wrong ? modes[r.below(3)] : 0);
  g.insert(g.end(), inner.begin() + 10, inner.end() - 8);
  return g;
}

// ---- VGM

static void vgm_command(Bytes &b, Rng &r, uint32_t file_room) {
  static const uint8_t classes[] = {0x4f, 0x50, 0x30, 0x3f, 0x51, 0x52, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f, 0xa0, 0xa1, 0xa2,
                                    0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf, 0xb0, 0xb3, 0xb4, 0xbf, 0xc0, 0xc4, 0xcf, 0xd0, 0xdf, 0xe1, 0xff};
  const uint32_t k = r.below(100);
  if (k < 30) {  // a write to a chip
    const uint8_t c = classes[r.below(sizeof(classes))];
    b.push_back(c);
    const int n = c == 0x4f || c == 0x50 || c == 0x30 || c == 0x3f ? 1 : (c >= 0xc0 && c <= 0xdf) ? 3 : (c >= 0xe0) ? 4 : 2;
    for (int i = 0; i < n; i++) b.push_back((uint8_t)r.next());
  } else if (k < 50) {  // a wait
    const uint32_t w = r.below(6);
    if (w == 0) b.push_back((uint8_t)(0x70 + r.below(16)));
    else if (w == 1) b.push_back(0x62);
    else if (w == 2) b.push_back(0x63);
    else if (w == 3) b.push_back((uint8_t)(0x80 + r.below(16)));
    else {
      b.push_back(0x61);
      b.push_back((uint8_t)r.next());
      b.push_back((uint8_t)r.next());
    }
  } else if (k < 62) {  // a data block: the size runs past the file, or does not
    b.push_back(0x67);
    b.push_back(r.chance(95) ? 0x66 : (uint8_t)r.next());
    static const uint8_t types[] = {0x00, 0x00, 0x01, 0x03, 0x40, 0x7f, 0x81, 0x82, 0x82, 0x83, 0x88, 0x8f, 0xc0, 0xff};
    b.push_back(types[r.below(sizeof(types))]);
    uint32_t size = r.chance(70) ? r.below(40) : special(r);
    append32(b, size);
    const uint32_t have = size < file_room && size < 512 ? size : r.below(64);
    for (uint32_t i = 0; i < have; i++) b.push_back((uint8_t)r.next());
    if (b.size() > 0 && r.chance(30)) {  // a ROM image block's header: the size of the ROM and the start
      append32(b, special(r));
      append32(b, special(r));
    }
  } else if (k < 72) {  // a whole stream: set up, its data and rate, started, with wild numbers (the separate commands below rarely make one that runs)
    const uint8_t id = (uint8_t)r.below(2);
    b.push_back(0x90); b.push_back(id); b.push_back(0x02); b.push_back(0x00); b.push_back(0x2a);
    b.push_back(0x91); b.push_back(id); b.push_back(r.chance(90) ? 0 : (uint8_t)r.next()); b.push_back(r.chance(70) ? 1 : (uint8_t)r.next()); b.push_back((uint8_t)r.below(3));
    b.push_back(0x92); b.push_back(id); append32(b, r.chance(80) ? 4000 + r.below(190000) : special(r));
    if (r.chance(70)) {
      b.push_back(0x93); b.push_back(id); append32(b, r.chance(50) ? r.below(4096) : special(r));
      static const uint8_t modes[] = {0, 1, 2, 3, 0x11, 0x12, 0x13, 0x81, 0x82, 0x83, 0x91, 0x93};
      b.push_back(modes[r.below(sizeof(modes))]);
      append32(b, r.chance(50) ? r.below(5000) : special(r));
    } else {
      b.push_back(0x95); b.push_back(id); b.push_back((uint8_t)r.below(4)); b.push_back(0); b.push_back((uint8_t)(r.chance(30) ? 0x11 : r.below(2)));
    }
    b.push_back(0x61); b.push_back((uint8_t)r.next()); b.push_back((uint8_t)r.next());
  } else if (k < 82) {  // the DAC stream commands
    const uint32_t c = 0x90 + r.below(6);
    b.push_back((uint8_t)c);
    const int n = c == 0x90 ? 4 : c == 0x91 ? 4 : c == 0x92 ? 5 : c == 0x93 ? 10 : c == 0x94 ? 1 : 4;
    for (int i = 0; i < n; i++) b.push_back(r.chance(40) ? (uint8_t)r.below(3) : (uint8_t)r.next());
    if (c == 0x93) {  // a start: the start in the bank, the mode (the lengths in commands, in ms, to the end; reverse; loop) and the length, all of them wild
      b.resize(b.size() - 10);
      b.push_back((uint8_t)r.below(3));
      append32(b, r.chance(50) ? r.below(4096) : special(r));
      static const uint8_t modes[] = {0, 1, 2, 3, 0x11, 0x12, 0x13, 0x81, 0x82, 0x83, 0x91, 0x93};
      b.push_back(modes[r.below(sizeof(modes))]);
      append32(b, r.chance(50) ? r.below(5000) : special(r));
    }
    if (c == 0x92) {  // a rate that makes writes within the first seconds
      b.resize(b.size() - 5);
      b.push_back((uint8_t)r.below(3));
      append32(b, r.chance(80) ? 4000 + r.below(190000) : special(r));
    }
    if (c == 0x95) {  // a block by number, with the flags
      b.resize(b.size() - 4);
      b.push_back((uint8_t)r.below(3));
      b.push_back((uint8_t)r.below(4));
      b.push_back(r.chance(80) ? 0 : (uint8_t)r.next());
      b.push_back((uint8_t)(r.below(4) == 0 ? 0x11 : r.below(2)));
    }
    if (c == 0x90 && r.chance(60)) {  // a stream to the YM2612's DAC
      b.resize(b.size() - 4);
      b.push_back((uint8_t)r.below(3));
      b.push_back(r.chance(80) ? 0x02 : (uint8_t)r.next());
      b.push_back(0);
      b.push_back(0x2a);
    }
  } else if (k < 88) {  // seeks and RAM writes
    if (r.chance(50)) {
      b.push_back(0xe0);
      append32(b, special(r));
    } else {
      b.push_back(0x68);
      b.push_back(0x66);
      for (int i = 0; i < 10; i++) b.push_back((uint8_t)r.next());
    }
  } else if (k < 94) {  // the reserved and the invalid
    b.push_back((uint8_t)r.next());
  } else {
    b.push_back(0x64);
    for (int i = 0; i < 3; i++) b.push_back((uint8_t)r.next());
  }
}

static Bytes mutate_vgm(const Bytes &seed, Rng &r) {
  Bytes b = seed;
  const uint32_t rounds = 1 + r.below(4);
  for (uint32_t round = 0; round < rounds; round++) {
    const uint32_t k = r.below(100);
    if (k < 35) {  // header numbers
      const uint32_t fields = 1 + r.below(4);
      for (uint32_t i = 0; i < fields; i++) {
        static const uint32_t offs[] = {0x04, 0x08, 0x0c, 0x10, 0x14, 0x18, 0x1c, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x34, 0x38, 0x40, 0x44, 0x48, 0x4c, 0x50, 0x54, 0x58, 0x5c,
                                        0x60, 0x68, 0x6c, 0x70, 0x74, 0x78, 0x7c, 0x80, 0x84, 0x88, 0x9c, 0xa4, 0xb0, 0xb4, 0xbc};
        size_t off = offs[r.below(sizeof(offs) / sizeof(offs[0]))];
        uint32_t v = special(r);
        if (off == 0x34 || off == 0x14 || off == 0x1c || off == 0xbc) {
          if (r.chance(60)) v = r.below((uint32_t)b.size() + 16);
        }
        if (off == 0x08 && r.chance(70)) v = 0x100 + r.below(0x80);
        if (off == 0x78 || off == 0x7c) v = r.below(256) * 0x01010101u;
        put32(b, off, v);
      }
      if (r.chance(30)) {  // an extra header at the end
        const size_t at = b.size();
        for (int i = 0; i < 20; i++) b.push_back((uint8_t)r.next());
        put32(b, 0xbc, (uint32_t)(at - 0xbc));
        put32(b, at + 4, r.below(20));
        put32(b, at + 8, r.below(20));
      }
    } else if (k < 70) {  // the stream
      const size_t start = b.size() > 0x40 ? 0x40 + r.below((uint32_t)b.size() - 0x40) : 0;
      Bytes add;
      const uint32_t n = 1 + r.below(12);
      for (uint32_t i = 0; i < n; i++) vgm_command(add, r, (uint32_t)(b.size() - start));
      const size_t at = start < 0x100 || r.chance(50) ? (b.size() > 0x100 ? 0x100 + r.below((uint32_t)b.size() - 0x100) : b.size()) : start;
      b.insert(b.begin() + (at < b.size() ? at : b.size()), add.begin(), add.end());
    } else if (k < 80) {  // cut
      if (b.size() > 1) b.resize(1 + r.below((uint32_t)b.size() - 1));
    } else if (k < 90) {  // flips
      const uint32_t n = 1 + r.below(8);
      for (uint32_t i = 0; i < n && !b.empty(); i++) b[r.below((uint32_t)b.size())] = (uint8_t)r.next();
    } else {  // the GD3 tag: a length that runs past the file, strings that do not end
      const size_t at = b.size();
      const char *tag = "Gd3 ";
      b.insert(b.end(), tag, tag + 4);
      append32(b, 0x100);
      append32(b, special(r));
      const uint32_t n = r.below(80);
      for (uint32_t i = 0; i < n; i++) b.push_back((uint8_t)r.next());
      put32(b, 0x14, (uint32_t)(at - 0x14));
    }
  }
  return b;
}

// ---- S98

static Bytes mutate_s98(const Bytes &seed, Rng &r) {
  Bytes b = seed;
  const uint32_t rounds = 1 + r.below(4);
  for (uint32_t round = 0; round < rounds; round++) {
    const uint32_t k = r.below(100);
    if (k < 30) {
      static const uint32_t offs[] = {0x04, 0x08, 0x0c, 0x10, 0x14, 0x18, 0x1c, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x34};
      const size_t off = offs[r.below(sizeof(offs) / sizeof(offs[0]))];
      uint32_t v = special(r);
      if (off <= 0x18 && off >= 0x10 && r.chance(60)) v = r.below((uint32_t)b.size() + 8);
      if ((off == 0x04 || off == 0x08) && r.chance(50)) v = r.below(70000);
      if (off == 0x1c && r.chance(60)) v = r.below(20);
      if (off == 0x20 || off == 0x30) v = r.below(20);
      put32(b, off, v);
    } else if (k < 40 && b.size() > 3) {
      b[3] = (uint8_t)(r.chance(70) ? '0' + r.below(10) : r.next());
    } else if (k < 70) {  // commands
      Bytes add;
      const uint32_t n = 1 + r.below(10);
      for (uint32_t i = 0; i < n; i++) {
        const uint32_t c = r.below(10);
        if (c < 5) {
          add.push_back((uint8_t)r.below(40));
          add.push_back((uint8_t)r.next());
          add.push_back((uint8_t)r.next());
        } else if (c < 7) {
          add.push_back(0xff);
        } else if (c < 9) {
          add.push_back(0xfe);
          const uint32_t len = 1 + r.below(6);
          for (uint32_t j = 0; j < len; j++) add.push_back((uint8_t)(r.next() | (j + 1 < len ? 0x80 : 0)));
        } else {
          add.push_back(0xfd);
        }
      }
      const size_t at = b.size() > 0x20 ? 0x20 + r.below((uint32_t)b.size() - 0x20) : b.size();
      b.insert(b.begin() + at, add.begin(), add.end());
    } else if (k < 85) {
      if (b.size() > 1) b.resize(1 + r.below((uint32_t)b.size() - 1));
    } else {
      const uint32_t n = 1 + r.below(8);
      for (uint32_t i = 0; i < n && !b.empty(); i++) b[r.below((uint32_t)b.size())] = (uint8_t)r.next();
    }
  }
  return b;
}

// ---- GYM

static Bytes mutate_gym(const Bytes &seed, Rng &r, bool packed_seed) {
  Bytes b = seed;
  if (packed_seed) {  // GYMX: the header, and the stream rewrapped
    if (b.size() > 0x1ac && r.chance(50)) {
      Bytes raw(b.begin() + 0x1ac, b.end());
      // the seed is a zlib stream: make a stored one of damaged commands
      Bytes cmds;
      const uint32_t n = r.below(60);
      for (uint32_t i = 0; i < n; i++) {
        const uint32_t c = r.below(8);
        if (c < 3) cmds.push_back(0);
        else if (c < 5) { cmds.push_back(1); cmds.push_back((uint8_t)r.next()); cmds.push_back((uint8_t)r.next()); }
        else if (c < 6) { cmds.push_back(2); cmds.push_back((uint8_t)r.next()); cmds.push_back((uint8_t)r.next()); }
        else if (c < 7) { cmds.push_back(3); cmds.push_back((uint8_t)r.next()); }
        else cmds.push_back((uint8_t)r.next());
      }
      Bytes head(b.begin(), b.begin() + 0x1ac);
      const bool lie = r.chance(30);
      put32(head, 0x1a4, r.chance(50) ? r.below(100) : special(r));
      Bytes z = zlib_stored(cmds, r, r.chance(30));
      put32(head, 0x1a8, lie ? special(r) : (uint32_t)z.size());  // the packed size
      b = head;
      b.insert(b.end(), z.begin(), z.end());
    } else {
      if (r.chance(50)) put32(b, 0x1a4, special(r));
      if (r.chance(50)) put32(b, 0x1a8, special(r));
    }
  } else if (r.chance(15)) {  // a GYMX header on a raw stream
    Bytes head(0x1ac, 0);
    memcpy(head.data(), "GYMX", 4);
    put32(head, 0x1a4, r.below(40));
    put32(head, 0x1a8, 0);
    b.insert(b.begin(), head.begin(), head.end());
  }
  const uint32_t rounds = 1 + r.below(4);
  for (uint32_t round = 0; round < rounds && !b.empty(); round++) {
    const uint32_t k = r.below(100);
    if (k < 40) {
      Bytes add;
      const uint32_t n = 1 + r.below(10);
      for (uint32_t i = 0; i < n; i++) {
        const uint32_t c = r.below(10);
        if (c < 3) add.push_back(0);
        else if (c < 6) { add.push_back((uint8_t)(1 + r.below(2))); add.push_back((uint8_t)r.next()); add.push_back((uint8_t)r.next()); }
        else if (c < 8) { add.push_back(3); add.push_back((uint8_t)r.next()); }
        else add.push_back((uint8_t)r.next());
      }
      b.insert(b.begin() + r.below((uint32_t)b.size() + 1), add.begin(), add.end());
    } else if (k < 70) {
      b.resize(1 + r.below((uint32_t)b.size()));
    } else {
      const uint32_t n = 1 + r.below(6);
      for (uint32_t i = 0; i < n && !b.empty(); i++) b[r.below((uint32_t)b.size())] = (uint8_t)r.next();
    }
  }
  return b;
}

// ---- DRO

static Bytes mutate_dro(const Bytes &seed, Rng &r) {
  Bytes b = seed;
  const uint32_t rounds = 1 + r.below(4);
  for (uint32_t round = 0; round < rounds; round++) {
    const uint32_t k = r.below(100);
    if (k < 30) {
      static const uint32_t offs[] = {8, 10, 12, 16, 20, 21, 22, 23, 24, 25};
      const size_t off = offs[r.below(sizeof(offs) / sizeof(offs[0]))];
      if (off < b.size()) {
        if (off == 12 || off == 16) put32(b, off, r.chance(50) ? r.below((uint32_t)b.size() + 8) : special(r));
        else b[off] = (uint8_t)(r.chance(60) ? r.below(4) : r.next());
      }
    } else if (k < 60) {
      Bytes add;
      const uint32_t n = 1 + r.below(10);
      for (uint32_t i = 0; i < n; i++) {
        const uint32_t c = r.below(6);
        if (c < 3) { add.push_back((uint8_t)r.below(6)); add.push_back((uint8_t)r.next()); add.push_back((uint8_t)r.next()); }
        else { add.push_back((uint8_t)r.next()); add.push_back((uint8_t)r.next()); }
      }
      const size_t at = b.size() > 0x18 ? 0x18 + r.below((uint32_t)b.size() - 0x18) : b.size();
      b.insert(b.begin() + at, add.begin(), add.end());
    } else if (k < 80) {
      if (b.size() > 1) b.resize(1 + r.below((uint32_t)b.size() - 1));
    } else {
      const uint32_t n = 1 + r.below(8);
      for (uint32_t i = 0; i < n && !b.empty(); i++) b[r.below((uint32_t)b.size())] = (uint8_t)r.next();
    }
  }
  return b;
}

// ---- the run

static long now_ms() {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (long)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}

static uint64_t g_calls, g_loaded;
static uint64_t g_loaded_by[8], g_cases_by[8];
static int g_kind;

static void play_case(const Bytes &file, Rng &r) {
  // calls that do not belong, before there is a song
  int16_t stack_buf[16];
  uint32_t state_buf[4];
  fmvgm_render((int16_t *)stack_buf, 4);
  fmvgm_state(state_buf, 4);
  fmvgm_load((const uint8_t *)stack_buf, 16, 0);
  uint8_t *p = fmvgm_alloc((uint32_t)(file.empty() ? 1 : file.size()));
  if (!p) return;
  if (!file.empty()) memcpy(p, file.data(), file.size());
  const int rc = fmvgm_load(p, (uint32_t)file.size(), 0);
  fmvgm_free(p);
  g_calls++;
  if (rc < 0) return;
  g_loaded++;
  g_loaded_by[g_kind]++;
  const uint32_t words = (uint32_t)fmvgm_layout(0);
  uint32_t *state = (uint32_t *)fmvgm_alloc(words * 4);
  int16_t *pcm = (int16_t *)fmvgm_alloc(8192 * 4);
  uint8_t *text = fmvgm_alloc(512);
  uint32_t *measure = (uint32_t *)fmvgm_alloc(16);
  for (int line = 0; line < 48; line++) fmvgm_text((uint32_t)line, text, 512);
  if (r.chance(50)) fmvgm_set_mask(r.next(), r.next());
  fmvgm_measure(1 + r.below(4), 50000, measure);
  const uint32_t steps = 1 + r.below(8);
  for (uint32_t i = 0; i < steps; i++) {
    const uint32_t k = r.below(10);
    if (k < 5) fmvgm_render(pcm, 1 + r.below(8192));
    else if (k < 7) fmvgm_skip(1 + r.below(220500));
    else if (k < 8) fmvgm_set_mask(r.next(), r.next());
    else if (k < 9) fmvgm_render((int16_t *)(pcm + 8000), 8192);  // past the buffer: refused
    else fmvgm_measure(r.below(300), r.next(), measure);
    fmvgm_state(state, words);
    g_calls += 2;
  }
  fmvgm_free((uint8_t *)state);
  fmvgm_free((uint8_t *)pcm);
  fmvgm_free(text);
  fmvgm_free((uint8_t *)measure);
  fmvgm_unload();
}

static int fuzz_main(int argc, char **argv) {
  const uint64_t seed = (uint64_t)atoll(arg(argc, argv, "--seed", "1"));
  const long count = atol(arg(argc, argv, "--count", "100"));
  const char *dir = arg(argc, argv, "--seeds", nullptr);
  if (!dir) {
    fprintf(stderr, "--seeds DIR (the fixtures)\n");
    return 2;
  }
  static const char *const names[] = {"ym2612-sn.vgm", "dual-sn-ay.vgm", "pcm.vgm", "opn.vgm", "opna.vgm", "opnb.vgm", "opm.vgm", "opll.vgm", "opl2.vgm", "opl3.vgm",
                                      "unsupported.vgm", "v3.s98", "v1.s98", "raw.gym", "x.gym", "opl2-v1.dro", "dual-v1.dro", "opl2-v2.dro", "ym2612-sn.vgz", "bomb.vgz"};
  std::vector<Bytes> seeds;
  for (const char *n : names) {
    char path[1024];
    snprintf(path, sizeof(path), "%s/%s", dir, n);
    seeds.push_back(read_file(path));
  }
  Rng r(seed);
  long slow = 0;
  for (long i = 0; i < count; i++) {
    const size_t which = r.below((uint32_t)seeds.size());
    const Bytes &s = seeds[which];
    Bytes f;
    if (which < 11) {
      f = mutate_vgm(s, r);
      if (r.chance(20)) f = gzip_stored(f, r, (int)r.below(5));
    } else if (which < 13) {
      f = mutate_s98(s, r);
    } else if (which < 15) {
      f = mutate_gym(s, r, which == 14);
    } else if (which < 18) {
      f = mutate_dro(s, r);
    } else {
      // a real deflate stream (Huffman codes): damaged in the stream, the header, the trailer
      f = s;
      const uint32_t n = (which == 19 && r.chance(60)) ? 0 : 1 + r.below(6);  // the bomb as it is, often
      for (uint32_t j = 0; j < n; j++) {
        const uint32_t k = r.below(10);
        if (k < 3) {  // the header's flags (the optional fields it names are there or not), and a stream that begins after them
          f[3] = (uint8_t)(1u << r.below(5));
          if (r.chance(50)) f.resize(10 + r.below(24));
        } else if (k < 6) f[r.below((uint32_t)f.size())] ^= (uint8_t)(1u << r.below(8));
        else if (k < 8) f[r.below(12)] = (uint8_t)r.next();
        else f.resize(1 + r.below((uint32_t)f.size()));
        if (f.empty()) f.push_back(0x1f);
      }
    }
    if (r.chance(5) && !f.empty()) f.resize(r.below((uint32_t)f.size()));
    g_kind = which < 11 ? 0 : which < 13 ? 1 : which < 15 ? 2 : which < 18 ? 3 : 4;
    g_cases_by[g_kind]++;
    const long t0 = now_ms();
    play_case(f, r);
    const long dt = now_ms() - t0;
    if (dt > SLOW_MS) {
      slow++;
      fprintf(stderr, "slow case %ld: %ld ms (seed %llu)\n", i, dt, (unsigned long long)seed);
    }
  }
  static const char *const kinds[5] = {"vgm", "s98", "gym", "dro", "vgz"};
  for (int k = 0; k < 5; k++) printf("  %s: %llu of %llu loaded\n", kinds[k], (unsigned long long)g_loaded_by[k], (unsigned long long)g_cases_by[k]);
  printf("fuzz seed %llu: %ld cases, %llu loaded, %llu calls, %ld slow\n", (unsigned long long)seed, count, (unsigned long long)g_loaded, (unsigned long long)g_calls, slow);
  return slow ? 1 : 0;
}
