// The fuzz of harness.c (included there): songs the engine must survive, and calls it must refuse, on every chip core.
//
//   harness fuzz --seed S --count N [--seeds A.m,B.m,...] [--chip C --ssg S]
//
// A case: a core (all three in turn unless --chip is given); a song (a damaged copy of a seed song, or a song made of
// random commands, among them the pokes of any register: the LFO, SSG-EG, ADPCM-A and ADPCM-B, the prescaler, the
// timers); a handful of calls with sizes that are right, wrong and absurd; and calls that try to change the core, the
// ROM, the mask and the options while the song plays. The sanitizers say what goes wrong; a hang is the caller's timeout.

static uint32_t fz_state;
static uint32_t rnd(void) {
  fz_state += 0x6d2b79f5u;
  uint32_t t = fz_state;
  t = (t ^ (t >> 15)) * (1u | t);
  t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
  return t ^ (t >> 14);
}
static uint32_t below(uint32_t n) { return n ? rnd() % n : 0; }

// A song of random commands. The header is the one of the format (11 parts, the rhythm table, the tone table); the parts
// are what the driver reads from them.
static uint32_t make_song(uint8_t *out) {
  static const uint8_t special[] = {0xff, 0xfd, 0xfc, 0xef, 0xe0, 0xe1, 0xeb, 0xec, 0xf6, 0xf8, 0xf9, 0xdf, 0xd4, 0xcf, 0xc8, 0xca, 0xcb, 0xf1, 0xf0, 0xee, 0xed};
  uint8_t *d = out + 1;
  memset(out, 0, 0x10000);
  out[0] = 0;
  uint32_t at = 0x1a;
  uint32_t starts[11];
  for (int p = 0; p < 11; p++) {
    starts[p] = at;
    uint32_t n = below(4) ? below(60) : below(400);
    for (uint32_t i = 0; i < n && at < 0xe000; i++) {
      switch (below(5)) {
      case 0: d[at++] = (uint8_t)(((below(8)) << 4) | below(12)); d[at++] = (uint8_t)(below(3) ? 1 + below(48) : below(256)); break;
      case 1: d[at++] = 0xef; d[at++] = (uint8_t)below(256); d[at++] = (uint8_t)below(256); break;
      case 2: d[at++] = special[below(sizeof(special))]; d[at++] = (uint8_t)below(256); d[at++] = (uint8_t)below(256); break;
      case 3: d[at++] = 0x0f; d[at++] = (uint8_t)(1 + below(96)); break;
      default: d[at++] = (uint8_t)below(256); break;
      }
    }
    d[at++] = below(8) ? 0x80 : (uint8_t)below(256);
  }
  for (int p = 0; p < 11; p++) {
    d[2 * p] = (uint8_t)starts[p];
    d[2 * p + 1] = (uint8_t)(starts[p] >> 8);
  }
  d[0x16] = d[0x17] = 0;
  uint32_t tones = at;
  d[0x18] = (uint8_t)tones;
  d[0x19] = (uint8_t)(tones >> 8);
  for (uint32_t t = 0; t < 4; t++) {
    d[at++] = (uint8_t)t;
    for (int i = 0; i < 25; i++) d[at++] = (uint8_t)below(256);
  }
  d[at++] = 0;
  d[at++] = 0xff;
  return at + 1 + below(8) < 0xffff ? at + 1 : 0xfffe;
}

