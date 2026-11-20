// The reference of the GME engine's sound (fm-music-viewer-f8-2026-11-15.md): libgme's own path, as its demo uses it (gme_open_data, which
// gives the emulator libgme's own Effects_Buffer), with no wrapper. build.sh GME_STOCK=1 builds it.
//
//   stock --song F [--track N] --frames N --out F [--block B] [--mask M]
//       Writes N frames of PCM (stereo, int16, little endian) as gme_play makes them.
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "gme.h"

int main(int argc, char **argv) {
  const char *song = 0, *out = 0;
  long frames = 0, block = 4096;
  int track = 0;
  unsigned mask = 0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--song") && i + 1 < argc) song = argv[++i];
    else if (!strcmp(argv[i], "--out") && i + 1 < argc) out = argv[++i];
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--block") && i + 1 < argc) block = atol(argv[++i]);
    else if (!strcmp(argv[i], "--track") && i + 1 < argc) track = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--mask") && i + 1 < argc) mask = (unsigned)strtoul(argv[++i], 0, 0);
  }
  if (!song || !out || frames <= 0) return 2;
  FILE *f = fopen(song, "rb");
  if (!f) return 2;
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *data = (uint8_t *)malloc(n ? n : 1);
  if (fread(data, 1, (size_t)n, f) != (size_t)n) return 2;
  fclose(f);
  Music_Emu *emu;
  const char *e = gme_open_data(data, n, &emu, 44100);
  if (e) { fprintf(stderr, "open: %s\n", e); return 1; }
  if ((e = gme_start_track(emu, track))) { fprintf(stderr, "start: %s\n", e); return 1; }
  gme_mute_voices(emu, (int)mask);
  FILE *o = fopen(out, "wb");
  short *buf = (short *)malloc(block * 4);
  for (long done = 0; done < frames;) {
    long k = frames - done < block ? frames - done : block;
    if ((e = gme_play(emu, (int)k * 2, buf))) { fprintf(stderr, "play: %s\n", e); return 1; }
    fwrite(buf, 4, (size_t)k, o);
    done += k;
  }
  fclose(o);
  gme_delete(emu);
  return 0;
}
