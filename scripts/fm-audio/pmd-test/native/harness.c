// The native harness of the PMD engine (fm-music-viewer-f2e3-2026-11-15.md): the engine's own wrapper.c and ymfm_host.cpp,
// built with gcc/g++ against the pinned upstreams (build.sh next to it), driven from the command line.
//
//   harness pcm  --song F --frames N --out F [--chip 0|1] [--ssg 0|1] [--rom F] [--ppc F] [--ppz1 F] [--ppz2 F] [--trace F] [--block B]
//                [--mask M] [--skip N]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian). --trace writes the register
//       writes that reached the ymfm chip, "<unit> <reg hex> <value hex>", for the ymfm tool of
//       scripts/fm-audio/chip-compare (--trace-unit output), which plays them into ymfm outside this engine.
//   harness replay --trace F --frames N --out F [--rom F]
//       A register trace of scripts/fm-audio/chip-compare played into the engine's ymfm host (ymfm's SSG), PCM written.
//   harness fuzz --seed S --count N [--seeds A.m,B.m] [--chip 0|1] [--ssg 0|1] [--structured PERCENT]
//       --structured: the percent of the cases whose song is made by make_song2 (fuzz.inc): the header, the parts and the commands of the format with the
//       values that matter, with PPC/PVI/PZI files made to match (F3b). 0 (the default) is the cases of before.
//       The memory-safety fuzz (built with ASan and UBSan): damaged songs, calls with wrong pointers and sizes,
//       the core changed at the wrong moment. Prints the number of songs loaded and the calls made; any error is
//       the sanitizers' (non-zero exit), a hang is the caller's timeout.
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ymfm_host.h"

uint8_t *fm98_alloc(uint32_t len);
int fm98_free(uint8_t *ptr);
int fm98_set_rhythm_rom(const uint8_t *rom, uint32_t len);
int fm98_pmd_load(const uint8_t *data, uint32_t len);
void fm98_pmd_unload(void);
int fm98_pmd_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len);
int fm98_pmd_render(int16_t *out, uint32_t frames);
int fm98_pmd_skip(uint32_t frames);
void fm98_pmd_set_mask(uint32_t opna_mask, uint32_t ppz8_mask);
int fm98_pmd_set_core(uint32_t chip, uint32_t ssg);
uint32_t fm98_pmd_core(uint32_t which);
int fm98_pmd_state(uint32_t *out, uint32_t cap_words);
int fm98_pmd_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out);
int fm98_pmd_text(uint32_t line, uint8_t *out, uint32_t cap);
int fm98_pmd_tone_count(void);
int fm98_pmd_tone(uint32_t index, uint32_t *out);
int fm98_pmd_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap);
int fm98_pmd_pcm_status(uint32_t slot);
int fm98_set_options(uint32_t ssg_ymf288, uint32_t ssg_mix_q16, uint32_t fm_hires_sin, uint32_t fm_hires_env, uint32_t ppz8_interp);
int fm98_tone_string(uint32_t format, const uint32_t *tone, char *buf, uint32_t cap);
uint32_t fm98_layout(uint32_t which);
extern void (*fm98_test_trace)(uint64_t unit, unsigned reg, unsigned val);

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

static FILE *trace_file;
static void trace(uint64_t unit, unsigned reg, unsigned val) {
  fprintf(trace_file, "%llu %x %x\n", (unsigned long long)unit, reg, val);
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
  const char *song = 0, *out = 0, *rom = 0, *ppc = 0, *trace_path = 0, *ppz1 = 0, *ppz2 = 0;
  long frames = 0, skip = 0, block = 4096;
  unsigned chip = 1, ssg = 0, mask = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--rom") && i + 1 < argc) rom = argv[++i];
    else if (!strcmp(argv[i], "--ppc") && i + 1 < argc) ppc = argv[++i];
    else if (!strcmp(argv[i], "--ppz1") && i + 1 < argc) ppz1 = argv[++i];
    else if (!strcmp(argv[i], "--ppz2") && i + 1 < argc) ppz2 = argv[++i];
    else if (!strcmp(argv[i], "--trace") && i + 1 < argc) trace_path = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--skip") && i + 1 < argc) skip = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--chip") && i + 1 < argc) chip = (unsigned)atoi(argv[++i]);
    else if (!strcmp(argv[i], "--ssg") && i + 1 < argc) ssg = (unsigned)atoi(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) mask = (unsigned)strtoul(argv[++i], 0, 0);
    else return 2;
  }
  if (!song || !out || frames <= 0 || block <= 0 || block > 16384) return 2;
  if (fm98_pmd_set_core(chip, ssg) != 0) return 2;
  if (trace_path) {
    trace_file = fopen(trace_path, "w");
    if (!trace_file) return 2;
    fprintf(trace_file, "fm-rtrace 1\n");
    fm98_test_trace = trace;
  }
  if (rom) {
    uint32_t n;
    uint8_t *bytes = read_file(rom, &n);
    if (fm98_set_rhythm_rom(pooled(bytes, n), n) != 0) return 2;
  }
  fm98_pmd_set_mask(mask, 0);
  uint32_t n;
  uint8_t *bytes = read_file(song, &n);
  if (fm98_pmd_load(pooled(bytes, n), n) != 0) {
    fprintf(stderr, "load refused\n");
    return 2;
  }
  if (ppc) {
    uint8_t *b = read_file(ppc, &n);
    if (fm98_pmd_load_pcm(0, pooled(b, n), n) != 0) return 2;
  }
  if (ppz1 || ppz2) {  // a PVI or a PZI in the PPZ8 bank 1 or 2 (the same slots fm98_pmd_load_pcm gives them)
    for (int k = 0; k < 2; k++) {
      const char *path = k ? ppz2 : ppz1;
      if (!path) continue;
      uint8_t *b = read_file(path, &n);
      if (fm98_pmd_load_pcm((uint32_t)(1 + k), pooled(b, n), n) != 0) { fprintf(stderr, "ppz load refused\n"); return 2; }
    }
  }
  for (long done = 0; done < skip;) {
    long k = skip - done > 55467 * 5 ? 55467 * 5 : skip - done;
    if (fm98_pmd_skip((uint32_t)k) < 0) return 2;
    done += k;
  }
  int16_t *pcm = (int16_t *)fm98_alloc((uint32_t)block * 4);
  FILE *f = fopen(out, "wb");
  if (!f || !pcm) return 2;
  for (long done = 0; done < frames; done += block) {
    long k = frames - done > block ? block : frames - done;
    int r = fm98_pmd_render(pcm, (uint32_t)k);
    if (r < 0) {
      fprintf(stderr, "render gave %d\n", r);
      return 2;
    }
    fwrite(pcm, 4, (size_t)k, f);
  }
  fclose(f);
  if (trace_file) fclose(trace_file);
  return 0;
}

