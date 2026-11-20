// The files of the register-log family, read: VGM and VGZ (gzip around a VGM), S98 (versions 1 and 3), GYM (raw and GYMX), DRO (versions
// 0.1/1.0 and 2.0). Each is a log of the writes a sound driver made to its chips, with the waits between them; this file turns each
// into the same stream of operations (a Cursor), so the player knows no format.
//
// A song file is another person's bytes. Everything here reads inside the buffer it was given, and the work is bounded by the size of
// the file (every operation takes at least one byte, and a wait that is longer than the song may be is cut) and by the numbers below.
// Song::load decides what the file is, reads its header and walks it once without making sound (the scan): a file that does not
// parse is refused there, and the length of the song and where its loop is are found there. The player then plays what the scan walked.
#ifndef FM_VGM_SONG_H
#define FM_VGM_SONG_H

#include <stddef.h>
#include <stdint.h>

namespace vgm {

enum {
  SAMPLE_RATE = 44100,
  SONG_MAX = 16 * 1024 * 1024,       // a file
  UNPACKED_MAX = 24 * 1024 * 1024,   // what a .vgz or a GYMX may unpack to
  BANK_MAX = 8 * 1024 * 1024,        // the YM2612's PCM data bank (data blocks of type 0)
  ROM_MAX = 16 * 1024 * 1024,        // one ADPCM memory image
  CHIPS_MAX = 16,
  BLOCKS_MAX = 256,                  // data blocks of the bank (VGM command 0x95 names one)
  S98_DEVICES_MAX = 64,   // the specification's limit
  LENGTH_MAX = 30 * 60 * SAMPLE_RATE,  // no song plays longer than this (frames); the scan stops there
  INSTANT_OPS_MAX = 1 << 20,         // operations with no wait between them: more is a song that does more work than its sound is worth
  TEXT_LINES = 16,                   // lines 0..15 of the text are the song's own (below); the labels of the voices follow, from 16
  TEXT_BYTES = 512,
  UNSUPPORTED_MAX = 24,
};

enum Format { FMT_NONE = 0, FMT_VGM, FMT_VGZ, FMT_S98, FMT_GYM, FMT_DRO };

// The chips that are played. The order is the order the page's voices are listed in.
enum ChipType {
  T_YM2612 = 0, T_YM2151, T_YM2413, T_YM2203, T_YM2608, T_YM2610, T_YM3812, T_YM3526, T_Y8950, T_YMF262, T_SN76489, T_AY8910,
  T_COUNT,
};

enum Pan { PAN_CENTER = 0, PAN_LEFT = 1, PAN_RIGHT = 2 };

struct ChipSpec {
  uint8_t type;
  uint8_t inst;     // 0 or 1: the second chip of a type (VGM's dual chip; DRO's dual OPL2)
  uint8_t pan;
  uint8_t variant;  // YM2610: 1 for the B; AY8910: the chip type byte of the VGM header
  uint32_t clock;
  uint16_t sn_feedback;  // SN76489 (VGM header 0x28 and 0x2A, 0x2B)
  uint8_t sn_width;
  uint8_t sn_flags;
};

// Text lines of the song (Song::text): what the page reads, in this order.
enum TextLine {
  TL_TITLE = 0, TL_AUTHOR, TL_GAME, TL_SYSTEM, TL_DATE, TL_CONVERTER, TL_NOTES, TL_FORMAT,
  TL_TITLE_JP, TL_GAME_JP, TL_SYSTEM_JP, TL_AUTHOR_JP,
  TL_CHIPS,        // "YM2612 7670454; SN76489 3579545": the chips that play
  TL_UNSUPPORTED,  // the names of the chips the file uses that do not play, separated by ';'
  TL_NOTES_FLAGS,  // what else is not played, tokens separated by ';' (below)
};

// Things in a file that are understood and not played (tokens of TL_NOTES_FLAGS, the bits of Song::skipped).
enum Skipped {
  SK_DAC_STREAM = 1,   // a DAC stream to a chip that is not the YM2612's DAC, or one the player cannot follow
  SK_COMPRESSED = 2,   // a compressed data block
  SK_RAM_WRITE = 4,    // a PCM RAM write
  SK_T6W28 = 8,        // the NeoGeo Pocket's PSG
  SK_CLOCK = 16,       // a chip whose clock is out of what is played
  SK_TRUNCATED = 32,   // the song is longer than the player plays, or the file ends in the middle of a command
  SK_TOO_MANY = 64,    // more chips than the player runs
};

enum OpKind : uint8_t { OP_WAIT = 0, OP_WRITE, OP_END, OP_BLOCK, OP_STREAM };

struct Op {
  uint8_t kind;
  uint8_t chip;   // OP_WRITE: the index in Song::chips
  uint8_t port;   // OP_WRITE: the port (0, or 1 for the second bank). SN76489: 1 is the Game Gear stereo register
  uint8_t sub;    // OP_BLOCK: the data block's type. OP_STREAM: the command (0x90..0x95)
  uint32_t reg;
  uint32_t val;
  uint32_t n;     // OP_WAIT: samples. OP_BLOCK: the length of the data
  uint32_t a[4];  // OP_BLOCK: a[0] = the offset of the data in the file. OP_STREAM: the parameters of the command
};

struct Block {
  uint32_t start;  // in the bank
  uint32_t len;
};

struct Song;

// Reads the operations of a song one by one. A Cursor is a few numbers: starting again is making a new one.
class Cursor {
 public:
  void start(const Song *song);
  // After the song's loop point (Song::loop).
  void jump_loop();
  Op next();
  // The place in the data of the next command, valid when boundary() (no operation of a command that gave more than one is pending).
  size_t pos() const { return pos_; }
  bool boundary() const { return npend_ == 0; }
  uint32_t frames() const { return frames_; }  // GYM: the frames waited
  bool bad() const { return bad_; }
  uint32_t flags() const { return flags_; }  // Skipped bits the cursor met

