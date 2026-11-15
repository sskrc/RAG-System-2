// The fuzz of harness.c (included there): FMP songs the engine must survive, and calls it must refuse, on every chip core.
//
//   harness fuzz --seed S --count N [--seeds A.opi,B.m86,...] [--chip C --ssg S]
//
// A case: a core (all three in turn unless --chip is given); a song (a damaged copy of a seed song, or a song made of random
// commands in one of the four headers of the format: FMP of the three versions and PLAY6); a handful of calls with sizes that are
// right, wrong and absurd; and calls that try to change the core, the ROM, the mask and the options while the song plays. The
// sanitizers say what goes wrong; a hang is the caller's timeout.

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

// Where the header of each format keeps what the driver reads (fmdriver_fmp.c fmp_load). part[i]: the pointer of data part i
// (FM1..6, SSG1..3, RHYTHM, ADPCM, FMEX1..3), loop[i] its loop pointer; -1: the format has none.
struct fmp_header {
  int part[14], loop[14], bar, flags, adpcm, tones;
  uint8_t id[3];
  uint8_t ver;
};

static void header_of(struct fmp_header *h, unsigned kind) {
  for (int i = 0; i < 14; i++) h->part[i] = h->loop[i] = -1;
  h->adpcm = -1;
  h->id[0] = 'F'; h->id[1] = 'M'; h->id[2] = 'C';
  switch (kind) {
  case 0:  // format 1 (version <= 0x29): FM1-3 and SSG1-3
    h->ver = (uint8_t)(0x10 + below(0x10));
    for (int i = 0; i < 3; i++) { h->part[i] = 0x02 + 2 * i; h->part[6 + i] = 0x08 + 2 * i; h->loop[i] = 0x0e + 2 * i; h->loop[6 + i] = 0x14 + 2 * i; }
    h->bar = 0x1a; h->flags = 0x1b; h->tones = 0x1c;
    break;
  case 1:  // format 2 (version <= 0x49)
    h->ver = (uint8_t)(0x30 + below(0x10));
    for (int i = 0; i < 11; i++) { h->part[i] = 0x02 + 2 * i; h->loop[i] = 0x18 + 2 * i; }
    h->bar = 0x2e; h->flags = 0x2f; h->adpcm = 0x30; h->tones = 0x32;
    break;
  case 2:  // format 3 (version <= 0x69): and the three extra parts of FM3
    h->ver = (uint8_t)(0x50 + below(0x10));
    for (int i = 0; i < 11; i++) { h->part[i] = 0x02 + 2 * i; h->loop[i] = 0x30 + 2 * i; }
    for (int i = 0; i < 3; i++) { h->part[11 + i] = 0x18 + 2 * i; h->loop[11 + i] = 0x46 + 2 * i; }
    h->bar = 0x5e; h->flags = 0x5f; h->adpcm = 0x60; h->tones = 0x66;
    break;
  default:  // PLAY6
    h->ver = 0x07;
    h->id[0] = 'E'; h->id[1] = 'L'; h->id[2] = 'F';
    for (int i = 0; i < 10; i++) { h->part[i] = 0x02 + 2 * i; h->loop[i] = 0x16 + 2 * i; }
    h->bar = 0x2a; h->flags = 0x2b; h->tones = 0x2e;
    break;
  }
}

// One command or note of a part, at d[*at].
static void gen_item(uint8_t *d, uint32_t *at, int rhythm) {
  static const uint8_t loops[] = {0x64, 0x65, 0x74, 0x74, 0x7e, 0x6e, 0x6f, 0x70, 0x75, 0x71, 0x7c, 0x79, 0x68, 0x62, 0x63, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x72, 0x73, 0x76, 0x77, 0x78, 0x7a, 0x7b, 0x7d, 0x7f};
  const uint32_t roll = below(100);
  if (rhythm) {
    if (roll < 50) { d[(*at)++] = (uint8_t)below(0x40); d[(*at)++] = (uint8_t)(1 + below(24)); }
    else if (roll < 62) d[(*at)++] = (uint8_t)(0x40 + below(0x40));
    else if (roll < 90) { d[(*at)++] = (uint8_t)(0x80 + below(0x80)); d[(*at)++] = (uint8_t)below(256); }
    else d[(*at)++] = (uint8_t)below(256);
    return;
  }
  if (roll < 45) { d[(*at)++] = (uint8_t)below(0x62); d[(*at)++] = (uint8_t)(below(4) ? 1 + below(48) : below(256)); }
  else if (roll < 60) d[(*at)++] = (uint8_t)(0x80 | below(0x62));
  else if (roll < 85) {
    d[(*at)++] = loops[below(sizeof(loops))];
    for (uint32_t k = below(7); k > 0; k--) d[(*at)++] = (uint8_t)(below(3) ? below(256) : below(4));
  } else if (roll < 92) { d[(*at)++] = (uint8_t)(0xe2 + below(3)); d[(*at)++] = (uint8_t)below(256); d[(*at)++] = (uint8_t)below(256); }
  else d[(*at)++] = (uint8_t)below(256);
}

