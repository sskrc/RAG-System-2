// Nuked-OPM (LGPL-2.1-or-later, cycle accurate YM2151) behind the calls mdxmini's driver makes of a YM2151 (opm_glue.c: YM2151Init,
// YM2151WriteReg, YM2151UpdateOne ...): a register write takes the chip's time (the chip is busy for 32 clocks after a data
// write, as it is on the X68000's bus), and the sound made while it passes is kept in a queue that the next UpdateOne
// calls take first (fm-music-viewer-f6-2026-11-15.md "OPM のコア").
#ifndef FM_AUDIO_OPM_NUKED_H
#define FM_AUDIO_OPM_NUKED_H

#include <stdint.h>

// The chip's own sample rate at 4 MHz (fM / 64): Nuked-OPM makes one stereo sample per 32 clocks of fM / 2 and nothing else.
#define NOPM_RATE 62500
// Samples the queue holds: a song that writes the chip faster than it sounds (hostile) has its sound dropped beyond this,
// the chip's time going on (nothing grows).
#define NOPM_QUEUE 16384

typedef struct nopm nopm;

nopm *nopm_create(void);   // null: no memory
void nopm_destroy(nopm *chip);
void nopm_write(nopm *chip, unsigned reg, unsigned val);
// `count` stereo samples into left[] and right[] (the queue first, then the chip).
void nopm_render(nopm *chip, int16_t *left, int16_t *right, int count);
// What the queue holds (for the state words).
unsigned nopm_queued(const nopm *chip);
// An estimate of the peak of channel `ch` now, in the units of the chip's output (a single carrier at full level is 8160): the
// carriers of its algorithm, each at the envelope's level and its total level (`regs`: the 256 registers the driver last wrote).
// The chip makes only the mix, so this is the level the envelopes allow and not what was heard; 0 for a channel that is off.
int nopm_channel_level(const nopm *chip, int ch, const int *regs);

#endif
