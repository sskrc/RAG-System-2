// The ymfm side of the PMD engine and the FMP engine, as a C API (fm-music-viewer-f2e3-2026-11-15.md).
//
// 98fmplayer's driver (C: fmdriver.h cannot be included from C++) talks to the chip by four function
// pointers; ymfm (C++) is a chip that wants a host. This is the host, written for this engine: it runs one
// ymfm::ym2608 in the same frames libopna makes (7987200 / 144 = 55466.67 Hz, one frame per FM sample), keeps the
// time a driver's writes take, runs the two timers and calls the driver's interrupt, and gives back
// what the page reads (levels, the registers). wrapper.c calls it; nothing here includes the driver.
//
// There is one chip. A load resets it (ymfmh_reset). Nothing here allocates after the module has started: the
// chip, its FIFO of PCM and the raw SSG samples are static, so a call cannot fail for want of memory.
//
// Time. The unit is one output sample of ymfm at its highest fidelity: 8 master clocks, 18 to an FM frame (an
// FM frame is where the chip makes one FM sample). Every write the driver makes takes YMFMH_WRITE_GAP of
// them (24: 192 clocks = ymfm's own busy time of a register write), and the chip runs through them: the
// real chip is busy after a write and the driver waits. Without it a key-off, a new frequency and a key-on written in
// one instant are one key-on that never stopped to ymfm, and the next note does not sound. The writes of the
// driver's setup and of a PPC file are made without time (ymfmh_set_untimed): they are some 600 and some
// 260,000, and the song would start 15 ms late (832 frames) or seconds late.
#ifndef FM98_YMFM_HOST_H
#define FM98_YMFM_HOST_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
  YMFMH_RAM_SIZE = 1 << 18,      // the ADPCM-B RAM: 256 KiB, owned by the caller
  YMFMH_ROM_SIZE = 8192,         // the rhythm ROM image (ADPCM-A)
  YMFMH_FIFO_FRAMES = 1 << 16,   // frames of PCM the host may be ahead of its caller (a power of two)
  YMFMH_UNITS_PER_FRAME = 18,
  YMFMH_WRITE_GAP = 24,
  YMFMH_SSG_LAG = 32,            // with ymfm's own SSG: frames the PCM is behind the chip (the SSG filter looks ahead)
  YMFMH_REGS = 0x200,
  // the meters, in the order of ymfmh_level: FM1..6, SSG1..3 (ymfm's SSG only), ADPCM-B, the six drums
  YMFMH_LEVELS = 16,
};

enum { YMFMH_SSG_HOOK = 0, YMFMH_SSG_YMFM = 1 };

struct ymfmh_hooks {
  void *user;
  // The driver's interrupt (a timer ran out). The driver writes registers from inside it; each write takes time.
  void (*interrupt)(void *user);
  // Adds what the host does not make itself to `frames` frames of stereo int16 at `buf`: the PPZ8 and, with
  // YMFMH_SSG_HOOK, the SSG. Called for stretches of frames, in order, each frame once.
  void (*mix_ext)(void *user, int16_t *buf, unsigned frames);
  // The SSG's register writes, when the SSG is not ymfm's (YMFMH_SSG_HOOK).
  void (*ssg_write)(void *user, unsigned reg, unsigned val);
  // For tests: every register write that reaches the chip, with the time (in units) it was made at.
  void (*trace)(void *user, uint64_t unit, unsigned reg, unsigned val);
};

// Starts again from power on. ram: YMFMH_RAM_SIZE bytes (the ADPCM-B memory). rom: YMFMH_ROM_SIZE bytes or 0 (no
// ROM: the rhythm is silent). ssg: YMFMH_SSG_HOOK or YMFMH_SSG_YMFM. ssg_mix_q16: the level of ymfm's SSG (0x10000
// is the gain 0.2, the level libopna's SSG has). mask: the channels to silence (LIBOPNA_CHAN_*).
void ymfmh_reset(const struct ymfmh_hooks *hooks, uint8_t *ram, const uint8_t *rom, unsigned ssg, uint32_t ssg_mix_q16,
                 unsigned mask);
void ymfmh_set_rom(const uint8_t *rom);
void ymfmh_set_mask(unsigned mask);
void ymfmh_set_ssg_mix(uint32_t q16);
void ymfmh_set_untimed(int untimed);

// What the driver does to the chip (a register number below 0x200: the second bank is 0x100 up).
void ymfmh_write(unsigned reg, unsigned val);
unsigned ymfmh_read(unsigned reg);
// The status register (bit 0 timer A, bit 1 timer B, bit 7 busy); hi: the extended one.
unsigned ymfmh_status(int hi);

// Makes `frames` frames (at most YMFMH_FIFO_FRAMES / 4) of stereo int16 into out, or throws them away when out is 0.
// Returns 0, or -1 when the song asked for more time than the host holds (the driver did so many writes between
// two frames that its sound is further ahead than the FIFO): the song is cut, the host does nothing more until reset.
int ymfmh_render(int16_t *out, unsigned frames);

// What the page reads.
unsigned ymfmh_level(unsigned which);          // the peak since the last read (as libopna's leveldata)
unsigned ymfmh_drums_playing(void);            // bit d: drum d plays
const uint8_t *ymfmh_regs(void);               // YMFMH_REGS bytes: the last value written to each register
unsigned ymfmh_ssg_reg(unsigned reg);          // 0..15
unsigned ymfmh_fm_channels(void);              // 3 or 6: what 0x29 bit 7 lets the chip output
uint64_t ymfmh_units(void);                    // the time of the chip, in units

#ifdef __cplusplus
}
#endif

#endif