// A song of random commands in a header of the format.
static uint32_t make_song(uint8_t *d) {
  struct fmp_header h;
  header_of(&h, below(4));
  memset(d, 0, 0x10000);
  uint32_t at = (uint32_t)h.tones;
  const uint32_t tones = below(6);
  for (uint32_t i = 0; i < tones * 25; i++) d[at++] = (uint8_t)rnd();
  uint32_t starts[14];
  for (int p = 0; p < 14; p++) {
    starts[p] = 0xffff;
    if (h.part[p] < 0) continue;
    if (below(5) == 0) { put16(d, (uint32_t)h.part[p], 0xffff); continue; }
    starts[p] = at;
    const uint32_t n = below(4) ? below(60) : below(400);
    for (uint32_t i = 0; i < n && at < 0xd000; i++) gen_item(d, &at, p == 9);
    d[at++] = below(8) ? (p == 9 ? 0x93 : 0x74) : (uint8_t)below(256);
    put16(d, (uint32_t)h.part[p], starts[p]);
    if (h.loop[p] >= 0) {
      const uint32_t r = below(6);
      put16(d, (uint32_t)h.loop[p], r == 0 ? 0xffff : r == 1 ? at : r == 2 ? 0xfffe : starts[p] + below(at - starts[p] + 1));
    }
  }
  if (h.adpcm >= 0) {
    put16(d, (uint32_t)h.adpcm, below(3) ? at : 0xffff);
    for (uint32_t i = 0, n = 6 * below(5); i < n; i++) d[at++] = (uint8_t)rnd();
  }
  // the SSG tones, the names of the PCM files (16 bytes), the word that points at the SSG tones, then the text block
  const uint32_t ssg_at = at;
  for (uint32_t i = 0, n = 6 * below(5); i < n; i++) d[at++] = (uint8_t)rnd();
  for (int i = 0; i < 16; i++) d[at++] = below(4) ? "ABCDEFGH      \0\0"[below(16)] : (uint8_t)rnd();
  put16(d, at, below(5) ? ssg_at : 0xffff);
  at += 2;
  put16(d, 0, below(40) ? at : below(0x10000));
  d[at++] = h.id[0]; d[at++] = h.id[1]; d[at++] = h.id[2]; d[at++] = h.ver;
  const uint32_t text = below(300);
  for (uint32_t i = 0; i < text && at < 0xf000; i++) d[at++] = below(10) == 0 ? '\n' : below(50) == 0 ? 0x1b : (uint8_t)(below(5) ? 0x20 + below(0x5f) : rnd());
  d[at++] = 0;
  d[h.bar] = (uint8_t)(below(3) ? 0x10 * (1 + below(8)) : below(256));
  d[h.flags] = (uint8_t)below(8);
  put16(d, 0, d[0] | (d[1] << 8));
  return at;
}

