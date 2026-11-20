// The native harness of the GME engine (fm-music-viewer-f8-2026-11-15.md): the engine's own wrapper.cpp, built with g++ against the pinned
// libgme (build.sh next to it), driven from the command line. The PMD and FMP engines have the same (scripts/fm-audio/pmd-test/native).
//
//   harness pcm   --song F [--track N] --frames N --out F [--block B] [--mask M] [--skip N] [--loops L]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian), made by render calls of B frames.
//   harness info  --song F [--track N]
//       Loads a song and prints what the engine says of it: the format, the tracks, the voices, the length, the text.
//   harness seeds --dir D
//       Writes one valid file of each of the seven types (the fuzz's seeds, made with the seed the file names say) for the tests' fixtures.
//   harness fuzz  --seed S --count N [--format F] [--chaos PERCENT]
//       The memory-safety fuzz (built with ASan and UBSan): damaged files of the seven types (fuzz.inc), loaded and played, with wrong calls
//       between. Prints the number of files loaded and the calls made; any error is the sanitizers' (non-zero exit), a hang is the caller's
//       timeout (and a case that takes more than SLOW_MS is reported).
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

extern "C" {
uint8_t *fmgme_alloc(uint32_t len);
int fmgme_free(uint8_t *ptr);
int fmgme_version(void);
int fmgme_sample_rate(void);
int fmgme_layout(uint32_t index);
void fmgme_unload(void);
int fmgme_load(const uint8_t *data, uint32_t len, int32_t track);
void fmgme_set_mask(uint32_t mask);
int fmgme_render(int16_t *out, uint32_t frames);
int fmgme_skip(uint32_t frames);
int fmgme_state(uint32_t *out, uint32_t cap_words);
int fmgme_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out);
int fmgme_text(uint32_t line, uint8_t *out, uint32_t cap);
int fmgme_spc_ram(uint8_t *out, uint32_t cap);
int fmgme_format(void);
int fmgme_track(void);
int fmgme_track_count(void);
}

#include "fuzz.inc"

static const char *FORMAT_NAMES[] = {"none", "NSF", "NSFE", "HES", "SPC", "GBS", "AY", "SAP"};

static Bytes read_file(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) {
    fprintf(stderr, "cannot open %s: %s\n", path, strerror(errno));
    exit(2);
  }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  Bytes b((size_t)n);
  if (n && fread(b.data(), 1, (size_t)n, f) != (size_t)n) exit(2);
  fclose(f);
  return b;
}

static uint8_t *pooled(const Bytes &bytes) {
  uint8_t *p = fmgme_alloc((uint32_t)(bytes.empty() ? 1 : bytes.size()));
  if (!p) return nullptr;
  if (!bytes.empty()) memcpy(p, bytes.data(), bytes.size());
  return p;
}

static long now_ms() {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1000L + ts.tv_nsec / 1000000L;
}

static int cmd_pcm(int argc, char **argv) {
  const char *song = 0, *out = 0;
  long frames = 0, skip = 0, block = 4096;
  int track = -1;
  unsigned mask = 0, loops = 2;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--skip") && i + 1 < argc) skip = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--track") && i + 1 < argc) track = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) mask = (unsigned)strtoul(argv[++i], 0, 0);
    else if (!strcmp(argv[i], "--loops") && i + 1 < argc) loops = (unsigned)atoi(argv[++i]);
  }
  if (!song || !out || frames <= 0) {
    fprintf(stderr, "usage: harness pcm --song F --frames N --out F\n");
    return 2;
  }
  Bytes data = read_file(song);
  uint8_t *p = pooled(data);
  if (!p) return 2;
  int r = fmgme_load(p, (uint32_t)data.size(), track);
  if (r < 0) {
    fprintf(stderr, "load: %d\n", r);
    return 1;
  }
  uint32_t *m = (uint32_t *)fmgme_alloc(16);
  if (fmgme_measure(loops, 50000, m) < 0) return 1;
  fmgme_set_mask(mask);
  while (skip > 0) {
    long k = skip < 100000 ? skip : 100000;
    if (fmgme_skip((uint32_t)k) < 0) return 1;
    skip -= k;
  }
  int16_t *buf = (int16_t *)fmgme_alloc((uint32_t)block * 4);
  FILE *o = fopen(out, "wb");
  for (long done = 0; done < frames;) {
    long k = frames - done < block ? frames - done : block;
    r = fmgme_render(buf, (uint32_t)k);
    if (r < 0) {
      fprintf(stderr, "render: %d\n", r);
      return 1;
    }
    fwrite(buf, 4, (size_t)k, o);
    done += k;
  }
  fclose(o);
  return 0;
}