// replay: a register trace of scripts/fm-audio/chip-compare (scenes.py, rtrace.py: "<frame> <reg hex> <value hex>") played into the engine's ymfm
// host (ymfm_host.h) directly, with the host's own time (a write at frame t is made at unit 18 t, or when the chip is free of the one before, and
// takes its 24 units), and the PCM written. ymfm's SSG (the tool of chip-compare makes that one). The same trace into ymfm-tool.cpp
// (--write-gap 24) is the same PCM: the host is ymfm and the time of a write.
static int cmd_replay(int argc, char **argv) {
  const char *trace_path = 0, *out = 0, *rom_path = 0;
  long frames = 0;
  for (int i = 0; i < argc; i++) {
    if (!strcmp(argv[i], "--trace") && i + 1 < argc) trace_path = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--rom") && i + 1 < argc) rom_path = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else return 2;
  }
  if (!trace_path || !out || frames <= 0) return 2;
  static uint8_t ram[YMFMH_RAM_SIZE];
  static uint8_t rom[YMFMH_ROM_SIZE];
  memset(ram, 0, sizeof(ram));
  if (rom_path) {
    uint32_t n;
    uint8_t *bytes = read_file(rom_path, &n);
    if (n != YMFMH_ROM_SIZE) return 2;
    memcpy(rom, bytes, n);
  }
  struct ymfmh_hooks none;
  memset(&none, 0, sizeof(none));
  ymfmh_reset(&none, ram, rom_path ? rom : 0, YMFMH_SSG_YMFM, 0x10000, 0);
  int16_t *pcm = malloc((size_t)frames * 4);
  if (!pcm) return 2;
  long made = 0;
  FILE *f = fopen(trace_path, "r");
  if (!f) return 2;
  char line[256];
  int head = 1;
  while (fgets(line, sizeof line, f)) {
    if (head) {
      if (strncmp(line, "fm-rtrace 1", 11)) return 2;
      head = 0;
      continue;
    }
    if (line[0] == '#') continue;
    unsigned long long t;
    unsigned reg, val;
    if (sscanf(line, "%llu %x %x", &t, &reg, &val) != 3) continue;
    if ((long)t > frames) t = (unsigned long long)frames;
    while (made < frames && ymfmh_units() < YMFMH_UNITS_PER_FRAME * t) {
      if (ymfmh_render(pcm + 2 * made, 1) < 0) return 2;
      made++;
    }
    if (made >= frames) break;
    ymfmh_write(reg, val);
  }
  fclose(f);
  while (made < frames) {
    if (ymfmh_render(pcm + 2 * made, 1) < 0) return 2;
    made++;
  }
  FILE *o = fopen(out, "wb");
  if (!o) return 2;
  fwrite(pcm, 4, (size_t)frames, o);
  fclose(o);
  free(pcm);
  return 0;
}

#include "fuzz.inc"

int main(int argc, char **argv) {
  if (argc >= 2 && !strcmp(argv[1], "pcm")) return cmd_pcm(argc - 2, argv + 2);
  if (argc >= 2 && !strcmp(argv[1], "fuzz")) return cmd_fuzz(argc - 2, argv + 2);
  if (argc >= 2 && !strcmp(argv[1], "replay")) return cmd_replay(argc - 2, argv + 2);
  fprintf(stderr, "usage: harness pcm|fuzz ...\n");
  return 2;
}