 private:
  Op next_vgm();
  Op next_s98();
  Op next_gym();
  uint32_t gym_count_dac() const;
  Op next_dro();
  uint32_t ticks_to_samples(uint32_t ticks);
  void push(const Op &op);

  const Song *s_ = nullptr;
  size_t pos_ = 0;
  Op pend_[3];
  uint8_t npend_ = 0;
  bool bad_ = false;
  bool ended_ = false;
  uint32_t dac_pos_ = 0;   // VGM: the read position in the bank
  uint64_t rem_ = 0;       // S98 and DRO: the fraction of a sample a wait left
  uint32_t frames_ = 0;
  uint32_t gym_spent_ = 0;    // GYM: the samples already waited in this frame
  uint32_t gym_dac_ = 0;      // GYM: the DAC writes still to come in this frame, and the gap between them
  uint32_t gym_gap_ = 0;
  uint32_t flags_ = 0;
  uint8_t dro_sel_ = 0;    // DRO: the chip (or the bank) the next register is written to
};

struct Song {
  Format fmt = FMT_NONE;
  uint32_t version = 0;  // VGM: the BCD version of the header; S98: 1 or 3; DRO: 1 or 2 (the major version)
  uint8_t *data = nullptr;
  size_t len = 0;
  size_t start = 0;  // the stream is [start, end)
  size_t end = 0;
  size_t loop = 0;   // where the stream comes back to (an absolute offset), or 0
  ChipSpec chips[CHIPS_MAX];
  int nchips = 0;
  int8_t chip_of[T_COUNT][2];  // VGM and DRO: the index in chips for a type and instance, or -1
  int8_t s98_dev[S98_DEVICES_MAX];  // S98: the index in chips for a device, or -1
  int s98_ndev = 0;
  uint32_t s98_num = 10, s98_den = 1000;  // the timer: seconds per tick = num/den
  // DRO
  uint8_t dro_hw = 0;       // v1: 0 OPL2, 1 OPL3, 2 dual OPL2. Rewritten to the v2 numbering at load: 0 OPL2, 1 dual OPL2, 2 OPL3
  uint8_t dro_short = 0, dro_long = 0;
  uint8_t dro_codemap[128];
  uint8_t dro_codemap_len = 0;
  // GYM
  uint32_t gym_loop_frames = 0;
  // VGM
  int8_t loop_base = 0;
  uint8_t loop_modifier = 0;
  int8_t volume_modifier = 0;
  // the bank of PCM (type 0 blocks) and the ADPCM memories (type 0x82 ADPCM-A of the YM2610; 0x83, 0x81 and 0x88: the delta-T memory)
  uint8_t *bank = nullptr;
  uint32_t bank_len = 0;
  Block blocks[BLOCKS_MAX];
  int nblocks = 0;
  uint8_t *rom_a = nullptr;
  uint32_t rom_a_len = 0;
  uint8_t *rom_b = nullptr;
  uint32_t rom_b_len = 0;
  uint32_t bank_cap = 0, rom_a_cap = 0, rom_b_cap = 0;  // what is allocated (the lengths above are what the song declared)
  // the YM2608's rhythm samples (ADPCM-A): an image the wrapper gives, not the song's
  const uint8_t *rhythm_rom = nullptr;
  uint32_t rhythm_len = 0;
  // what the scan found
  uint32_t total_frames = 0;  // to the first end of the stream
  uint32_t loop_frame = 0;    // where the loop point is, when has_loop
  uint32_t loop_frames = 0;   // the length of the loop
  bool has_loop = false;
  uint32_t skipped = 0;
  char unsupported[UNSUPPORTED_MAX][24];
  uint32_t unsupported_clock[UNSUPPORTED_MAX];
  int nunsupported = 0;
  uint8_t text[TEXT_LINES][TEXT_BYTES];
  uint16_t text_len[TEXT_LINES];

  ~Song() { clear(); }
  void clear();
  // Returns 0, or one of the codes of the wrapper (negative: ERR_SIZE, ERR_FORMAT, ERR_NOMEM, ERR_UNSUPPORTED, ERR_STALLED).
  int load(const uint8_t *file, size_t n);

 private:
  int load_vgm();
  int load_s98();
  int load_gym(bool gymx);
  int load_dro();
  int scan();
  int add_chip(int type, int inst, uint32_t clock, int pan);
  void note_unsupported(const char *name, uint32_t clock);
  void set_text(int line, const uint8_t *bytes, size_t n);
  void set_text_cstr(int line, const char *text);
  void gd3(size_t off);
  void s98_tags(size_t off);
  int apply_block(const Op &op);
  uint8_t *grow(uint8_t **buf, uint32_t *cap, uint32_t want, uint32_t limit);
  friend class Cursor;
};

const char *chip_name(int type);
// The native rate a chip makes at this clock, as far as the player's budget is concerned (the chips make it themselves; this is what the clock
// is checked with before a chip is made), or 0 for a clock that is not played.
uint32_t chip_rate(int type, uint32_t clock);

// The wrapper's codes (apps/fm-audio/common/fm98_common.h).
enum { OK = 0, ERR_STATE = -1, ERR_SIZE = -2, ERR_FORMAT = -3, ERR_NOMEM = -4, ERR_ARG = -5, ERR_UNSUPPORTED = -6, ERR_STALLED = -7 };

}  // namespace vgm

#endif
