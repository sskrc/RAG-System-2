// See opm_glue.h.
#include "opm_glue.h"

#include <stddef.h>

#include "opm_nuked.h"

#ifdef FM98_TEST_HOOKS
// The native tests' (never in the WASM): the frames the chip has been asked for, so that a trace of the writes has their time.
uint64_t opm_test_now;
#endif

static void *live;  // the chip that exists

void *YM2151Init(int index, int clock, int rate) {
  (void)index;
  if (live) return 0;
  // Nuked-OPM makes the chip's own rate and nothing else: 62500 Hz at 4 MHz
  if (clock != 4000000 || rate != NOPM_RATE) return 0;
  live = nopm_create();
  return live;
}

void YM2151Shutdown(void *chip) {
  if (!chip || chip != live) return;
  nopm_destroy(chip);
  live = 0;
}

// Nuked-OPM is reset when it is made
void YM2151ResetChip(void *chip) { (void)chip; }

void YM2151UpdateOne(void *chip, SAMP **buffers, int length) {
  if (chip != live || !chip || length <= 0) return;
#ifdef FM98_TEST_HOOKS
  opm_test_now += (uint64_t)length;
#endif
  nopm_render(chip, buffers[0], buffers[1], length);
}

void YM2151WriteReg(void *chip, int r, int v) {
  if (chip != live || !chip) return;
  nopm_write(chip, (unsigned)r & 0xff, (unsigned)v & 0xff);
}

int opm_take_peak(int ch, const int *regs) {
  if (ch < 0 || ch > 7 || !live || !regs) return 0;
  return nopm_channel_level(live, ch, regs);
}