// A damaged copy of a seed song.
static uint32_t damage(uint8_t *out, const uint8_t *seed, uint32_t len) {
  memcpy(out, seed, len);
  uint32_t n = len;
  switch (below(9)) {
  case 0: n = 1 + below(len); break;                                   // cut short
  case 1: for (int k = 0; k < 24; k++) if (rnd() & 1) out[1 + k] = (uint8_t)rnd(); break;  // the header
  case 2: for (uint32_t k = 0, m = 1 + below(40); k < m; k++) out[1 + below(len - 1)] = (uint8_t)rnd(); break;
  case 3: for (uint32_t k = 0, m = 1 + below(8); k < m; k++) out[1 + below(len - 1)] = (uint8_t)(0x80 + below(128)); break;
  case 4: { uint32_t a = 1 + below(len - 6); out[a] = 0xf8; out[a + 1] = 0; out[a + 2] = 0; out[a + 3] = (uint8_t)rnd(); out[a + 4] = (uint8_t)rnd(); break; }
  case 5: for (uint32_t k = 0, m = below(2000); k < m && n < 0xfffe; k++) out[n++] = (uint8_t)rnd(); break;  // a tail
  case 6: out[1 + 2 * below(11)] = 0xff; out[2 + 2 * below(11)] = 0xff; break;  // an offset to the very end of the 64 KiB
  case 7: out[0x19] = 0xff; out[0x1a] = (uint8_t)rnd(); break;                    // the tone table far away
  default: for (uint32_t k = 0, m = 1 + below(20); k < m; k++) { uint32_t a = 1 + 0x1a + below(len > 0x40 ? len - 0x1a - 3 : 1); if (a + 3 < len) { out[a] = 0xef; out[a + 1] = (uint8_t)rnd(); out[a + 2] = (uint8_t)rnd(); } } break;  // pokes
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------
// Structured songs (fm-music-viewer-f3b-2026-11-15.md): a song that is a PMD song by its structure and wrong in what its commands say.
// make_song above is random bytes in the right header; this one writes the header of the format (the 11 parts, the rhythm
// pattern table, the tone table, the memo table) and parts of commands with the operands the driver reads (cmd_len: from the
// tables of fmdriver_pmd.c, the number of bytes of operand a command takes in a part of each kind), with the values that
// matter (0, 1, 0x7f, 0x80, 0xff ...) for the places that divide, shift, index a table or jump: the LFO and its waveforms, the
// PPZ8 (the init of the 8 channels, the loop of a voice), the ADPCM, the pattern table of the rhythm, the loops (0xf6, 0xf8,
// 0xf9, 0xf7), the tempo, the portamento, the FM3 extension, the SSG effects. Files for the PCM slots are made with the same care:
// a PZI whose voice wraps the 32-bit addresses (the 0 remainder of ppz8_loop is one of them), a PVI whose voices follow one another.
enum { ST_FM, ST_SSG, ST_ADPCM, ST_RHYTHM, ST_PPZ8 };
// the bytes of operand of the command 0xff - i, by kind (fm, ssg, adpcm, rhythm, ppz8)
static const uint8_t cmd_len[5][79] = {
  {1,1,1,4,0,2,2,4,2,0,1,0,0,4,1,4,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,1,1,1,1,6,5,1,1,1,1,3,3,2,1,1,2,1,0,1,4,1,2,1,1,1,1,2,1,1,2,16,1,1,1},
  {1,1,1,4,0,2,2,4,2,0,1,0,0,4,1,4,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,1,1,1,1,6,5,1,1,1,1,3,3,6,1,1,2,1,0,1,4,1,2,1,1,1,1,2,1,1,2,16,1,1,1},
  {1,1,1,4,0,2,2,4,2,0,1,0,0,4,1,4,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,1,1,1,1,6,5,1,1,1,1,3,3,6,1,1,2,1,0,1,4,1,2,1,1,1,1,2,1,1,2,16,1,1,1},
  {1,1,1,4,0,2,2,4,2,0,1,0,0,4,1,4,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,1,1,1,1,2,2,1,1,1,1,1,1,6,5,1,1,1,1,3,3,6,1,1,2,1,0,1,4,1,2,1,1,1,1,2,1,1,2,16,1,1,1},
  {1,1,1,4,0,2,2,4,2,0,1,0,0,4,1,4,2,1,1,1,1,1,1,1,1,1,2,1,1,1,1,1,1,1,1,1,1,3,1,1,1,2,2,1,1,1,1,1,1,6,5,1,1,1,1,3,3,6,1,1,2,1,0,1,4,1,2,1,1,1,1,2,1,1,2,16,1,1,1},
};

static uint8_t interesting(void) {
  static const uint8_t v[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 0x0f, 0x10, 0x1f, 0x20, 0x3f, 0x40, 0x7f, 0x80, 0x81, 0xc0, 0xf0, 0xfe, 0xff};
  return below(3) ? v[below(sizeof v)] : (uint8_t)rnd();
}

struct sgen {
  uint8_t *d;           // the data (the file from byte 1)
  uint32_t at;
  uint32_t ppz_start[8];  // where the PPZ8 streams are (0: none)
  uint32_t fm3x_start[3];
  uint32_t tones;       // the number of tones the song has
};

static void put(struct sgen *g, uint32_t b) { if (g->at < 0xe000) g->d[g->at++] = (uint8_t)b; }
static void put16(struct sgen *g, uint32_t v) { put(g, v & 255); put(g, (v >> 8) & 255); }
static uint32_t pick_ptr(struct sgen *g, uint32_t from, int adj) {  // somewhere in the part so far (a jump back), or wild
  uint32_t p;
  switch (below(5)) {
  case 0: p = rnd() & 0xffff; break;
  case 1: p = 0; break;
  case 2: p = 0xffff; break;
  default: p = g->at > from ? from + below(g->at - from + 1) : from; break;
  }
  return (p + (uint32_t)adj) & 0xffff;
}

// one command and its operands
static void gen_cmd(struct sgen *g, int type, uint32_t from, uint32_t cmd) {
  const uint32_t idx = 0xff - cmd;
  uint32_t n = cmd_len[type][idx];
  put(g, cmd);
  switch (cmd) {
  case 0xf8: {  // repeat: count, the place of the counter, the place to go back to (minus 2)
    put(g, below(4) ? 1 + below(4) : interesting());
    put(g, below(3) ? 0 : interesting());
    put16(g, pick_ptr(g, from, -2));
    return;
  }
  case 0xf9: case 0xf7: put16(g, pick_ptr(g, from, below(2) ? 0 : -1)); return;
  case 0xfc: {
    uint32_t v = below(4) == 0 ? 0xff : below(4) == 0 ? 0xfe : below(3) ? below(0xfb) : 0xfb + below(5);
    put(g, v);
    if (v >= 0xfb) put(g, interesting());  // a byte more than the short forms read: the stream goes on from it
    return;
  }
  case 0xc0: {
    static const uint8_t k[] = {0, 1, 2, 0xf7, 0xf8, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff, 0xf6, 0xf5};
    uint32_t v = k[below(sizeof k)];
    put(g, v);
    if (v >= 2) put(g, interesting());
    return;
  }
  case 0xb4:
    if (type == ST_ADPCM) {
      for (int i = 0; i < 8; i++) put16(g, below(8) ? g->ppz_start[i] : (uint32_t)(rnd() & 0xffff));
      return;
    }
    break;
  case 0xc6:
    if (type == ST_FM) {
      for (int i = 0; i < 3; i++) put16(g, below(8) ? g->fm3x_start[i] : (uint32_t)(rnd() & 0xffff));
      return;
    }
    break;
  case 0xce:
    if (type == ST_PPZ8 || type == ST_ADPCM) {  // the loop of a voice: two offsets (a high bit means from the end), and two bytes unused
      static const uint16_t o[] = {0, 1, 2, 0x10, 0x100, 0x7fff, 0x8000, 0x8001, 0xfffe, 0xffff, 0xff00, 0x4000};
      put16(g, below(4) ? o[below(sizeof o / sizeof o[0])] : (uint32_t)(rnd() & 0xffff));
      put16(g, below(4) ? o[below(sizeof o / sizeof o[0])] : (uint32_t)(rnd() & 0xffff));
      put(g, interesting());
      put(g, interesting());
      return;
    }
    break;
  case 0xd4:
    put(g, below(2) ? (uint32_t)(36 + below(8)) : interesting());
    return;
  case 0xf2: case 0xbf:  // an LFO: delay, speed, step, times
    put(g, below(3) ? below(4) : interesting());
    put(g, below(3) ? 1 + below(3) : interesting());
    put(g, interesting());
    put(g, below(3) ? below(6) : interesting());
    return;
  default: break;
  }
  for (uint32_t i = 0; i < n; i++) put(g, interesting());
}

static void gen_stream(struct sgen *g, int type, int kind_fm3) {
  const uint32_t from = g->at;
  uint32_t events = below(5) ? 4 + below(70) : below(5) ? 100 + below(300) : 1 + below(6);
  int did_init = 0;
  if (type == ST_PPZ8) {  // a voice (and with it the loop of the voice), a loop of the channel's own, a note: the places that matter
    put(g, 0xff); put(g, below(4));
    if (below(4) == 0) gen_cmd(g, type, from, 0xce);
    put(g, (below(8) << 4) | below(12)); put(g, 1 + below(48));
  }
  if (type == ST_ADPCM && below(4) != 0) { did_init = 1; gen_cmd(g, type, from, 0xb4); }
  for (uint32_t e = 0; e < events && g->at < 0xe000; e++) {
    if (type == ST_RHYTHM) {
      uint32_t k = below(10);
      if (k < 5) put(g, below(8));                     // a pattern
      else if (k < 6) put(g, 0x80);                    // the end (with or without a loop)
      else if (k < 7) put(g, 0xf6);                    // where the part comes back to
      else {
        static const uint8_t rc[] = {0xfd, 0xfc, 0xf9, 0xf8, 0xf7, 0xeb, 0xea, 0xe9, 0xe8, 0xe6, 0xe5, 0xdc, 0xdb, 0xd4, 0xd2, 0xc0, 0xdf, 0xde, 0xdd, 0xfa, 0xd5, 0xe3, 0xe2, 0xf4, 0xf3, 0xef, 0xf1, 0xfb};
        gen_cmd(g, type, from, rc[below(sizeof rc)]);
      }
      continue;
    }
    uint32_t k = below(100);
    if (type == ST_PPZ8 && below(4) == 0) {  // the commands of the PPZ8 channel
      static const uint8_t c[] = {0xff, 0xce, 0xce, 0xec, 0xc3, 0xc0, 0xda, 0xf4, 0xf3, 0xfa, 0xd5, 0xf2, 0xf1};
      gen_cmd(g, type, from, c[below(sizeof c)]);
      if (below(2)) { put(g, (below(8) << 4) | below(12)); put(g, 1 + below(48)); }
      continue;
    }
    if (k < 32) {  // a note, a rest, a note that is not one
      uint32_t oct = below(8), nt = below(24) < 20 ? below(12) : 12 + below(4);
      put(g, (oct << 4) | nt);
      put(g, below(4) ? 1 + below(48) : interesting());
      if (below(8) == 0) put(g, 0xfb);
      if (below(16) == 0) put(g, 0xc1);
    } else if (k < 40) {  // a tone
      put(g, 0xff);
      put(g, type == ST_FM || type == ST_SSG ? (below(4) ? below(g->tones + 1) : interesting()) : (below(2) ? below(4) : interesting()));
    } else if (k < 46) {  // the volume
      static const uint8_t c[] = {0xfd, 0xf4, 0xf3, 0xe3, 0xe2};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 62) {  // the LFOs
      static const uint8_t c[] = {0xf2, 0xf1, 0xf1, 0xcb, 0xcb, 0xca, 0xc2, 0xb7, 0xd6, 0xbf, 0xbe, 0xbd, 0xbc, 0xbb, 0xba, 0xb9, 0xc5, 0xe1, 0xe0, 0xe4};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 67) {  // the envelope of the SSG, the ADPCM and the PPZ8
      static const uint8_t c[] = {0xf0, 0xcd, 0xc9, 0xed, 0xee, 0xd0};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 72) {  // the loops
      static const uint8_t c[] = {0xf6, 0xf8, 0xf9, 0xf7, 0xf6};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 77) {  // the pitch
      static const uint8_t c[] = {0xfa, 0xd5, 0xcc, 0xf5, 0xe7, 0xb2, 0xda, 0xda};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 80) {  // the gate and the tempo
      static const uint8_t c[] = {0xfe, 0xc4, 0xb3, 0xb1, 0xfc, 0xfc};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 84) {  // the PCM and the voice
      static const uint8_t c[] = {0xce, 0xec, 0xc3, 0xff, 0xce};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 87) {  // the FM3 extension, the slots
      static const uint8_t c[] = {0xc6, 0xc8, 0xc7, 0xcf, 0xb8, 0xb6, 0xb5, 0xc5};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 90) {  // the OPNA rhythm
      static const uint8_t c[] = {0xeb, 0xea, 0xe9, 0xe8, 0xe6, 0xe5};
      gen_cmd(g, type, from, c[below(sizeof c)]);
    } else if (k < 92) {
      gen_cmd(g, type, from, 0xd4);
    } else if (k < 94) {
      gen_cmd(g, type, from, 0xc0);
    } else if (k < 95 && type == ST_ADPCM && !did_init) {
      did_init = 1;
      gen_cmd(g, type, from, 0xb4);
    } else if (k < 96 && (type == ST_FM || kind_fm3)) {
      gen_cmd(g, type, from, 0xc6);
    } else if (k < 97) {
      put(g, 0x80);
    } else {  // any command of the table
      gen_cmd(g, type, from, 0xb1 + below(0x100 - 0xb1));
    }
  }
  put(g, below(10) ? 0x80 : below(256));
}

// The pattern table of the rhythm part: r_offset points at u16 pointers to patterns; a pattern is entries (rcmd, byte, length)
// or (rcmd of a command, its operands) and 0xff.
static uint32_t gen_rhythm_patterns(struct sgen *g) {
  uint32_t n = 1 + below(5), at[8];
  for (uint32_t i = 0; i < n; i++) {
    at[i] = g->at;
    uint32_t m = below(6);
    for (uint32_t j = 0; j < m && g->at < 0xe000; j++) {
      uint32_t k = below(8);
      if (k < 4) { put(g, 0x80 | below(0x40)); put(g, rnd() & 255); put(g, below(3) ? 1 + below(48) : interesting()); }
      else if (k < 5) { put(g, below(0x80)); put(g, 1 + below(48)); }
      else gen_cmd(g, ST_RHYTHM, at[i], 0xc0 | below(0x40));
    }
    put(g, below(16) ? 0xff : rnd() & 255);
  }
  uint32_t table = g->at;
  for (uint32_t i = 0; i < n; i++) put16(g, at[i]);
  for (uint32_t i = n; i < 8; i++) put16(g, below(2) ? at[below(n)] : (uint32_t)(rnd() & 0xffff));
  return table;
}

static uint32_t make_song2(uint8_t *out) {
  static struct sgen g;
  memset(out, 0, 0x10000);
  g.d = out + 1;
  g.at = 0x1a;
  memset(g.ppz_start, 0, sizeof g.ppz_start);
  memset(g.fm3x_start, 0, sizeof g.fm3x_start);
  g.tones = 1 + below(6);
  // a song with no tone table: its first part begins at 0x18, where the pointer to the tone table would be (the tones are in a voice file outside it: F2e-2).
  // The streams that are not parts do not come before it, and nothing is written at 0x18 afterwards.
  const int toneless = below(7) == 0;
  if (toneless) g.at = 0x18;
  uint32_t starts[11];
  // the streams that are not one of the 11 parts first: the PPZ8 channels and the FM3 extension (the parts that name them name where they are)
  uint32_t ppz_n = toneless || below(3) ? 0 : 1 + below(8);
  for (uint32_t i = 0; i < ppz_n; i++) { g.ppz_start[i] = g.at; gen_stream(&g, ST_PPZ8, 0); }
  uint32_t fm3_n = toneless || below(3) ? 0 : 1 + below(3);
  for (uint32_t i = 0; i < fm3_n; i++) { g.fm3x_start[i] = g.at; gen_stream(&g, ST_FM, 1); }
  for (int p = 0; p < 11; p++) {
    starts[p] = g.at;
    if (p == 10) { gen_stream(&g, ST_RHYTHM, 0); continue; }
    int type = p < 6 ? ST_FM : p < 9 ? ST_SSG : ST_ADPCM;
    if (below(5) == 0) { put(&g, 0x80); continue; }   // a part with nothing in it
    gen_stream(&g, type, p == 2);
  }
  uint32_t table = gen_rhythm_patterns(&g);
  for (int p = 0; p < 11; p++) { g.d[2 * p] = (uint8_t)starts[p]; g.d[2 * p + 1] = (uint8_t)(starts[p] >> 8); }
  g.d[0x16] = (uint8_t)table; g.d[0x17] = (uint8_t)(table >> 8);
  if (below(16) == 0) { g.d[0x16] = (uint8_t)rnd(); g.d[0x17] = (uint8_t)rnd(); }
  // the memo table (names of PCM files, the title ...), the flags before the tone table, the tone table
  uint32_t str[6];
  // the names of the PCM files: what the engine reads of the one #PCMFile gives (a P86, a PVI/PZI in the ADPCM's place: F2e-2) is the first of the memo table
  static const char *names[] = {"TEST.PVI", "A.PZI,B.PZI", "NAME", "PPS", "X.Y.Z", "ONLYTHEFIRSTISLONGERTHANTWELVECHARS,ZZZ", "",
    "S.P86", "a.p86,b", "A.PZI", ".P86", "12345678.PVI", "A.P8", "A.P", "A.", "A.p86 ", "A.P86X", "ABCDEFGHIJK.P86", "A.PPC", "ABCDEFGH.PZI,C"};
  for (int i = 0; i < 6; i++) {
    str[i] = g.at;
    const char *s = names[below(sizeof names / sizeof names[0])];
    for (; *s; s++) put(&g, (uint8_t)*s);
    put(&g, 0);
  }
  uint32_t memo = g.at;
  for (int i = 0; i < 6; i++) put16(&g, str[i]);
  put16(&g, 0);
  uint32_t memoslot = g.at;
  put16(&g, memo);
  static const uint8_t flags[] = {0x40, 0x41, 0x42, 0x47, 0x48, 0x49, 0x4a, 0x4f};
  put(&g, flags[below(8)]);
  put(&g, below(12) ? 0xfe : rnd() & 255);
  uint32_t tonep = g.at;
  for (uint32_t t = 0; t < g.tones + below(2); t++) {
    put(&g, t);
    for (int i = 0; i < 25; i++) put(&g, below(4) ? rnd() & 255 : interesting());
  }
  put(&g, 0); put(&g, 0xff);
  if (!toneless) {
    g.d[0x18] = (uint8_t)tonep; g.d[0x19] = (uint8_t)(tonep >> 8);
    if (below(24) == 0) { g.d[0x18] = (uint8_t)rnd(); g.d[0x19] = (uint8_t)(rnd()); }
  } else if (below(2)) {   // the first part is a lone end: no notes, so the song asks for no voice file
    g.d[0x18] = 0x80;
  }
  (void)memoslot;
  uint32_t len = g.at + 1 + (below(10) == 0 ? 0 : 0);
  if (below(12) == 0) len = 1 + below(len);   // cut short
  if (below(12) == 0) for (uint32_t k = 0, m = 1 + below(6); k < m; k++) out[1 + below(len > 1 ? len - 1 : 1)] = (uint8_t)rnd();   // a few bytes wrong
  return len;
}

// A file for a PCM slot.
static int force_pzi;  // set by the caller: the file of a PPZ slot is a PZI (the songs name voice 0 to 3 most of the time: the first slot)
static uint32_t make_attachment(uint8_t *f, uint32_t slot) {
  memset(f, 0, 0x10000);
  uint32_t n = 0;
  if (slot == 0) {  // PPC: the header, 256 (start, stop), the ADPCM
    memcpy(f, "ADPCM DATA for  PMD ver.4.4-  ", 30);
    uint32_t a = 0x10;
    for (int i = 0; i < 256; i++) {
      uint32_t s = below(3) ? a : (uint32_t)(rnd() & 0xffff), e = below(3) ? s + 1 + below(0x40) : (uint32_t)(rnd() & 0xffff);
      f[32 + 4 * i] = (uint8_t)s; f[33 + 4 * i] = (uint8_t)(s >> 8); f[34 + 4 * i] = (uint8_t)e; f[35 + 4 * i] = (uint8_t)(e >> 8);
      a = e;
    }
    n = 0x420 + below(4000);
    for (uint32_t i = 0x420; i < n; i++) f[i] = (uint8_t)rnd();
    return n;
  }
  switch (force_pzi ? 1 : below(3)) {
  case 0: {  // a PVI: 128 (start, end) in units of 64 samples, one after another, then the ADPCM
    uint32_t a = 0;
    for (int i = 0; i < 128; i++) {
      uint32_t e = a + 1 + below(below(4) ? 6 : 60);
      if (below(40) == 0) break;
      f[0x10 + 4 * i] = (uint8_t)a; f[0x11 + 4 * i] = (uint8_t)(a >> 8);
      f[0x12 + 4 * i] = (uint8_t)(e - 1); f[0x13 + 4 * i] = (uint8_t)((e - 1) >> 8);
      a = e;
    }
    n = 0x210 + (a << 5) + (below(4) ? 0 : (uint32_t)below(40)) - (below(5) == 0 ? below(40) : 0);
    if (n > 0xe000) n = 0xe000;
    for (uint32_t i = 0x210; i < n; i++) f[i] = (uint8_t)rnd();
    return n;
  }
  default: {  // a PZI: 128 voices (start, length, loop start, loop end, a rate), the samples
    static const uint32_t w[] = {0, 1, 2, 3, 0x10, 0x20, 0x100, 0x1000, 0x7ffffff0, 0x7ffffffe, 0x7fffffff, 0x80000000, 0x80000010, 0x80000020, 0xfffffff0, 0xfffffffe, 0xffffffff};
    memcpy(f, below(2) ? "PZI0" : "PZI1", 4);
    for (int i = 0; i < 128; i++) {
      uint8_t *v = f + 0x20 + 18 * i;
      uint32_t vals[4];
      for (int k = 0; k < 4; k++) vals[k] = below(3) ? w[below(sizeof w / sizeof w[0])] : (uint32_t)below(0x800);
      if (below(i < 4 ? 2 : 6) == 0) {  // the voice that wraps the address (start + length past 32 bits), and a loop start that makes the end the same place
        vals[0] = 0x7ffffff0 + below(16); vals[1] = 0x20 + below(16);
        vals[2] = (uint32_t)(0x80000020 + (below(4) ? vals[1] - 0x20 : below(16)));  // the start that is the end, 2^32 blocks on, when the length is the one this start was given vals[3] = below(4) ? 0xffffffffu : vals[2] + below(3);
      }
      for (int k = 0; k < 4; k++) { v[4 * k] = (uint8_t)vals[k]; v[4 * k + 1] = (uint8_t)(vals[k] >> 8); v[4 * k + 2] = (uint8_t)(vals[k] >> 16); v[4 * k + 3] = (uint8_t)(vals[k] >> 24); }
      uint32_t rate = below(3) ? 0x3e80 : below(2) ? 0 : (uint32_t)(rnd() & 0xffff);
      v[16] = (uint8_t)rate; v[17] = (uint8_t)(rate >> 8);
    }
    n = 0x920 + below(below(3) ? 64 : 4000);
    for (uint32_t i = 0x920; i < n; i++) f[i] = (uint8_t)rnd();
    return n;
  }
  }
}

static uint8_t *pool_bytes(uint32_t len, int fill) {
  uint8_t *p = fm98_alloc(len ? len : 1);
  if (!p) return 0;
  for (uint32_t i = 0; i < len; i++) p[i] = fill < 0 ? (uint8_t)rnd() : (uint8_t)fill;
  return p;
}

static uint32_t fuzz_sizes[] = {0, 1, 2, 3, 4, 7, 64, 100, 1023, 1024, 1025, 4095, 4096, 4097, 8191, 8192, 8193, 16384, 16385, 65535, 65536, 0xffffffffu, 0x80000000u};

static int cmd_fuzz(int argc, char **argv) {
  uint32_t seed = 1, count = 100;
  int force_chip = -1, force_ssg = 0;
  const char *seed_list = 0;
  uint32_t structured = 0;  // the percent of the cases whose song is made by make_song2 (a song of the structure of the format)
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--seed") && i + 1 < argc) seed = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--count") && i + 1 < argc) count = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--chip") && i + 1 < argc) force_chip = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--ssg") && i + 1 < argc) force_ssg = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--seeds") && i + 1 < argc) seed_list = argv[++i];
    else if (!strcmp(argv[i], "--structured") && i + 1 < argc) structured = (uint32_t)strtoul(argv[++i], 0, 0);
    else return 2;
  }
  fz_state = seed;
  // the seed songs
  uint8_t *seeds[8];
  uint32_t seed_len[8];
  int seed_count = 0;
  if (seed_list) {
    char *copy = strdup(seed_list);
    for (char *tok = strtok(copy, ","); tok && seed_count < 8; tok = strtok(0, ",")) {
      seeds[seed_count] = read_file(tok, &seed_len[seed_count]);
      if (seed_len[seed_count] > 0x20) seed_count++;
    }
    free(copy);
  }
  static uint8_t song[0x10000 + 16];
  uint32_t loaded = 0, refused = 0, calls = 0, core_refused = 0;
  uint8_t *scratch_state = (uint8_t *)fm98_alloc(704 * 4);
  uint8_t *pcm = fm98_alloc(16384 * 4);
  uint8_t *text = fm98_alloc(1024);
  uint8_t *tone = fm98_alloc(44 * 4);
  uint8_t *name = fm98_alloc(32);
  uint8_t *meas = fm98_alloc(16);
  uint8_t *tonestr = fm98_alloc(512);
  if (!scratch_state || !pcm || !text || !tone || !name || !meas || !tonestr) return 2;
  for (uint32_t c = 0; c < count; c++) {
    unsigned chip = force_chip >= 0 ? (unsigned)force_chip : below(2);
    unsigned ssg = chip ? (force_chip >= 0 ? (unsigned)force_ssg : below(2)) : 0;
    fm98_pmd_unload();
    if (fm98_pmd_set_core(chip, ssg) != 0) { fprintf(stderr, "set_core refused %u %u\n", chip, ssg); return 1; }
    uint32_t len;
    int is_structured = 0;
    if (structured && below(100) < structured) {
      len = make_song2(song);
      is_structured = 1;
    } else if (seed_count && below(3)) {
      const uint32_t k = below((uint32_t)seed_count);
      len = damage(song, seeds[k], seed_len[k]);
    } else {
      len = make_song(song);
    }
    // the case: a pooled copy
    uint8_t *copy = pool_bytes(len ? len : 1, 0);
    if (!copy) continue;
    memcpy(copy, song, len);
    // a ROM now and then, valid or blank
    if (below(3) == 0) { uint8_t *rom = pool_bytes(8192, -1); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
    else if (below(8) == 0) { uint8_t *rom = pool_bytes(8192, 0); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
    else if (below(8) == 0) fm98_set_rhythm_rom(0, 0);
    fm98_pmd_set_mask(below(4) ? 0 : (uint32_t)rnd(), below(4) ? 0 : (uint32_t)rnd());
    if (below(4) == 0) fm98_set_options(below(2), below(0x110000), below(2), below(2), below(4));
    int r = fm98_pmd_load(copy, len);
    calls++;
    fm98_free(copy);
    if (r != 0) { refused++; continue; }
    loaded++;
    // files the song may name
    if (is_structured) {
      static uint8_t att[0x10000];
      for (uint32_t slot = 0; slot < 3; slot++) {
        if (below(slot ? 2 : 3) == 0 && !(slot == 1 && below(2))) continue;
        force_pzi = slot == 1 && below(2);
        uint32_t n = make_attachment(att, slot);
        force_pzi = 0;
        uint8_t *f = pool_bytes(n, 0);
        if (f) { memcpy(f, att, n); fm98_pmd_load_pcm(slot, f, n); fm98_free(f); }
      }
    } else if (below(2)) { uint32_t n = below(3) ? 0x420 + below(4000) : 20 + below(100); uint8_t *f = pool_bytes(n, -1); if (f) { if (n > 0x420) memcpy(f, "ADPCM DATA for  PMD ver.4.4-  ", 30); fm98_pmd_load_pcm(0, f, n); fm98_free(f); } }
    if (below(3) == 0) { uint32_t n = 0x210 + below(3000); uint8_t *f = pool_bytes(n, -1); if (f) { fm98_pmd_load_pcm(1 + below(2), f, n); fm98_free(f); } }
    // the sound, in blocks of the sizes that are right and wrong
    uint32_t blocks = 1 + below(6);
    int song_gone = 0;  // a load that fails leaves no song (and then the core may be set)
    for (uint32_t b = 0; b < blocks && !song_gone; b++) {
      uint32_t n = below(4) ? 1 + below(16384) : fuzz_sizes[below(sizeof(fuzz_sizes) / sizeof(fuzz_sizes[0]))];
      int rr = fm98_pmd_render((int16_t *)(below(8) ? pcm : pcm + 2), n);
      calls++;
      if (rr == -7) break;  // stalled: cut, as it should be
      if (below(4) == 0) { int sk = fm98_pmd_skip(1 + below(55467 * 5 + 10)); (void)sk; calls++; }
      if (below(3) == 0) { fm98_pmd_state((uint32_t *)scratch_state, below(8) ? 704 : below(710)); calls++; }
      // calls that change what must not change while a song plays
      if (below(4) == 0) { int sc = fm98_pmd_set_core(below(3), below(3)); if (sc != -1 && sc != -5) { fprintf(stderr, "set_core while loaded gave %d\n", sc); return 1; } core_refused++; calls++; }
      if (below(5) == 0) fm98_pmd_set_mask((uint32_t)rnd(), (uint32_t)rnd());
      if (below(6) == 0) { uint8_t *rom = pool_bytes(8192, below(2) ? -1 : 0); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
      if (below(8) == 0) fm98_set_rhythm_rom(0, 0);
      if (below(8) == 0) fm98_set_options(below(2), below(0x110000), below(2), below(2), below(4));
      if (below(10) == 0) {  // a song loaded on top of the song that plays
        len = (seed_count && below(2)) ? damage(song, seeds[0], seed_len[0]) : make_song(song);
        uint8_t *again = pool_bytes(len ? len : 1, 0);
        if (again) {
          memcpy(again, song, len);
          if (fm98_pmd_load(again, len) != 0) song_gone = 1;
          fm98_free(again);
        }
      }
    }
    // the readers
    fm98_pmd_text(below(300), text, below(4) ? 1024 : below(1100));
    int tc = fm98_pmd_tone_count();
    if (tc > 0) { fm98_pmd_tone(below((uint32_t)tc + 2), (uint32_t *)tone); fm98_tone_string(below(4), (const uint32_t *)tone, (char *)tonestr, below(4) ? 256 : below(300)); }
    fm98_pmd_pcm_name(below(7), name, below(4) ? 16 : below(20));   // the slots are 0..4 (4: the voice file); 5 and 6 are refused
    fm98_pmd_pcm_status(below(7));
    if (below(3) == 0) { uint32_t n = below(2) ? 1 + below(3000) : 0x420 + below(4000); uint8_t *f = pool_bytes(n, -1); if (f) { fm98_pmd_load_pcm(below(7), f, n); fm98_free(f); } }
    fm98_pmd_measure(1 + below(4), below(2) ? 5000 : 1 + below(0xfffff), (uint32_t *)meas);
    fm98_pmd_measure(below(300), below(0x200000), (uint32_t *)(meas + 1 + below(8)));
    // pointers the module did not give out (a stack address, a null, the middle of a buffer, past the end)
    int local = 0;
    fm98_pmd_render((int16_t *)&local, 100);
    fm98_pmd_render(0, 100);
    fm98_pmd_render((int16_t *)(pcm + 16384 * 4 - 2), 1);
    fm98_pmd_state((uint32_t *)&local, 704);
    fm98_pmd_text(0, (uint8_t *)&local, 4);
    fm98_pmd_tone(0, (uint32_t *)((uintptr_t)tone + 1));
    fm98_pmd_load((const uint8_t *)&local, 4);
    fm98_set_rhythm_rom((const uint8_t *)&local, 8192);
    fm98_pmd_load_pcm(0, (const uint8_t *)((uintptr_t)text + 1000), 500);
    calls += 9;
  }
  printf("fuzz seed %u: %u cases, %u songs loaded, %u refused, %u calls (%u set_core calls refused while loaded)\n", seed, count, loaded, refused, calls, core_refused);
  return 0;
}
