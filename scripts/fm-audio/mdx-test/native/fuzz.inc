// The fuzz of harness.c (included there): MDX songs and PDX files the engine must survive, and calls it must refuse.
//
//   harness fuzz --seed S --count N [--seeds A.mdx,B.mdx,...] [--structured PERCENT]
//
// A case: a song (a damaged copy of a seed song, or, for PERCENT of the cases, a song made of
// the layout of the format with the values that matter: a header whose offsets are right, wrong and absurd, tracks of random commands
// with loops that close and loops that do not, jumps back with nothing between, syncs, the PCM8 mode, voices with every byte); a PDX
// (damaged or made of tables whose tones overlap, run past the end, or are 4 GB long); a handful of calls with sizes that are right,
// wrong and absurd, and calls that change the mask and the PDX while the song plays. The sanitizers say what goes wrong; a hang
// is the alarm's.

static uint32_t fz_state;
static uint32_t rnd(void) {
  fz_state += 0x6d2b79f5u;
  uint32_t t = fz_state;
  t = (t ^ (t >> 15)) * (1u | t);
  t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
  return t ^ (t >> 14);
}
static uint32_t below(uint32_t n) { return n ? rnd() % n : 0; }
static int chance(uint32_t percent) { return below(100) < percent; }

// ---- a growing buffer
struct buf {
  uint8_t *d;
  uint32_t len, cap;
};
static void put(struct buf *b, uint32_t v) {
  if (b->len == b->cap) {
    b->cap = b->cap ? b->cap * 2 : 256;
    b->d = realloc(b->d, b->cap);
  }
  b->d[b->len++] = (uint8_t)v;
}
static void put16be(struct buf *b, uint32_t v) {
  put(b, v >> 8);
  put(b, v);
}

// A value that matters in a command's operand: the edges first.
static uint32_t edge(void) {
  static const uint8_t e[] = {0, 1, 2, 3, 7, 8, 9, 15, 16, 0x7f, 0x80, 0x81, 0xe0, 0xf0, 0xfe, 0xff};
  return chance(70) ? e[below(sizeof(e))] : below(256);
}

// One command of a track (the operands are bytes a song could hold). `track` is the track's number (a PCM track has other operands).
static void command(struct buf *b, unsigned track, unsigned ntracks) {
  const uint32_t pick = below(100);
  if (pick < 22) {  // a note and its length
    put(b, 0x80 + below(0x60));
    put(b, chance(80) ? below(24) : edge());
  } else if (pick < 38) {  // a rest
    put(b, chance(70) ? below(0x20) : below(0x80));
  } else {
    static const uint8_t cmds[] = {0xff, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa, 0xf9, 0xf8, 0xf7, 0xf3, 0xf2, 0xf0, 0xef, 0xee, 0xed, 0xec,
                                   0xeb, 0xea, 0xe9, 0xe8, 0xe7, 0xe0, 0xe1, 0xe6, 0xf6, 0xf5, 0xf4, 0xf1};
    const uint8_t c = cmds[below(sizeof(cmds))];
    put(b, c);
    switch (c) {
    case 0xff: put(b, chance(60) ? 0x80 + below(0x7f) : edge()); break;  // the tempo (below 2 is not taken)
    case 0xfe: put(b, chance(40) ? 0x08 + 0 : edge()); put(b, edge()); break;  // a register of the chip, any
    case 0xfd: put(b, chance(70) ? below(6) : edge()); break;
    case 0xfc: put(b, chance(80) ? below(4) : edge()); break;
    case 0xfb: put(b, chance(70) ? below(16) : chance(50) ? 0x80 + below(0x80) : edge()); break;
    case 0xf8: put(b, chance(70) ? below(9) : edge()); break;
    case 0xf3: case 0xf2: put16be(b, chance(70) ? below(0x300) - 0x80 : (rnd() & 0xffff)); break;
    case 0xf0: put(b, edge()); break;
    case 0xef: put(b, chance(70) ? below(ntracks) : edge()); break;  // wakes the track it names
    case 0xed: put(b, chance(70) ? below(7) : edge()); break;
    case 0xec: case 0xeb: case 0xea:
      if (chance(25)) {
        put(b, 0x80 + below(2));
      } else {
        put(b, chance(70) ? below(8) : edge());
        put16be(b, chance(40) ? below(4) : chance(50) ? below(64) : (rnd() & 0xffff));  // the period: 0 and 1 matter
        put(b, edge());
        put(b, edge());
      }
      break;
    case 0xe9: put(b, edge()); break;
    case 0xe7: put(b, chance(70) ? 0 : 1); if (b->d[b->len - 1]) { put(b, below(3)); put(b, edge()); } break;
    case 0xf6: put(b, chance(80) ? below(4) : edge()); put(b, 0); break;
    case 0xf5: case 0xf4: put16be(b, chance(60) ? (0x10000 - below(40)) & 0xffff : (rnd() & 0xffff)); break;
    case 0xf1: if (chance(50)) { put(b, 0); } else put16be(b, chance(60) ? (0x10000 - below(60)) & 0xffff : (rnd() & 0xffff)); break;
    default: break;
    }
  }
  (void)track;
}

