// F2e-1: the Nuked-OPN2 side of the chip comparison (fm-music-viewer-f2e1-2026-11-14.md, fm-chip-cores-2026-11-15.md).
//
// Nuked-OPN2 (Nuke.YKT, LGPL-2.1+) is a gate-level model of the YM3438 (OPN2) made from a decapped die. It is the
// reference the two cores are measured against, and the reference is not the YM2608: the FM part of the OPNA has the same
// 6 channels, 4 operators and 8 algorithms, but its output stage is another one (see the record for what is and is not
// the core's difference). Only the FM registers go in: 0x22 (LFO), 0x24-0x28, 0x30-0xb6 of both banks. The SSG, the
// rhythm, ADPCM-B, the prescaler and everything else the OPN2 does not have are dropped.
//
// Reads the same trace as the other two tools ("fm-rtrace 1", "<frame> <reg hex> <value hex>") and writes PCM at the
// rate of a frame. One call of OPN2_Clock is one internal cycle (master clock / 6) and 24 cycles are one FM sample, so
// a master clock of 7987200 Hz (the OPNA's) makes exactly 7987200 / 144 samples a second: the same frames as the others,
// with no resampling. A frame is the sum of the 24 outputs of its cycles (the chip serialises the 6 channels, each of
// them in 3 of 4 cycles), times a gain that makes a sine of the full level the same size as libopna's.
//
// Time inside a frame: like ymfm, Nuked looks at key states in the cycle of a slot, and a driver on an emulator writes
// in no time. --write-gap C makes a write (address, then data) take C cycles (32 cycles = 192 master clocks = 24 us,
// the same time as ymfm-tool's default); 0 plays the writes of a frame at once (2 cycles apart).
//
// Nuked-OPN2 is the pinned commit of nuked.json, used as it is.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "ym3438.h"

static ym3438_t chip;
static long pos;      // cycles made
static long end_pos;
static double *acc_l, *acc_r;

static void run_to(long target) {
  if (target > end_pos) target = end_pos;
  for (; pos < target; pos++) {
    Bit16s buf[2];
    OPN2_Clock(&chip, buf);
    acc_l[pos / 24] += buf[0];
    acc_r[pos / 24] += buf[1];
  }
}

static int wanted(unsigned reg) {
  unsigned low = reg & 0xff;
  if (reg < 0x100) {
    if (low == 0x22 || (low >= 0x24 && low <= 0x28)) return low != 0x29;
  }
  if (low >= 0x30 && low <= 0xb6 && (low & 3) != 3) return 1;
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "nuked-tool TRACE --frames N --pcm OUT [--write-gap CYCLES] [--gain G]\n"); return 2; }
  const char *trace_path = argv[1], *pcm_path = 0;
  long frames = -1, gap = 32;
  double gain = 16.0 / 3.0;
  for (int i = 2; i < argc; i++) {
    if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames = atol(argv[++i]);
    else if (!strcmp(argv[i], "--pcm") && i + 1 < argc) pcm_path = argv[++i];
    else if (!strcmp(argv[i], "--write-gap") && i + 1 < argc) gap = atol(argv[++i]);
    else if (!strcmp(argv[i], "--gain") && i + 1 < argc) gain = atof(argv[++i]);
    else return 2;
  }
  if (frames <= 0 || !pcm_path) return 2;
  end_pos = 24L * frames;
  acc_l = calloc((size_t)frames, sizeof(double));
  acc_r = calloc((size_t)frames, sizeof(double));
  OPN2_SetChipType(ym3438_mode_readmode);  // the YM3438: no ladder effect of the YM2612's DAC
  OPN2_Reset(&chip);
  FILE *f = fopen(trace_path, "r");
  if (!f) return 2;
  char line[256];
  int head = 1;
  unsigned long long t;
  unsigned reg, val;
  while (fgets(line, sizeof line, f)) {
    if (head) {
      if (strncmp(line, "fm-rtrace 1", 11)) { fprintf(stderr, "not a trace\n"); return 2; }
      head = 0;
      continue;
    }
    if (line[0] == '#') continue;
    if (sscanf(line, "%llu %x %x", &t, &reg, &val) != 3) continue;
    if ((long)t > frames) t = (unsigned long long)frames;
    run_to(24L * (long)t);
    if (pos >= end_pos) break;
    if (!wanted(reg)) continue;
    unsigned port = reg >= 0x100 ? 2 : 0;
    long start = pos;
    OPN2_Write(&chip, port, reg & 0xff);
    run_to(pos + 2);
    OPN2_Write(&chip, port + 1, val & 0xff);
    run_to(start + (gap > 4 ? gap : 4));
  }
  fclose(f);
  run_to(end_pos);
  int16_t *pcm = malloc((size_t)frames * 4);
  for (long n = 0; n < frames; n++) {
    double l = acc_l[n] * gain, r = acc_r[n] * gain;
    l = l > 32767 ? 32767 : (l < -32768 ? -32768 : l);
    r = r > 32767 ? 32767 : (r < -32768 ? -32768 : r);
    pcm[2 * n] = (int16_t)lrint(l);
    pcm[2 * n + 1] = (int16_t)lrint(r);
  }
  FILE *o = fopen(pcm_path, "wb");
  if (!o) return 2;
  fwrite(pcm, 4, (size_t)frames, o);
  fclose(o);
  return 0;
}