static int cmd_info(int argc, char **argv) {
  const char *song = 0;
  int track = -1;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--track") && i + 1 < argc) track = atoi(argv[++i]);
  }
  if (!song) return 2;
  Bytes data = read_file(song);
  uint8_t *p = pooled(data);
  int r = fmgme_load(p, (uint32_t)data.size(), track);
  if (r < 0) {
    printf("load: %d\n", r);
    return 1;
  }
  uint32_t *st = (uint32_t *)fmgme_alloc(4 * 320);
  fmgme_measure(2, 50000, st);
  printf("format %s tracks %d track %d\n", FORMAT_NAMES[fmgme_format()], fmgme_track_count(), fmgme_track());
  printf("measure: kind %u frames %u loop %u\n", st[0], st[2], st[3]);
  uint8_t *t = fmgme_alloc(400);
  for (uint32_t line = 0; line < 40; line++) {
    int n = fmgme_text(line, t, 400);
    if (n >= 0) printf("text %u: %.*s\n", line, n, t);
  }
  return 0;
}

static int cmd_seeds(int argc, char **argv) {
  const char *dir = 0;
  for (int i = 0; i < argc; i++)
    if (!strcmp(argv[i], "--dir") && i + 1 < argc) dir = argv[++i];
  if (!dir) return 2;
  g_plain = true;
  static const char *ext[] = {"", "nsf", "nsfe", "hes", "spc", "gbs", "ay", "sap"};
  for (int f = F_NSF; f <= F_SAP; f++) {
    Rng r(1000 + f);
    int format = f;
    Bytes b = make_seed(r, &format);
    char path[512];
    snprintf(path, sizeof(path), "%s/fuzz-seed.%s", dir, ext[f]);
    FILE *o = fopen(path, "wb");
    if (!o) return 2;
    fwrite(b.data(), 1, b.size(), o);
    fclose(o);
    printf("%s %zu\n", path, b.size());
  }
  return 0;
}

// ---------------------------------------------------------------- the fuzz

static long g_calls, g_loaded, g_refused, g_slow;
static const long SLOW_MS = 4000;

static void check(int r, const char *what, uint64_t id) {
  g_calls++;
  // a refusal is a number from -7 to -1; anything else negative is a wrapper's bug
  if (r < -7) {
    fprintf(stderr, "case %llu: %s answered %d\n", (unsigned long long)id, what, r);
    abort();
  }
}

static void play_song(Rng &r, uint64_t id, int format) {
  uint8_t *out = fmgme_alloc(8192 * 4);
  uint32_t *st = (uint32_t *)fmgme_alloc(4 * 320);
  uint32_t *m = (uint32_t *)fmgme_alloc(16);
  uint8_t *text = fmgme_alloc(512);
  if (!out || !st || !m || !text) abort();
  check(fmgme_measure(1 + r.below(255), 50000, m), "measure", id);
  if (r.chance(50)) fmgme_set_mask(r.chance(50) ? (uint32_t)r.next() : 0);
  const int blocks = 2 + r.below(5);
  for (int i = 0; i < blocks; i++) {
    const uint32_t k = r.chance(50) ? 4096 : 1 + r.below(8192);
    check(fmgme_render((int16_t *)out, k), "render", id);
    check(fmgme_state(st, 320), "state", id);
    if (r.chance(15)) check(fmgme_skip(1 + r.below(r.chance(20) ? 220500 : 20000)), "skip", id);
    if (r.chance(10)) check(fmgme_measure(1 + r.below(255), 50000, m), "measure", id);
    if (r.chance(10)) fmgme_set_mask((uint32_t)r.next());
  }
  for (uint32_t line = 0; line < 40; line++) check(fmgme_text(line, text, 1 + r.below(512)), "text", id);
  if (format == F_SPC) {
    uint8_t *ram = fmgme_alloc(0x10000);
    if (ram) {
      check(fmgme_spc_ram(ram, 0x10000), "spc_ram", id);
      fmgme_free(ram);
    }
  }
  fmgme_free(out);
  fmgme_free((uint8_t *)st);
  fmgme_free((uint8_t *)m);
  fmgme_free(text);
}

