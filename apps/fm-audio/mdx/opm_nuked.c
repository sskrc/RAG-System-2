// See opm_nuked.h.
#include "opm_nuked.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "opm.h"

struct nopm {
  opm_t chip;
  int16_t left[NOPM_QUEUE];
  int16_t right[NOPM_QUEUE];
  unsigned head;   // next sample to give out
  unsigned count;  // samples in the queue
  unsigned dropped;
};

// One clock of fM / 2; every 32nd makes a stereo sample, which goes into the queue (or, with the queue full, nowhere).
static void clock_once(nopm *n) {
  int32_t out[2];
  OPM_Clock(&n->chip, out, 0, 0, 0);
  if (n->chip.cycles != 0) return;
  if (n->count >= NOPM_QUEUE) {
    n->dropped++;
    return;
  }
  const unsigned at = (n->head + n->count) % NOPM_QUEUE;
  int32_t l = out[0], r = out[1];
  n->left[at] = (int16_t)(l > 32767 ? 32767 : l < -32768 ? -32768 : l);
  n->right[at] = (int16_t)(r > 32767 ? 32767 : r < -32768 ? -32768 : r);
  n->count++;
}

nopm *nopm_create(void) {
  nopm *n = calloc(1, sizeof(*n));
  if (!n) return 0;
  OPM_Reset(&n->chip, opm_flags_none);
  return n;
}

void nopm_destroy(nopm *n) { free(n); }

void nopm_write(nopm *n, unsigned reg, unsigned val) {
  // an address write, then the data write, and the chip's busy time (32 clocks, then a clock to see it end)
  // (the chip takes the write signal on the clock after it and reads the data on the one after that: two clocks each)
  OPM_Write(&n->chip, 0, (uint8_t)reg);
  clock_once(n);
  clock_once(n);
  OPM_Write(&n->chip, 1, (uint8_t)val);
  clock_once(n);
  clock_once(n);
  // bounded: the chip clears its busy flag by itself after 32 clocks
  for (int i = 0; i < 40 && (OPM_Read(&n->chip, 1) & 0x80); i++) clock_once(n);
}

void nopm_render(nopm *n, int16_t *left, int16_t *right, int count) {
  for (int i = 0; i < count; i++) {
    if (n->count == 0) {
      // make the next sample: 32 clocks (the sample is queued by the clock that ends them)
      for (int c = 0; c < 32 && n->count == 0; c++) clock_once(n);
      if (n->count == 0) {  // cannot be: the cycle counter wraps every 32 clocks
        left[i] = right[i] = 0;
        continue;
      }
    }
    left[i] = n->left[n->head];
    right[i] = n->right[n->head];
    n->head = (n->head + 1) % NOPM_QUEUE;
    n->count--;
  }
}

unsigned nopm_queued(const nopm *n) { return n->count; }

int nopm_channel_level(const nopm *n, int ch, const int *regs) {
  // the slots that sound, by algorithm (bit s: slot s in the chip's register order M1 M2 C1 C2)
  static const uint8_t carriers[8] = {0x8, 0x8, 0x8, 0x8, 0xc, 0xe, 0xe, 0xf};
  if (ch < 0 || ch > 7) return 0;
  const unsigned mask = carriers[regs[0x20 + ch] & 7];
  double sum = 0;
  for (int s = 0; s < 4; s++) {
    if (!((mask >> s) & 1)) continue;
    const unsigned slot = (unsigned)ch + 8u * (unsigned)s;
    const unsigned level = n->chip.eg_level[slot];  // 10 bits of attenuation, 0 loudest, 0.09375 dB each
    if (level >= 0x3ff) continue;
    const unsigned tl = (unsigned)regs[0x60 + slot] & 0x7f;  // 0.75 dB each
    sum += pow(10.0, -(level * 0.09375 + tl * 0.75) / 20.0);
  }
  const double peak = sum * 8160.0;
  return (int)(peak > 32767.0 ? 32767.0 : peak);
}
