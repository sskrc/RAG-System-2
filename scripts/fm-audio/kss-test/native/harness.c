// The native harness of the KSS engine (fm-music-viewer-f7-2026-11-15.md): the engine's own wrapper.c, built with gcc against the pinned
// upstreams (build.sh next to it), driven from the command line. The PMD and FMP engines have the same (scripts/fm-audio/pmd-test/native).
//
//   harness pcm  --song F --frames N --out F [--mbm] [--mbk F] [--drivers DIR] [--block B] [--mask A,B] [--skip N]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian, 48000 Hz).
//   harness fuzz --seed S --count N [--seeds A.kss,B.mgs] [--structured PERCENT] [--drivers DIR]
//       The memory-safety fuzz (built with ASan and UBSan): damaged songs, songs made of Z80 code that writes the chips' registers, and
//       the files of the formats that go with a driver, then calls with sizes and pointers that are wrong. Prints the number of
//       songs loaded and the calls made; any error is the sanitizers' (non-zero exit), a hang is the caller's timeout.
//   --drivers DIR gives the drivers libkss does not license (the files mgsdrv.bin kinrou5.bin mpk106.bin mpk103.bin opx4kss.bin mbr143.bin of
//   DIR, as many as there are): the formats that need one are refused without it.
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

uint8_t *fm98_alloc(uint32_t len);
int fm98_free(uint8_t *ptr);
int fm98_kss_load(const uint8_t *data, uint32_t len);
int fm98_kss_load_mbm(const uint8_t *data, uint32_t len);
void fm98_kss_unload(void);
int fm98_kss_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len);
int fm98_kss_set_driver(uint32_t kind, const uint8_t *data, uint32_t len);
uint32_t fm98_kss_drivers(void);
int fm98_kss_render(int16_t *out, uint32_t frames);
int fm98_kss_skip(uint32_t frames);
void fm98_kss_set_mask(uint32_t a, uint32_t b);
int fm98_kss_set_core(uint32_t chip, uint32_t ssg);
uint32_t fm98_kss_core(uint32_t which);
int fm98_kss_state(uint32_t *out, uint32_t cap_words);
int fm98_kss_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out);
int fm98_kss_text(uint32_t line, uint8_t *out, uint32_t cap);
int fm98_kss_tone_count(void);
int fm98_kss_tone(uint32_t index, uint32_t *out);
int fm98_kss_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap);
int fm98_kss_pcm_status(uint32_t slot);

static uint8_t *read_file(const char *path, uint32_t *len) {
  FILE *f = fopen(path, "rb");
  if (!f) {
    fprintf(stderr, "cannot open %s: %s\n", path, strerror(errno));
    exit(2);
  }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *buf = malloc(n ? (size_t)n : 1);
  if (fread(buf, 1, (size_t)n, f) != (size_t)n) exit(2);
  fclose(f);
  *len = (uint32_t)n;
  return buf;
}

static uint8_t *pooled(const uint8_t *bytes, uint32_t len) {
  uint8_t *p = fm98_alloc(len ? len : 1);
  if (!p) {
    fprintf(stderr, "fm98_alloc refused %u bytes\n", len);
    exit(2);
  }
  memcpy(p, bytes, len);
  return p;
}

// the drivers, by the number fm98_kss_set_driver takes
static const char *driver_files[6] = {"mgsdrv.bin", "kinrou5.bin", "mpk106.bin", "mpk103.bin", "opx4kss.bin", "mbr143.bin"};

static int give_drivers(const char *dir) {
  int given = 0;
  for (unsigned k = 0; k < 6; k++) {
    char path[1024];
    snprintf(path, sizeof(path), "%s/%s", dir, driver_files[k]);
    FILE *f = fopen(path, "rb");
    if (!f) continue;
    fclose(f);
    uint32_t n;
    uint8_t *bytes = read_file(path, &n);
    uint8_t *in_pool = pooled(bytes, n);
    // the one the module holds (MGSDRV) is not given: the file of it is for the reference
    if (fm98_kss_drivers() & (1u << k)) {
      fm98_free(in_pool);
      free(bytes);
      continue;
    }
    const int r = fm98_kss_set_driver(k, in_pool, n);
    fm98_free(in_pool);
    free(bytes);
    if (r != 0) {
      fprintf(stderr, "driver %s refused (%d)\n", driver_files[k], r);
      return -1;
    }
    given++;
  }
  return given;
}