// calls that are wrong: a pointer that is not the pool's, a size that is not allowed, in the wrong order
static void wrong_calls(Rng &r, uint64_t id) {
  uint8_t stack_bytes[64] = {0};
  uint8_t *good = fmgme_alloc(64);
  check(fmgme_load(nullptr, 100, 0), "load null", id);
  check(fmgme_load(stack_bytes, 64, 0), "load unpooled", id);
  check(fmgme_load(good, 0, 0), "load size 0", id);
  check(fmgme_load(good, 0xFFFFFFFFu, 0), "load size max", id);
  check(fmgme_load(good, 64, 0), "load zeros", id);
  fmgme_unload();
  check(fmgme_render((int16_t *)good, 16), "render without a song", id);
  check(fmgme_skip(16), "skip without a song", id);
  check(fmgme_state((uint32_t *)good, 16), "state without a song", id);
  check(fmgme_measure(2, 100, (uint32_t *)good), "measure without a song", id);
  check(fmgme_text(0, good, 8), "text without a song", id);
  check(fmgme_spc_ram(good, 64), "spc ram without a song", id);
  check(fmgme_free(stack_bytes), "free unpooled", id);
  fmgme_free(good);
  (void)r;
}

static int cmd_fuzz(int argc, char **argv) {
  uint64_t seed = 1;
  long count = 100;
  int only = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--seed") && i + 1 < argc) seed = strtoull(argv[++i], 0, 10);
    else if (!strcmp(argv[i], "--count") && i + 1 < argc) count = atol(argv[++i]);
    else if (!strcmp(argv[i], "--format") && i + 1 < argc) only = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--chaos") && i + 1 < argc) g_chaos_percent = (uint32_t)atoi(argv[++i]);
  }
  Rng r(seed);
  long perfile[8] = {0}, loadedfile[8] = {0};
  for (long n = 0; n < count; n++) {
    const uint64_t id = seed * 1000000ull + (uint64_t)n;
    const long t0 = now_ms();
    int format = only;
    Bytes b = make_seed(r, &format);
    perfile[format]++;
    if (r.chance(85)) mutate(r, b, format);
    if (b.size() > 4 * 1024 * 1024) b.resize(4 * 1024 * 1024);
    uint8_t *p = pooled(b);
    if (!p) continue;
    // the tracks asked for: the first, one in the middle, the last, one that is not there
    int track = r.chance(60) ? -1 : (int)r.below(6);
    if (r.chance(3)) track = 255;
    if (r.chance(2)) track = 0x7FFFFFFF;
    const int result = fmgme_load(p, (uint32_t)b.size(), track);
    check(result, "load", id);
    if (result > 0) {
      g_loaded++;
      loadedfile[format]++;
      play_song(r, id, format);
      // a rewind: loading the same song again, as the session does for a seek
      if (r.chance(20)) {
        const int again = fmgme_load(p, (uint32_t)b.size(), track);
        check(again, "reload", id);
        if (again > 0) play_song(r, id, format);
      }
      // another song's file over the first (a load while a song is loaded)
      if (r.chance(10)) {
        int other = 0;
        Bytes c = make_seed(r, &other);
        mutate(r, c, other);
        uint8_t *q = pooled(c);
        if (q) {
          check(fmgme_load(q, (uint32_t)c.size(), (int)r.below(3)), "load over", id);
          fmgme_free(q);
        }
      }
    } else {
      g_refused++;
    }
    if (r.chance(10)) wrong_calls(r, id);
    fmgme_unload();
    fmgme_free(p);
    const long took = now_ms() - t0;
    if (took > SLOW_MS) {
      g_slow++;
      fprintf(stderr, "case %llu took %ld ms (%s, %zu bytes)\n", (unsigned long long)id, took, FORMAT_NAMES[format], b.size());
    }
  }
  printf("fuzz seed %llu: %ld files, %ld loaded, %ld refused, %ld calls, %ld slow\n", (unsigned long long)seed, count, g_loaded, g_refused, g_calls, g_slow);
  for (int f = 1; f <= 7; f++) printf("  %s: %ld files, %ld loaded\n", FORMAT_NAMES[f], perfile[f], loadedfile[f]);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: harness pcm|info|seeds|fuzz ...\n");
    return 2;
  }
  if (!strcmp(argv[1], "pcm")) return cmd_pcm(argc - 2, argv + 2);
  if (!strcmp(argv[1], "info")) return cmd_info(argc - 2, argv + 2);
  if (!strcmp(argv[1], "seeds")) return cmd_seeds(argc - 2, argv + 2);
  if (!strcmp(argv[1], "fuzz")) return cmd_fuzz(argc - 2, argv + 2);
  fprintf(stderr, "unknown command %s\n", argv[1]);
  return 2;
}
