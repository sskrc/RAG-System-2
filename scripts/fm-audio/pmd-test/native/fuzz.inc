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
    if (seed_count && below(3)) {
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
    if (below(2)) { uint32_t n = below(3) ? 0x420 + below(4000) : 20 + below(100); uint8_t *f = pool_bytes(n, -1); if (f) { if (n > 0x420) memcpy(f, "ADPCM DATA for  PMD ver.4.4-  ", 30); fm98_pmd_load_pcm(0, f, n); fm98_free(f); } }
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
    fm98_pmd_pcm_name(below(6), name, below(4) ? 16 : below(20));
    fm98_pmd_pcm_status(below(6));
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