// A track of commands, with a loop that closes round part of them, and an end (or a jump back, for ever).
static void track_body(struct buf *b, unsigned track, unsigned ntracks) {
  const unsigned n = below(14) + (chance(10) ? below(200) : 0);
  for (unsigned i = 0; i < n; i++) {
    if (chance(8)) {  // a loop that closes properly: f6 count 0, a body, f5 back
      const uint32_t start = b->len;
      put(b, 0xf6);
      put(b, chance(70) ? 1 + below(4) : edge());
      put(b, 0);
      const unsigned inner = below(6);
      for (unsigned k = 0; k < inner; k++) command(b, track, ntracks);
      const uint32_t back = (0x10000 - (b->len + 3 - start)) & 0xffff;
      put(b, 0xf5);
      put16be(b, back);
    } else {
      command(b, track, ntracks);
    }
  }
  switch (below(4)) {
  case 0: put(b, 0xf1); put(b, 0); break;
  case 1: {  // a jump back to the start of the track (the offset is relative to the end command)
    const uint32_t back = (0x10000 - (b->len + 3)) & 0xffff;
    put(b, 0xf1);
    put16be(b, back ? back : 0xffff);
    break;
  }
  case 2: put(b, 0xf1); put16be(b, 0xfffd); break;  // a jump back onto itself (nothing between)
  default: break;  // no end: the track runs off the end of the song
  }
}

static uint8_t pick_byte(void) { return (uint8_t)below(256); }

// A whole song in the layout of the format.
static void make_song(struct buf *b) {
  const int pcm8 = chance(30);
  const unsigned ntracks = pcm8 ? 16 : 9;
  // the title: no CR LF 0x1a in it; sometimes longer than the library keeps
  const uint32_t tlen = chance(8) ? 1000 + below(300) : below(40);
  for (uint32_t i = 0; i < tlen; i++) {
    uint8_t c = pick_byte();
    if (c == 0x1a || c == 0x0d || c == 0x0a) c = 'x';
    put(b, c);
  }
  put(b, 0x0d); put(b, 0x0a); put(b, 0x1a);
  // the name of the PDX: usually a name, with or without the extension; sometimes none; sometimes very long
  const unsigned namekind = below(10);
  uint32_t nlen = namekind < 5 ? 1 + below(8) : namekind < 7 ? 0 : namekind < 9 ? 4 + below(20) : 250 + below(120);
  for (uint32_t i = 0; i < nlen; i++) put(b, 'A' + below(26));
  if (namekind >= 4 && namekind < 7) { put(b, '.'); put(b, chance(50) ? 'p' : 'P'); put(b, 'd'); put(b, chance(50) ? 'x' : 'X'); }
  put(b, 0);
  const uint32_t base = b->len;
  // the header, filled in when the data is laid out
  const uint32_t header = 2 + 2 * ntracks;
  for (uint32_t i = 0; i < header; i++) put(b, 0);
  uint32_t starts[16];
  if (pcm8) {
    // the first track starts with the mode command
  }
  for (unsigned t = 0; t < ntracks; t++) {
    starts[t] = b->len - base;
    if (t == 0 && pcm8) put(b, 0xe8);
    if (chance(12)) continue;  // an empty track: its offset is the next one's
    track_body(b, t, ntracks);
  }
  const uint32_t voices = b->len - base;
  const unsigned nv = chance(70) ? below(8) : below(40);
  for (unsigned v = 0; v < nv; v++) {
    put(b, chance(80) ? below(8) : pick_byte());
    for (int k = 0; k < 26; k++) put(b, chance(60) ? edge() : below(256));
  }
  if (chance(5)) {
    const uint32_t extra = below(200);
    for (uint32_t i = 0; i < extra; i++) put(b, pick_byte());
  }
  // the offsets: right, or (one song in five) one of them off by a little, past the end, inside the header, or absurd
  uint8_t *h = b->d + base;
  const uint32_t total = b->len - base;
  const int bad = chance(20);
  const unsigned bad_field = below(ntracks + 1);  // 0 the voices, 1.. a track
  uint32_t vo = voices;
  if (bad && bad_field == 0) {
    switch (below(5)) {
    case 0: vo = total; break;
    case 1: vo = total + 1 + below(5); break;
    case 2: vo = below(header + 2); break;
    case 3: vo = 0xffff; break;
    default: vo = below(total + 1); break;
    }
  }
  h[0] = (uint8_t)(vo >> 8);
  h[1] = (uint8_t)vo;
  for (unsigned t = 0; t < ntracks; t++) {
    uint32_t o = starts[t];
    if (bad && bad_field == t + 1) {
      switch (below(6)) {
      case 0: o = total; break;
      case 1: o = total + 1 + below(4); break;
      case 2: o = below(header + 2); break;
      case 3: o = 0xffff; break;
      case 4: o = starts[below(ntracks)]; break;
      default: o = below(total + 1); break;
      }
    }
    h[2 + 2 * t] = (uint8_t)(o >> 8);
    h[3 + 2 * t] = (uint8_t)o;
  }
}