static int cmd_pcm(int argc, char **argv) {
  const char *song = 0, *out = 0, *mbk = 0, *drivers = 0;
  long frames = 0, skip = 0, block = 4096;
  unsigned mask_a = 0, mask_b = 0;
  int mbm = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--mbk") && i + 1 < argc) mbk = argv[++i];
    else if (!strcmp(argv[i], "--drivers") && i + 1 < argc) drivers = argv[++i];
    else if (!strcmp(argv[i], "--mbm")) mbm = 1;
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--skip") && i + 1 < argc) skip = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) sscanf(argv[++i], "%i,%i", &mask_a, &mask_b);
    else return 2;
  }
  if (!song || !out || frames <= 0 || block <= 0 || block > 16384) return 2;
  if (drivers && give_drivers(drivers) < 0) return 2;
  fm98_kss_set_mask(mask_a, mask_b);
  uint32_t n;
  uint8_t *bytes = read_file(song, &n);
  const int r = mbm ? fm98_kss_load_mbm(pooled(bytes, n), n) : fm98_kss_load(pooled(bytes, n), n);
  if (r != 0) {
    fprintf(stderr, "load refused (%d)\n", r);
    return 3;
  }
  if (mbk) {
    uint8_t *b = read_file(mbk, &n);
    if (fm98_kss_load_pcm(0, pooled(b, n), n) != 0) return 2;
  }
  for (long done = 0; done < skip;) {
    long k = skip - done > 48000 * 5 ? 48000 * 5 : skip - done;
    if (fm98_kss_skip((uint32_t)k) < 0) return 2;
    done += k;
  }
  int16_t *pcm = (int16_t *)fm98_alloc((uint32_t)block * 4);
  FILE *f = fopen(out, "wb");
  if (!f || !pcm) return 2;
  for (long done = 0; done < frames; done += block) {
    long k = frames - done > block ? block : frames - done;
    int rr = fm98_kss_render(pcm, (uint32_t)k);
    if (rr < 0) {
      fprintf(stderr, "render gave %d\n", rr);
      return 2;
    }
    fwrite(pcm, 4, (size_t)k, f);
  }
  fclose(f);
  return 0;
}

int KSS_isBGMdata(uint8_t *data, uint32_t size);

// harness sniff FILE...: libkss's test for MuSICA's .bgm on each file (on a copy with the zeros after it that the wrapper gives a song), one 0 or 1 a line.
// kssSniff.ts is the same test written again for the page: scripts/fm-audio/kss-test/sniff-cross.mjs compares the two.
static int cmd_sniff(int argc, char **argv) {
  for (int i = 0; i < argc; i++) {
    uint32_t n;
    uint8_t *bytes = read_file(argv[i], &n);
    uint8_t *padded = calloc(1, (size_t)n + 0x20100);
    memcpy(padded, bytes, n);
    printf("%d\n", n >= 4 ? KSS_isBGMdata(padded, n) : 0);
    free(padded);
    free(bytes);
  }
  return 0;
}

#include "fuzz.inc"

int main(int argc, char **argv) {
  if (argc >= 2 && !strcmp(argv[1], "pcm")) return cmd_pcm(argc - 2, argv + 2);
  if (argc >= 2 && !strcmp(argv[1], "fuzz")) return cmd_fuzz(argc - 2, argv + 2);
  if (argc >= 2 && !strcmp(argv[1], "sniff")) return cmd_sniff(argc - 2, argv + 2);
  fprintf(stderr, "usage: harness pcm|fuzz ...\n");
  return 2;
}
