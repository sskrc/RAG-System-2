// The reference of the KSS engine's PCM (fm-music-viewer-f7-2026-11-15.md): libkss as it is (no patch of ours), driven as its own example
// kss2wav drives it with -n2 -r48000 (the quality high, the PSG to the left, the SCC to the right, the OPLL's channels spread).
//
//   ref --song F --frames N --out F [--mbm] [--mbk F] [--drivers DIR] [--mask A,B] [--song-no K]
//
// The engine's PCM of the same song is the same bytes (the golden of the tests: kss-engine.test.mjs).
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "kssplay.h"

int KSS_set_mbk(const uint8_t *mbkp);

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

int main(int argc, char **argv) {
  const char *song = 0, *out = 0, *mbk = 0, *drivers = 0;
  long frames = 0;
  unsigned mask_a = 0, mask_b = 0;
  int mbm = 0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--mbk") && i + 1 < argc) mbk = argv[++i];
    else if (!strcmp(argv[i], "--drivers") && i + 1 < argc) drivers = argv[++i];
    else if (!strcmp(argv[i], "--mbm")) mbm = 1;
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) sscanf(argv[++i], "%i,%i", &mask_a, &mask_b);
    else return 2;
  }
  if (!song || !out || frames <= 0) return 2;
  if (drivers) {
    static const char *files[6] = {"mgsdrv.bin", "kinrou5.bin", "mpk106.bin", "mpk103.bin", "opx4kss.bin", "mbr143.bin"};
    for (int k = 0; k < 6; k++) {
      char path[1024];
      snprintf(path, sizeof(path), "%s/%s", drivers, files[k]);
      FILE *f = fopen(path, "rb");
      if (!f) continue;
      fclose(f);
      uint32_t n;
      uint8_t *b = read_file(path, &n);
      int r = k == 0 ? KSS_set_mgsdrv(b, n) : k == 1 ? KSS_set_kinrou(b, n) : k == 2 ? KSS_set_mpk106(b, n) : k == 3 ? KSS_set_mpk103(b, n) : k == 4 ? KSS_set_opxdrv(b, n) : KSS_set_mbmdrv(b, n);
      if (r) return 2;
    }
  }
  uint32_t n;
  uint8_t *bytes = read_file(song, &n);
  if (mbk) {
    uint32_t m;
    uint8_t *b = read_file(mbk, &m);
    uint8_t *full = calloc(1, 0x8038);
    memcpy(full, b, m < 0x8038 ? m : 0x8038);
    KSS_set_mbk(full);
  }
  KSS *kss = KSS_bin2kss(bytes, n, mbm ? "song.mbm" : 0);
  if (!kss) {
    fprintf(stderr, "not a song\n");
    return 3;
  }
  KSSPLAY *p = KSSPLAY_new(48000, 2, 16);
  KSSPLAY_set_data(p, kss);
  KSSPLAY_reset(p, kss->trk_min, 0);
  KSSPLAY_set_device_quality(p, KSS_DEVICE_PSG, 1);
  KSSPLAY_set_device_quality(p, KSS_DEVICE_SCC, 1);
  KSSPLAY_set_device_quality(p, KSS_DEVICE_OPLL, 1);
  KSSPLAY_set_device_pan(p, KSS_DEVICE_PSG, -32);
  KSSPLAY_set_device_pan(p, KSS_DEVICE_SCC, 32);
  p->opll_stereo = 1;
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 0, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 1, 2);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 2, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 3, 2);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 4, 1);
  KSSPLAY_set_channel_pan(p, KSS_DEVICE_OPLL, 5, 2);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_PSG, mask_a & 7);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_SCC, (mask_a >> 3) & 0x1f);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_OPLL, (mask_a >> 8) & 0x3fff);
  KSSPLAY_set_channel_mask(p, KSS_DEVICE_OPL, mask_b & 0x7fff);
  FILE *f = fopen(out, "wb");
  if (!f) return 2;
  int16_t *buf = malloc(4096 * 4);
  for (long done = 0; done < frames; done += 4096) {
    long k = frames - done > 4096 ? 4096 : frames - done;
    KSSPLAY_calc(p, buf, (uint32_t)k);
    fwrite(buf, 4, (size_t)k, f);
  }
  fclose(f);
  return 0;
}
