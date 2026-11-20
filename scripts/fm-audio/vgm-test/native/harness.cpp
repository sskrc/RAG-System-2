// The native harness of the register-log engine (fm-music-viewer-f5-2026-11-20.md): the engine's own wrapper.cpp, built with g++, driven from the
// command line.
//
//   harness pcm  --song F --frames N --out F [--block B] [--skip N] [--loops L] [--mask LO,HI]
//       Loads a song and writes N frames of PCM (stereo, int16, little endian), made by render calls of B frames.
//   harness info --song F
//       Prints what the engine says of a song: the text lines, the length, the voices.
//   harness fuzz --seed S --count N [--chaos PERCENT]
//       The memory-safety fuzz (built with ASan and UBSan): damaged files of the five formats (fuzz.inc), loaded and played, with calls out
//       of order between. Prints the number of files loaded and the calls made; any error is the sanitizers' (non-zero exit), a hang is the
//       caller's timeout (and a case that takes more than SLOW_MS is reported).
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <vector>

extern "C" {
uint8_t *fmvgm_alloc(uint32_t len);
int fmvgm_free(uint8_t *ptr);
int fmvgm_layout(int index);
void fmvgm_unload(void);
int fmvgm_load(const uint8_t *data, uint32_t len, int track);
void fmvgm_set_mask(uint32_t lo, uint32_t hi);
int fmvgm_render(int16_t *out, uint32_t frames);
int fmvgm_skip(uint32_t frames);
int fmvgm_state(uint32_t *out, uint32_t cap_words);
int fmvgm_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out4);
int fmvgm_text(uint32_t line, uint8_t *out, uint32_t cap);
}

typedef std::vector<uint8_t> Bytes;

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

static const char *arg(int argc, char **argv, const char *name, const char *def) {
  for (int i = 2; i + 1 < argc; i++)
    if (!strcmp(argv[i], name)) return argv[i + 1];
  return def;
}

#include "fuzz.inc"

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *cmd = argv[1];
  if (!strcmp(cmd, "fuzz")) return fuzz_main(argc, argv);
  const char *song = arg(argc, argv, "--song", nullptr);
  if (!song) return 2;
  Bytes file = read_file(song);
  uint8_t *p = fmvgm_alloc((uint32_t)(file.empty() ? 1 : file.size()));
  if (!p) return 3;
  if (!file.empty()) memcpy(p, file.data(), file.size());
  const char *mask = arg(argc, argv, "--mask", nullptr);
  if (mask) {
    unsigned long lo = 0, hi = 0;
    sscanf(mask, "%lu,%lu", &lo, &hi);
    fmvgm_set_mask((uint32_t)lo, (uint32_t)hi);
  }
  int r = fmvgm_load(p, (uint32_t)file.size(), 0);
  fmvgm_free(p);
  if (r < 0) {
    printf("load failed %d\n", r);
    return 1;
  }
  uint32_t loops = (uint32_t)atoi(arg(argc, argv, "--loops", "2"));
  uint8_t *scratch = fmvgm_alloc(4096);
  uint32_t *m = (uint32_t *)fmvgm_alloc(16);
  fmvgm_measure(loops, 50000, m);
  if (!strcmp(cmd, "info")) {
    for (int line = 0; line < 40; line++) {
      int n = fmvgm_text((uint32_t)line, scratch, 512);
      if (n > 0) printf("text %d: %.*s\n", line, n, (char *)scratch);
    }
    printf("measure: result %u frames %u loop %u\n", m[0], m[2], m[3]);
    return 0;
  }
  if (!strcmp(cmd, "pcm")) {
    const uint32_t frames = (uint32_t)atoi(arg(argc, argv, "--frames", "44100"));
    const uint32_t block = (uint32_t)atoi(arg(argc, argv, "--block", "4096"));
    const uint32_t skip = (uint32_t)atoi(arg(argc, argv, "--skip", "0"));
    FILE *out = fopen(arg(argc, argv, "--out", "/dev/null"), "wb");
    int16_t *buf = (int16_t *)fmvgm_alloc(8192 * 4);
    for (uint32_t s = skip; s;) {
      uint32_t n = s > 100000 ? 100000 : s;
      if (fmvgm_skip(n) < 0) return 1;
      s -= n;
    }
    for (uint32_t done = 0; done < frames;) {
      uint32_t n = frames - done < block ? frames - done : block;
      if (fmvgm_render(buf, n) < 0) return 1;
      fwrite(buf, 4, n, out);
      done += n;
    }
    fclose(out);
    return 0;
  }
  return 2;
}
