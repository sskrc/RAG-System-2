// The native harness of the MDX engine (fm-music-viewer-f6-2026-11-15.md): the engine's own wrapper.c, opm_dispatch.c and opm_nuked.c,
// built with gcc against the pinned upstreams (build.sh next to it), driven from the command line. The PMD and FMP engines have the same
// (scripts/fm-audio/pmd-test/native, fmp-test/native).
//
//   harness pcm  --song F --frames N --out F [--pdx F] [--block B] [--mask FM,PCM] [--mask-at FRAME,FM,PCM ...] [--skip N]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian, 62500 Hz). --mask-at changes the mask at the block that
//       starts at FRAME (as many times as it is given).
//   harness trace --song F --frames N --out F [--pdx F]
//       The same, and the YM2151 writes it made, as records of 6 bytes (u32 frame, register, value) in --out.trace
//       (the frame is how many frames the chip had been asked for): what opm-tool in opm-compare/ takes.
//   harness fuzz --seed S --count N [--seeds A.mdx,B.mdx] [--structured PERCENT]
//       The memory-safety fuzz (built with ASan and UBSan): damaged songs and songs made of random commands in the layout of the
//       format, damaged PDX files, calls with wrong pointers and sizes. Prints the number of songs
//       loaded and the calls made; any error is the sanitizers' (non-zero exit), a hang is the alarm's (SIGALRM, non-zero exit).
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

uint8_t *fm98_alloc(uint32_t len);
int fm98_free(uint8_t *ptr);
int fm98_mdx_load(const uint8_t *data, uint32_t len);
void fm98_mdx_unload(void);
int fm98_mdx_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len);
int fm98_mdx_render(int16_t *out, uint32_t frames);
int fm98_mdx_skip(uint32_t frames);
void fm98_mdx_set_mask(uint32_t fm, uint32_t pcm);
int fm98_mdx_state(uint32_t *out, uint32_t cap_words);
int fm98_mdx_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out);
int fm98_mdx_text(uint32_t line, uint8_t *out, uint32_t cap);
int fm98_mdx_tone_count(void);
int fm98_mdx_tone(uint32_t index, uint32_t *out);
int fm98_mdx_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap);
int fm98_mdx_pcm_status(uint32_t slot);
uint32_t fm98_layout(uint32_t which);
extern void (*fm98_test_trace)(unsigned reg, unsigned val);
extern uint64_t opm_test_now;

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

static FILE *trace_file;
static void write_trace(unsigned reg, unsigned val) {
  const uint32_t t = (uint32_t)opm_test_now;
  unsigned char rec[6];
  memcpy(rec, &t, 4);
  rec[4] = (unsigned char)reg;
  rec[5] = (unsigned char)val;
  fwrite(rec, 1, 6, trace_file);
}

static int cmd_pcm(int argc, char **argv, int tracing) {
  const char *song = 0, *out = 0, *pdx = 0;
  long frames = 0, skip = 0, block = 4096;
  unsigned mask_fm = 0, mask_pcm = 0;
  long at[16][3];
  int ats = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--pdx") && i + 1 < argc) pdx = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--skip") && i + 1 < argc) skip = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) sscanf(argv[++i], "%i,%i", (int *)&mask_fm, (int *)&mask_pcm);
    else if (!strcmp(argv[i], "--mask-at") && i + 1 < argc && ats < 16) { sscanf(argv[++i], "%li,%li,%li", &at[ats][0], &at[ats][1], &at[ats][2]); ats++; }
    else return 2;
  }
  if (!song || !out || frames <= 0 || block <= 0 || block > 16384) return 2;
  fm98_mdx_set_mask(mask_fm, mask_pcm);
  uint32_t n;
  uint8_t *bytes = read_file(song, &n);
  if (tracing) {
    char path[4096];
    snprintf(path, sizeof(path), "%s.trace", out);
    trace_file = fopen(path, "wb");
    if (!trace_file) return 2;
    fm98_test_trace = write_trace;
  }
  uint8_t *sp = pooled(bytes, n);
  if (fm98_mdx_load(sp, n) != 0) {
    fprintf(stderr, "load refused\n");
    return 2;
  }
  fm98_free(sp);
  if (pdx) {
    uint8_t *b = read_file(pdx, &n);
    uint8_t *pb = pooled(b, n);
    if (fm98_mdx_load_pcm(0, pb, n) != 0) return 2;
    fm98_free(pb);
    free(b);
  }
  for (long done = 0; done < skip;) {
    long k = skip - done > 62500 * 5 ? 62500 * 5 : skip - done;
    if (fm98_mdx_skip((uint32_t)k) < 0) return 2;
    done += k;
  }
  int16_t *pcm = (int16_t *)fm98_alloc((uint32_t)block * 4);
  FILE *f = fopen(out, "wb");
  if (!f || !pcm) return 2;
  for (long done = 0; done < frames; done += block) {
    long k = frames - done > block ? block : frames - done;
    for (int a = 0; a < ats; a++) {
      if (at[a][0] == done) fm98_mdx_set_mask((uint32_t)at[a][1], (uint32_t)at[a][2]);
    }
    int r = fm98_mdx_render(pcm, (uint32_t)k);
    if (r < 0) {
      fprintf(stderr, "render gave %d\n", r);
      return 2;
    }
    fwrite(pcm, 4, (size_t)k, f);
  }
  fclose(f);
  if (trace_file) fclose(trace_file);
  free(bytes);
  return 0;
}

#include "fuzz.inc"

int main(int argc, char **argv) {
  if (argc >= 2 && !strcmp(argv[1], "pcm")) return cmd_pcm(argc - 2, argv + 2, 0);
  if (argc >= 2 && !strcmp(argv[1], "trace")) return cmd_pcm(argc - 2, argv + 2, 1);
  if (argc >= 2 && !strcmp(argv[1], "fuzz")) return cmd_fuzz(argc - 2, argv + 2);
  fprintf(stderr, "usage: harness pcm|trace|fuzz ...\n");
  return 2;
}