// A PDX: tables of 96 tones (address, size: 32 bits each, big endian), then data.
static void make_pdx(struct buf *b) {
  const unsigned banks = 1 + below(chance(15) ? 18 : 3);
  // (one in thirty is more than 2 MiB, which is where the library keeps a tone as raw 16-bit samples and not as ADPCM)
  const int big = chance(3);
  const uint32_t data_len = big ? 2 * 1024 * 1024 + 64 + below(1000) : chance(80) ? below(5000) : below(70000);
  const uint32_t table = 768 * banks;
  for (uint32_t i = 0; i < table; i++) put(b, 0);
  for (uint32_t i = 0; i < data_len; i++) put(b, pick_byte());
  const uint32_t total = b->len;
  for (unsigned bank = 0; bank < banks; bank++) {
    for (unsigned t = 0; t < 96; t++) {
      if (chance(70) && !(big && bank == 0 && t < 3)) continue;  // an empty tone
      uint32_t a = table + below(data_len + 1), n = below(data_len + 1 > 4000 ? 4000 : data_len + 1);
      switch (below(14)) {
      case 0: a = total; break;
      case 1: a = 0xffffffffu; break;
      case 2: a = 0x80000000u + below(16); break;
      case 3: n = 0xffffffffu; break;
      case 4: n = 0x80000000u; break;
      case 5: n = total; break;
      case 6: a = below(table + 8); break;
      case 7: a = table; n = data_len; break;  // all of them the whole data: the sum is far over what is kept
      case 8: n = 2 * 1024 * 1024 + below(8); a = table; break;
      default: break;
      }
      if (big && bank == 0 && t < 3) { a = table + below(32); n = data_len - 40 - below(16); }
      uint8_t *e = b->d + 768 * bank + 8 * t;
      e[0] = (uint8_t)(a >> 24); e[1] = (uint8_t)(a >> 16); e[2] = (uint8_t)(a >> 8); e[3] = (uint8_t)a;
      e[4] = (uint8_t)(n >> 24); e[5] = (uint8_t)(n >> 16); e[6] = (uint8_t)(n >> 8); e[7] = (uint8_t)n;
    }
  }
}

static void damage(struct buf *b) {
  const unsigned kind = below(4);
  if (!b->len) return;
  if (kind == 0) {  // flip some bytes
    for (unsigned i = 0, n = 1 + below(8); i < n; i++) b->d[below(b->len)] = pick_byte();
  } else if (kind == 1) {  // cut it
    b->len = below(b->len + 1);
  } else if (kind == 2) {  // an edge value somewhere
    b->d[below(b->len)] = (uint8_t)edge();
  } else {  // a stretch of one value
    const uint32_t at = below(b->len);
    const uint32_t n = below(b->len - at + 1);
    memset(b->d + at, (int)edge(), n);
  }
}

static uint32_t render_frames_total;

