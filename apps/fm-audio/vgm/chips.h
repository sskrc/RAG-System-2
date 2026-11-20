// The chips of the register-log engine. Each is made from a ChipSpec and takes the writes a log makes (`write(port, reg, val)`); `render1` makes one
// frame of the output (44100 Hz, stereo) and adds it to what is there. The FM chips are ymfm's (BSD-3-Clause); the two PSGs, the SN76489 and
// the AY-3-8910, are written here (the engine does not use a PSG of a third party: see apps/fm-audio/engines.json, "vgm").
//
// What the screen shows of a voice is read from the registers the log wrote (the chips are ymfm's, whose channels cannot be measured one by
// one): the key (exact), the note (from the frequency registers and the clock) and a level (from the key and the registers of the volume:
// the carriers' total level for FM). The level is not a measurement of the sound.
#ifndef FM_VGM_CHIPS_H
#define FM_VGM_CHIPS_H

#include <stdint.h>

#include "song.h"

namespace vgm {

enum { VOICES_PER_CHIP_MAX = 24 };

struct VoiceInfo {
  bool key;      // sounding by the registers
  bool no_key;   // a voice that has no note (noise, a sample)
  int note;      // semitones from C0, or -1
  int level;     // 0..32768
  int tone;      // an instrument number (the YM2413's), or -1
};

class ChipBase {
 public:
  virtual ~ChipBase() {}
  uint8_t type = 0;
  uint8_t inst = 0;
  uint8_t pan = PAN_CENTER;
  uint32_t clock = 0;
  uint32_t silenced = 0;  // the voices that do not sound (bit i for voice i of this chip)

  virtual void write(unsigned port, unsigned reg, unsigned val) = 0;
  // Adds one frame (44100 Hz) of this chip's sound to l and r.
  virtual void render1(int32_t *l, int32_t *r) = 0;
  virtual int voice_count() const = 0;
  virtual void voice(int i, VoiceInfo *info) const = 0;
  // The name of a voice ("FM1", "SSG2", "Tone 1"): ASCII, at most 15 bytes and a zero.
  virtual void voice_name(int i, char *out) const = 0;
  virtual void set_silenced(uint32_t mask) = 0;
  // Time has passed (frames at 44100): what is a pulse (a drum, a sample) dies down.
  virtual void decay(uint32_t frames) { (void)frames; }
};

// `song` outlives the chip (its ADPCM memories are read by the chip). Null when the chip cannot be made.
ChipBase *make_chip(const ChipSpec &spec, const Song &song);

}  // namespace vgm

#endif
