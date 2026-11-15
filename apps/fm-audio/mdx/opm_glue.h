// The YM2151 behind mdxmini's driver: Nuked-OPM (opm_nuked.c), under the names the driver calls its YM2151 by (YM2151Init, YM2151WriteReg,
// YM2151UpdateOne ...). mdxmini carries a YM2151 emulator of its own (src/ym2151.c, ported from MAME in 2002); this engine does not use it,
// does not build it and does not read its header: the files of mdxmini that used to include ym2151.h include this instead
// (patches/mdxmini-safety.patch), and these few lines are what they took from it (fm-music-viewer-f6-2026-11-15.md "OPM の核").
#ifndef FM_AUDIO_OPM_GLUE_H
#define FM_AUDIO_OPM_GLUE_H

#include <stdint.h>

/* a sample of the chip's output: 16 bits, signed */
typedef int16_t SAMP;

/* `clock` must be 4 MHz and `rate` 62500 (the chip's own rate at that clock: Nuked-OPM makes nothing else); else null. One chip at a time. */
void *YM2151Init(int index, int clock, int rate);
void YM2151Shutdown(void *chip);
void YM2151ResetChip(void *chip);
/* `length` frames into buffers[0] (left) and buffers[1] (right) */
void YM2151UpdateOne(void *chip, SAMP **buffers, int length);
void YM2151WriteReg(void *chip, int r, int v);

/* The loudest output of FM channel `ch` since the last call, in the units of the chip's output, and clears it. Nuked-OPM makes only the mix,
   so this is an estimate from the channel's carriers' envelopes and total levels (`register_map`: the 256 registers the driver last wrote). */
int opm_take_peak(int ch, const int *register_map);

#endif