// A damaged copy of a seed song.
static uint32_t damage(uint8_t *out, const uint8_t *seed, uint32_t len) {
  memcpy(out, seed, len);
  uint32_t n = len;
  switch (below(10)) {
  case 0: n = 1 + below(len); break;                                   // cut short
  case 1: for (int k = 0; k < 24; k++) if (rnd() & 1) out[below(len < 0x66 ? len : 0x66)] = (uint8_t)rnd(); break;  // the header
  case 2: for (uint32_t k = 0, m = 1 + below(40); k < m; k++) out[below(len)] = (uint8_t)rnd(); break;
  case 3: for (uint32_t k = 0, m = 1 + below(8); k < m; k++) out[below(len)] = (uint8_t)(0x80 + below(128)); break;
  case 4: { uint32_t a = 0x30 + below(len > 0x40 ? len - 0x40 : 1); out[a] = 0x74; out[a + 1] = 0x74; out[a + 2] = 0x65; out[a + 3] = 0; out[a + 4] = 0; break; }  // loops on nothing
  case 5: for (uint32_t k = 0, m = below(2000); k < m && n < 0xfffe; k++) out[n++] = (uint8_t)rnd(); break;  // a tail
  case 6: for (uint32_t k = 0; k < 14; k++) { uint32_t a = 2 + 2 * k; if (a + 1 < len && rnd() & 1) { out[a] = 0xff; out[a + 1] = (uint8_t)(below(2) ? 0xff : 0xf0 + below(16)); } } break;  // offsets to the very end of the 64 KiB
  case 7: out[0] = (uint8_t)rnd(); out[1] = (uint8_t)below(2 ? 0x100 : 4); break;                  // the text block far away
  case 8: { n = len + 0x10000 - len; if (n > 0xfffe) n = 0xfffe; for (uint32_t k = len; k < n; k++) out[k] = (uint8_t)(below(3) ? 0x74 : rnd()); break; }  // filled to the largest size
  default: for (uint32_t k = 0, m = 1 + below(20); k < m; k++) { uint32_t a = 0x30 + below(len > 0x50 ? len - 0x50 : 1); if (a + 3 < len) { out[a] = (uint8_t)(0x62 + below(30)); out[a + 1] = (uint8_t)rnd(); out[a + 2] = (uint8_t)rnd(); } } break;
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
  uint32_t seed = 1, count = 100;
  int force_chip = -1, force_ssg = 0;
  const char *seed_list = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--seed") && i + 1 < argc) seed = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--count") && i + 1 < argc) count = (uint32_t)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--chip") && i + 1 < argc) force_chip = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--ssg") && i + 1 < argc) force_ssg = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--seeds") && i + 1 < argc) seed_list = argv[++i];
    else return 2;
  }
  fz_state = seed;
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
  uint32_t loaded = 0, refused = 0, calls = 0, core_refused = 0, stalled = 0;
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
    fm98_fmp_unload();
    if (fm98_fmp_set_core(chip, ssg) != 0) { fprintf(stderr, "set_core refused %u %u\n", chip, ssg); return 1; }
    uint32_t len;
    if (seed_count && below(3)) {
      const uint32_t k = below((uint32_t)seed_count);
      len = damage(song, seeds[k], seed_len[k]);
    } else {
      len = make_song(song);
    }
    uint8_t *copy = pool_bytes(len ? len : 1, 0);
    if (!copy) continue;
    memcpy(copy, song, len);
    // a ROM now and then, valid or blank
    if (below(3) == 0) { uint8_t *rom = pool_bytes(8192, -1); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
    else if (below(8) == 0) { uint8_t *rom = pool_bytes(8192, 0); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
    else if (below(8) == 0) fm98_set_rhythm_rom(0, 0);
    fm98_fmp_set_mask(below(4) ? 0 : (uint32_t)rnd(), below(4) ? 0 : (uint32_t)rnd());
    if (below(4) == 0) fm98_set_options(below(2), below(0x110000), below(2), below(2), below(4));
    int r = fm98_fmp_load(copy, len);
    calls++;
    fm98_free(copy);
    if (r != 0) { refused++; continue; }
    loaded++;
    // files the song may name: a PVI for the ADPCM (the header is random: its voice table is what the song says), a bank of the PPZ8
    if (below(2)) { uint32_t n = below(3) ? 0x210 + below(5000) : 20 + below(0x300); uint8_t *f = pool_bytes(n, -1); if (f) { fm98_fmp_load_pcm(0, f, n); fm98_free(f); } }
    if (below(3) == 0) { uint32_t n = 0x210 + below(3000); uint8_t *f = pool_bytes(n, -1); if (f) { if (below(2)) memcpy(f, "PZI0", 4); fm98_fmp_load_pcm(1, f, n); fm98_free(f); } }
    if (below(8) == 0) { uint8_t *f = pool_bytes(8, 0); if (f) { fm98_fmp_load_pcm(2 + below(3), f, 8); fm98_free(f); } }
    uint32_t blocks = 1 + below(6);
    int song_gone = 0;  // a load that fails leaves no song (and then the core may be set)
    for (uint32_t b = 0; b < blocks && !song_gone; b++) {
      uint32_t n = below(4) ? 1 + below(16384) : fuzz_sizes[below(sizeof(fuzz_sizes) / sizeof(fuzz_sizes[0]))];
      int rr = fm98_fmp_render((int16_t *)(below(8) ? pcm : pcm + 2), n);
      calls++;
      if (rr == -7) { stalled++; break; }  // stalled: cut, as it should be
      if (below(4) == 0) { int sk = fm98_fmp_skip(1 + below(55467 * 5 + 10)); (void)sk; calls++; }
      if (below(3) == 0) { fm98_fmp_state((uint32_t *)scratch_state, below(8) ? 704 : below(710)); calls++; }
      if (below(4) == 0) { int sc = fm98_fmp_set_core(below(3), below(3)); if (sc != -1 && sc != -5) { fprintf(stderr, "set_core while loaded gave %d\n", sc); return 1; } core_refused++; calls++; }
      if (below(5) == 0) fm98_fmp_set_mask((uint32_t)rnd(), (uint32_t)rnd());
      if (below(6) == 0) { uint8_t *rom = pool_bytes(8192, below(2) ? -1 : 0); if (rom) { fm98_set_rhythm_rom(rom, 8192); fm98_free(rom); } }
      if (below(8) == 0) fm98_set_rhythm_rom(0, 0);
      if (below(8) == 0) fm98_set_options(below(2), below(0x110000), below(2), below(2), below(4));
      if (below(10) == 0) {  // a song loaded on top of the song that plays
        len = (seed_count && below(2)) ? damage(song, seeds[0], seed_len[0]) : make_song(song);
        uint8_t *again = pool_bytes(len ? len : 1, 0);
        if (again) {
          memcpy(again, song, len);
          if (fm98_fmp_load(again, len) != 0) song_gone = 1;
          fm98_free(again);
        }
      }
    }
    // the readers
    fm98_fmp_text(below(300), text, below(4) ? 1024 : below(1100));
    int tc = fm98_fmp_tone_count();
    if (tc > 0) { fm98_fmp_tone(below((uint32_t)tc + 2), (uint32_t *)tone); fm98_tone_string(below(4), (const uint32_t *)tone, (char *)tonestr, below(4) ? 256 : below(300)); }
    int sc = fm98_fmp_ssg_tone_count();
    if (sc > 0) fm98_fmp_ssg_tone(below((uint32_t)sc + 2), (uint32_t *)tone);
    fm98_fmp_pcm_name(below(6), name, below(4) ? 16 : below(20));
    fm98_fmp_pcm_status(below(6));
    fm98_fmp_ppz_digest();
    fm98_fmp_measure(1 + below(4), below(2) ? 5000 : 1 + below(0xfffff), (uint32_t *)meas);
    fm98_fmp_measure(below(300), below(0x200000), (uint32_t *)(meas + 1 + below(8)));
    // pointers the module did not give out (a stack address, a null, the middle of a buffer, past the end)
    int local = 0;
    fm98_fmp_render((int16_t *)&local, 100);
    fm98_fmp_render(0, 100);
    fm98_fmp_render((int16_t *)(pcm + 16384 * 4 - 2), 1);
    fm98_fmp_state((uint32_t *)&local, 704);
    fm98_fmp_text(0, (uint8_t *)&local, 4);
    fm98_fmp_tone(0, (uint32_t *)((uintptr_t)tone + 1));
    fm98_fmp_load((const uint8_t *)&local, 4);
    fm98_set_rhythm_rom((const uint8_t *)&local, 8192);
    fm98_fmp_load_pcm(0, (const uint8_t *)((uintptr_t)text + 1000), 500);
    calls += 9;
  }
  printf("fuzz seed %u: %u cases, %u songs loaded, %u refused, %u calls, %u stalled (%u set_core calls refused while loaded)\n", seed, count, loaded, refused, calls, stalled, core_refused);
  return 0;
}