static void calls(int song_loaded) {
  static const uint32_t sizes[] = {1, 2, 3, 100, 1023, 1024, 1025, 4096, 4097, 8192, 16384, 16385, 0, 70000};
  uint8_t *pcm = fm98_alloc(16384 * 4 + 64);
  uint32_t *st = (uint32_t *)fm98_alloc(fm98_layout(0) * 4 + 64);
  uint8_t *text = fm98_alloc(2048);
  uint32_t *tone = (uint32_t *)fm98_alloc(64 * 4);
  uint32_t *out4 = (uint32_t *)fm98_alloc(32);
  if (!pcm || !st || !text || !tone || !out4) return;
  // (Nuked-OPM makes the sound some 4 times faster than it is played, and the sanitizers slow it again: a case is a few seconds of it)
  const unsigned budget = 24000;
  uint32_t used = 0;
  for (int i = 0; i < 8; i++) {
    const uint32_t size = sizes[below(sizeof(sizes) / sizeof(sizes[0]))];
    switch (below(10)) {
    case 0:
    case 1:
    case 2:
      if (used + (size > 16384 ? 0 : size) <= budget) {
        const int r = fm98_mdx_render((int16_t *)(pcm + 4 * below(2)), size);
        if (r >= 0) used += size;
        render_frames_total += size <= 16384 ? size : 0;
      }
      break;
    case 3:
      if (used + (size > 320000 ? 0 : size) <= budget) {
        if (fm98_mdx_skip(size) >= 0) used += size;
      }
      break;
    case 4: fm98_mdx_measure(1 + below(4), below(chance(80) ? 3000 : 70000), chance(90) ? out4 : (uint32_t *)(pcm + 1)); break;
    case 5: fm98_mdx_state(st, chance(90) ? fm98_layout(0) : below(500)); break;
    case 6: fm98_mdx_set_mask(rnd(), rnd()); break;
    case 7: fm98_mdx_text(below(3), text, chance(80) ? 2048 : 1); fm98_mdx_pcm_name(below(2), text, chance(80) ? 65 : 3); break;
    case 8: {
      const int n = fm98_mdx_tone_count();
      fm98_mdx_tone(n > 0 ? below((uint32_t)n + 2) : 0, tone);
      fm98_mdx_pcm_status(below(3));
      break;
    }
    default: fm98_mdx_pcm_status(below(3)); break;
    }
  }
  (void)song_loaded;
  fm98_free(pcm); fm98_free((uint8_t *)st); fm98_free(text); fm98_free((uint8_t *)tone); fm98_free((uint8_t *)out4);
}

static int cmd_fuzz(int argc, char **argv) {
  uint32_t seed = 1, count = 100, structured = 0;
  const char *seeds = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--seed") && i + 1 < argc) seed = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--count") && i + 1 < argc) count = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--seeds") && i + 1 < argc) seeds = argv[++i];
    else if (!strcmp(argv[i], "--structured") && i + 1 < argc) structured = (uint32_t)strtoul(argv[++i], 0, 0);
    else return 2;
  }
  fz_state = seed * 2654435761u + 12345u;
  // the seed songs (comma separated); with none, the songs are made
  struct buf seed_bufs[16];
  int nseeds = 0;
  if (seeds) {
    char *list = strdup(seeds);
    for (char *tok = strtok(list, ","); tok && nseeds < 16; tok = strtok(0, ",")) {
      uint32_t n;
      seed_bufs[nseeds].d = read_file(tok, &n);
      seed_bufs[nseeds].len = seed_bufs[nseeds].cap = n;
      nseeds++;
    }
    free(list);
  }
  unsigned loaded = 0, refused = 0, pdx_loaded = 0;
  uint64_t cases = 0;
  for (uint32_t c = 0; c < count; c++) {
    alarm(60);  // a case that takes this long is a hang
    struct buf song = {0, 0, 0};
    if (nseeds && !chance(structured)) {
      const struct buf *s = &seed_bufs[below((unsigned)nseeds)];
      song.d = malloc(s->len ? s->len : 1);
      memcpy(song.d, s->d, s->len);
      song.len = song.cap = s->len;
      if (chance(70)) damage(&song);
    } else {
      make_song(&song);
      if (chance(10)) damage(&song);
    }
    fm98_mdx_unload();
    uint8_t *sp = pooled(song.d, song.len);
    const int r = fm98_mdx_load(sp, song.len);
    fm98_free(sp);
    cases++;
    if (r == 0) {
      loaded++;
      if (chance(70)) {
        struct buf pdx = {0, 0, 0};
        make_pdx(&pdx);
        if (chance(15)) damage(&pdx);
        uint8_t *p = pooled(pdx.d, pdx.len);
        if (fm98_mdx_load_pcm(chance(95) ? 0 : 1, p, pdx.len) == 0) pdx_loaded++;
        // a second PDX: a PDX that is refused leaves the first (and one that is taken replaces it)
        if (chance(20)) fm98_mdx_load_pcm(0, p, chance(50) ? pdx.len : pdx.len / 2);
        fm98_free(p);
        free(pdx.d);
      }
      calls(1);
      if (chance(25)) {  // a song is loaded over the one that plays
        uint8_t *sp2 = pooled(song.d, song.len);
        fm98_mdx_load(sp2, song.len);
        fm98_free(sp2);
        calls(1);
      }
    } else {
      refused++;
      calls(0);
    }
    free(song.d);
  }
  alarm(0);
  for (int i = 0; i < nseeds; i++) free(seed_bufs[i].d);
  printf("cases %llu loaded %u refused %u pdx %u frames %u\n", (unsigned long long)cases, loaded, refused, pdx_loaded, render_frames_total);
  return 0;
}
