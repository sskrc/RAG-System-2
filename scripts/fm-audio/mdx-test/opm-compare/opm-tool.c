// Renders one trace of YM2151 register writes through Nuked-OPM (cycle accurate), behind apps/fm-audio/mdx/opm_nuked.c (the write takes the
// chip's time), at 62500 Hz (the chip's own rate at 4 MHz). Built with -DOPM_TOOL_WITH_MAME (native/build.sh opm-compare) it also takes
//   mame   the YM2151 emulator mdxmini carries (src/ym2151.c, the MAME core of 2002), read from the pinned tarball's tree in a cache:
//          a measurement only. The engine does not use it, and nothing of it is in the repository or in a bundle.
// The trace is records of 6 bytes: u32 sample time (little endian), register, value. Output: stereo int16 raw.
//   opm-tool CORE trace.bin SAMPLES out.raw
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#ifdef OPM_TOOL_WITH_MAME
#include "ym2151.h"
#endif
#include "opm_nuked.h"

int main(int argc, char **argv) {
  if (argc != 5) return 2;
  const int nuked = strcmp(argv[1], "nuked") == 0;
#ifdef OPM_TOOL_WITH_MAME
  if (!nuked && strcmp(argv[1], "mame")) return 2;
#else
  if (!nuked) return 2;
#endif
  FILE *tf = fopen(argv[2], "rb");
  if (!tf) return 1;
  const long samples = atol(argv[3]);
  FILE *out = fopen(argv[4], "wb");
  void *mame = 0;
  (void)mame;
  nopm *nk = 0;
  if (nuked) nk = nopm_create();
#ifdef OPM_TOOL_WITH_MAME
  else { mame = YM2151Init(1, 4000000, 62500); YM2151ResetChip(mame); }
#endif
  static int16_t l[4096], r[4096], inter[8192];
#ifdef OPM_TOOL_WITH_MAME
  SAMP *bufs[2] = {l, r};
#endif
  long now = 0;
  unsigned char rec[6];
  int have = fread(rec, 1, 6, tf) == 6;
  while (now < samples) {
    long next = samples;
    if (have) { uint32_t t; memcpy(&t, rec, 4); if ((long)t < next) next = t; }
    while (now < next) {
      int n = next - now > 4096 ? 4096 : (int)(next - now);
      if (nuked) nopm_render(nk, l, r, n);
#ifdef OPM_TOOL_WITH_MAME
      else YM2151UpdateOne(mame, bufs, n);
#endif
      for (int i = 0; i < n; i++) { inter[2*i] = l[i]; inter[2*i+1] = r[i]; }
      fwrite(inter, 4, n, out);
      now += n;
    }
    while (have) {
      uint32_t t; memcpy(&t, rec, 4);
      if ((long)t > now) break;
      if (nuked) nopm_write(nk, rec[4], rec[5]);
#ifdef OPM_TOOL_WITH_MAME
      else YM2151WriteReg(mame, rec[4], rec[5]);
#endif
      have = fread(rec, 1, 6, tf) == 6;
    }
  }
  fclose(out);
  return 0;
}
