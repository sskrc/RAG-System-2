// The native harness of the FMP engine (fm-music-viewer-f3-2026-11-15.md): the engine's own wrapper.c (and common/), built
// with gcc/g++ against the pinned upstreams (build.sh next to it), driven from the command line. The PMD engine has the same
// (scripts/fm-audio/pmd-test/native).
//
//   harness pcm  --song F --frames N --out F [--chip 0|1] [--ssg 0|1] [--rom F] [--pvi F] [--ppz F] [--block B] [--mask M] [--skip N]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian).
//   harness fuzz --seed S --count N [--seeds A.opi,B.m86] [--chip 0|1] [--ssg 0|1]
//       The memory-safety fuzz (built with ASan and UBSan): damaged songs, songs made of random commands in the four
//       headers of the format, calls with wrong pointers and sizes, the core changed at the wrong moment. Prints the number
//       of songs loaded and the calls made; any error is the sanitizers' (non-zero exit), a hang is the caller's timeout.
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

uint8_t *fm98_alloc(uint32_t len);
int fm98_free(uint8_t *ptr);
int fm98_set_rhythm_rom(const uint8_t *rom, uint32_t len);
int fm98_fmp_load(const uint8_t *data, uint32_t len);
void fm98_fmp_unload(void);
int fm98_fmp_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len);
int fm98_fmp_render(int16_t *out, uint32_t frames);
int fm98_fmp_skip(uint32_t frames);
void fm98_fmp_set_mask(uint32_t opna_mask, uint32_t ppz8_mask);
int fm98_fmp_set_core(uint32_t chip, uint32_t ssg);
uint32_t fm98_fmp_core(uint32_t which);
int fm98_fmp_state(uint32_t *out, uint32_t cap_words);
int fm98_fmp_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out);
int fm98_fmp_text(uint32_t line, uint8_t *out, uint32_t cap);
int fm98_fmp_tone_count(void);
int fm98_fmp_ssg_tone_count(void);
int fm98_fmp_tone(uint32_t index, uint32_t *out);
int fm98_fmp_ssg_tone(uint32_t index, uint32_t *out);
int fm98_fmp_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap);
int fm98_fmp_pcm_status(uint32_t slot);
uint32_t fm98_fmp_ppz_digest(void);
int fm98_set_options(uint32_t ssg_ymf288, uint32_t ssg_mix_q16, uint32_t fm_hires_sin, uint32_t fm_hires_env, uint32_t ppz8_interp);
int fm98_tone_string(uint32_t format, const uint32_t *tone, char *buf, uint32_t cap);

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

static int cmd_pcm(int argc, char **argv) {
  const char *song = 0, *out = 0, *rom = 0, *pvi = 0, *ppz = 0;
  long frames = 0, skip = 0, block = 4096;
  unsigned chip = 1, ssg = 0, mask = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--rom") && i + 1 < argc) rom = argv[++i];
    else if (!strcmp(argv[i], "--pvi") && i + 1 < argc) pvi = argv[++i];
    else if (!strcmp(argv[i], "--ppz") && i + 1 < argc) ppz = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--skip") && i + 1 < argc) skip = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--chip") && i + 1 < argc) chip = (unsigned)atoi(argv[++i]);
    else if (!strcmp(argv[i], "--ssg") && i + 1 < argc) ssg = (unsigned)atoi(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) mask = (unsigned)strtoul(argv[++i], 0, 0);
    else return 2;
  }
  if (!song || !out || frames <= 0 || block <= 0 || block > 16384) return 2;
  if (fm98_fmp_set_core(chip, ssg) != 0) return 2;
  if (rom) {
    uint32_t n;
    uint8_t *bytes = read_file(rom, &n);
    if (fm98_set_rhythm_rom(pooled(bytes, n), n) != 0) return 2;
  }
  fm98_fmp_set_mask(mask, 0);
  uint32_t n;
  uint8_t *bytes = read_file(song, &n);
  if (fm98_fmp_load(pooled(bytes, n), n) != 0) {
    fprintf(stderr, "load refused\n");
    return 2;
  }
  if (pvi) {
    uint8_t *b = read_file(pvi, &n);
    if (fm98_fmp_load_pcm(0, pooled(b, n), n) != 0) return 2;
  }
  if (ppz) {
    uint8_t *b = read_file(ppz, &n);
    if (fm98_fmp_load_pcm(1, pooled(b, n), n) != 0) return 2;
  }
  for (long done = 0; done < skip;) {
    long k = skip - done > 55467 * 5 ? 55467 * 5 : skip - done;
    if (fm98_fmp_skip((uint32_t)k) < 0) return 2;
    done += k;
  }
  int16_t *pcm = (int16_t *)fm98_alloc((uint32_t)block * 4);
  FILE *f = fopen(out, "wb");
  if (!f || !pcm) return 2;
  for (long done = 0; done < frames; done += block) {
    long k = frames - done > block ? block : frames - done;
    int r = fm98_fmp_render(pcm, (uint32_t)k);
    if (r < 0) {
      fprintf(stderr, "render gave %d\n", r);
      return 2;
    }
    fwrite(pcm, 4, (size_t)k, f);
  }
  fclose(f);
  return 0;
}

#include "fuzz.inc"

int main(int argc, char **argv) {
  if (argc >= 2 && !strcmp(argv[1], "pcm")) return cmd_pcm(argc - 2, argv + 2);
  if (argc >= 2 && !strcmp(argv[1], "fuzz")) return cmd_fuzz(argc - 2, argv + 2);
  fprintf(stderr, "usage: harness pcm|fuzz ...\n");
  return 2;
}
