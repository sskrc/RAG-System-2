// The FMP engine's wrapper: 98fmplayer's FMP driver (BSD-2-Clause) and a chip behind a small C API for WebAssembly
// (fm-music-viewer-f3-2026-11-15.md has the decisions; the contract is the PMD engine's, fm-music-viewer-f2a-2026-11-14.md,
// with fm98_fmp_* where that has fm98_pmd_*). The chip is libopna (98fmplayer's, in this file) or ymfm (common/ymfm_host.cpp):
// fm98_fmp_set_core chooses, before a song is loaded (fm-music-viewer-f2e3-2026-11-15.md).
//
// FMP is the driver of FMP (Guu) and of its forerunner PLAY6 (.opi .ovi .ozi .m26 .m86). 98fmplayer reads its songs by the
// header: "FMC" and a version (the three formats of FMP 2, 4 and 6 and up) or "ELF" (PLAY6). The sound is the same chip as
// PMD's, a YM2608 (FM x6 with the three extra parts of FM3, SSG x3, the rhythm, ADPCM) and the PPZ8 (PDZF), and the state
// is laid out the same way as the PMD engine's (common/fm98_common.h), so that the page reads both with one reader.
//
// What is here: one song at a time (the state is static), loaded from bytes the page puts into this module's memory; PCM made
// on request (stereo, 16 bit, 55467 Hz); the state of the driver and the chip as a flat array of 32-bit words; the length of
// the song, measured without making sound; the files a song names (a PVI of ADPCM and a PVI/PZI of the PPZ8), taken after the
// song; the rhythm ROM, which is not here: it is given from outside (set_rhythm_rom), and with none the rhythm is silent.
//
// What is not here: the screen (98fmplayer's fmdsp/ is not built), the PMD driver (the PMD engine), the platform code.
//
// The bytes of a song are not to be trusted. The song is copied into a buffer of a fixed size (64 KiB and a zero tail) that
// every 16-bit address of the driver falls into, so that a wrong offset reads zeros, never other memory (the driver writes into
// the song too: the counters of its loops); every pointer the page hands in must lie in a buffer this module gave out
// (fm98_alloc); every call that makes PCM or measures a song has a bound; a song that never ends a command (the driver follows
// jumps) is cut by the command budget of the patch (patches/98fmplayer-fmp-safety.patch).
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "common/fmplayer_common.h"
#include "common/fmplayer_drumrom.h"
#include "fm98_common.h"
#include "fmdriver/fmdriver.h"
#include "fmdriver/fmdriver_common.h"
#include "fmdriver/fmdriver_fmp.h"
#include "fmdriver/ppz8.h"
#include "libopna/opna.h"
#include "libopna/opnatimer.h"
#include "tonedata/tonedata.h"
#include "ymfm_host.h"

enum {
  // An FMP file: the driver keeps offsets in 16 bits (datalen is a uint16_t).
  FM98_SONG_MAX = 0xffff,
  // The song buffer: every 16-bit offset and the few bytes a command reads after it.
  FM98_SONG_BUF = 0x10000 + 0x200,
  // The ADPCM bank (a PVI file): the header (0x210) and the ADPCM RAM of 256 KiB (fmp_adpcm_load refuses more).
  FM98_PVI_MAX = 0x210 + (1 << 18),
  FM98_PVI_MIN = 0x210,
  // PVI/PZI of the PPZ8: the largest bank taken (a decoded sample is 2 bytes per nibble or byte).
  FM98_BANK_MAX = 4 * 1024 * 1024,
  FM98_RHYTHM_ROM_SIZE = OPNA_ROM_SIZE,
  // A call makes at most this much sound: a call is a stretch of time the page cannot do anything in.
  FM98_RENDER_MAX_FRAMES = 16384,
  FM98_SKIP_MAX_FRAMES = FM98_SAMPLE_RATE * 5,
  // The work a song may do, in asks for a command byte of the song (fmp_cmdload_total of the patch): a base, and an amount for
  // each frame made since the load, checked every FM98_WORK_CHUNK frames (so that many short calls do not get round it).
  // FMP's song sets its own timer B, as fast as a tick every 16 frames (the PMD driver never goes below 96): a tick that
  // runs a command for each of the 14 parts is some 40 asks, 2.5 a frame, at the worst a song can mean; the allowance is 8 a frame.
  // The patch caps a tick at 2048 (128 a frame at the fastest timer); an ask that writes the chip costs about 0.12 us, so a song
  // that spends the whole cap each tick runs in about a quarter of the time of its sound. The allowance is the second line: it
  // ends a song that keeps the cap up for good (8 a frame is a twentieth of the time of the sound).
  FM98_WORK_BASE = 32768,
  FM98_WORK_PER_FRAME = 8,
  FM98_WORK_CHUNK = 1024,
  // A measure may ask for this much in all.
  FM98_MEASURE_WORK_MAX = 256 * 1024,
  FM98_MEASURE_MAX_TICKS = 0xfffff,
  // FMP has three lines of comment: the title lines. They are at most this long (the driver's buffer).
  FM98_COMMENT_LINES = 3,
  FM98_TONE_BYTES = 25,
  FM98_SSG_TONE_BYTES = 6,
  FM98_TONES_MAX = 256,
};

// The ymfm host reads its outside memory (the ADPCM-B RAM, the rhythm ROM image) by these sizes: they are the sizes of the buffers it is given.
_Static_assert(YMFMH_RAM_SIZE == OPNA_ADPCM_RAM_SIZE, "the host's ADPCM-B RAM is g.adpcm_ram");
_Static_assert(YMFMH_ROM_SIZE == OPNA_ROM_SIZE, "the host's rhythm ROM is rhythm_rom");

static struct {
  bool loaded;
  uint64_t frames;  // PCM made since the load
  struct opna opna;
  struct opna_timer timer;
  struct ppz8 ppz8;
  struct fmdriver_work work;
  struct driver_fmp fmp;
  uint8_t song_orig[FM98_SONG_BUF];
  uint8_t song[FM98_SONG_BUF];
  uint32_t song_len;
  uint8_t adpcm_ram[OPNA_ADPCM_RAM_SIZE];
  int16_t *ppz_decode;  // the PPZ8's bank 0 (FMP uses the one)
  uint8_t pcm_status[FMDRIVER_PCMCOUNT];
  bool stalled;
  uint32_t work_start;  // fmp_cmdload_total when the song was loaded
  uint32_t tone_count;  // the FM tones the file holds (worked out at the load)
  uint32_t ssg_tone_count;
  unsigned chip;        // the core this song plays on (CHIP_*, from opt_chip at the load)
  unsigned ssg;         // and its SSG (SSG_*)
  int16_t scratch[2 * FM98_WORK_CHUNK];
} g;

// The patch of 98fmplayer counts the asks for a command byte (patches/98fmplayer-fmp-safety.patch).
extern uint32_t fmp_cmdload_total;

// The chip cores. With CHIP_YMFM the FM part, the ADPCM and the rhythm are ymfm's (ymfm_host.cpp: LFO, SSG-EG,
// the real attack and decay, FM3 extended); the SSG is libopna's (the level and the table of the PC-9801-86: the
// default, "hybrid") or ymfm's. With CHIP_LIBOPNA everything is libopna's (the reference port's bytes). Chosen
// before a load (fm98_fmp_set_core), kept while the song plays.
enum { CHIP_LIBOPNA = 0, CHIP_YMFM = 1, SSG_LIBOPNA = 0, SSG_YMFM = 1 };
static unsigned opt_chip = CHIP_YMFM;
static unsigned opt_ssg = SSG_LIBOPNA;

// What outlives a song: the mask (mute) and the sound options.
static unsigned mask_opna;
static unsigned mask_ppz8;
// SSG: false makes it as the YM2608 does (a 249600 Hz source and a sinc filter, at the level of the
// PC-9801-86: mix 0x10000 = 0 dB); true is the averaging of the YMF288. Both are 98fmplayer's.
static bool opt_ssg_ymf288 = false;
static uint32_t opt_ssg_mix = 0x10000;
static bool opt_fm_hires_sin;
static bool opt_fm_hires_env;
static int opt_ppz8_interp = PPZ8_INTERP_SINC;

// The rhythm ROM given from outside. Without one, the six drums have no data: silent.
static uint8_t rhythm_rom[FM98_RHYTHM_ROM_SIZE];
static bool rhythm_rom_set;

// The measure (fm98_fmp_measure) works on a copy of the song and the driver.
static struct {
  struct driver_fmp fmp;
  struct fmdriver_work work;
  uint8_t song[FM98_SONG_BUF];
  uint32_t timerb;
  uint32_t max_ticks;
  uint32_t loops;
  uint64_t frames;
  uint32_t last_cnt;
  uint32_t loop_frames;
  uint32_t work_start;
  bool loop_seen;
  int result;  // -1 running, 0 reached the loops, 1 song ended, 2 budget
} m;

// ---------------------------------------------------------------- the ymfm chip behind the driver's four pointers

static void ymfm_writereg(struct fmdriver_work *w, unsigned addr, unsigned data) {
  (void)w;
  ymfmh_write(addr, data);
}

static unsigned ymfm_readreg(struct fmdriver_work *w, unsigned addr) {
  (void)w;
  return ymfmh_read(addr);
}

static uint8_t ymfm_status(struct fmdriver_work *w, bool a1) {
  (void)w;
  const unsigned status = ymfmh_status(a1);
  return (uint8_t)(a1 ? status : (status & 0x83));
}

// The timer ran out: the driver's interrupt (its writes take time, ymfm_host.h).
static void ymfm_interrupt(void *user) {
  (void)user;
  g.work.driver_opna_interrupt(&g.work);
}

// What the host does not make: the PPZ8 (a software mixer, the same one for both chips) and, when the SSG is
// libopna's, the SSG. Both add to frames the host made.
static void ymfm_mix(void *user, int16_t *buf, unsigned frames) {
  (void)user;
  if (g.ssg == SSG_LIBOPNA) opna_ssg_mix_55466(&g.opna.ssg, &g.opna.resampler, buf, (int)frames, 0, 0);
  ppz8_mix(&g.ppz8, buf, frames);
}

static void ymfm_ssg_write(void *user, unsigned reg, unsigned val) {
  (void)user;
  opna_ssg_writereg(&g.opna.ssg, reg, val);
}

#ifdef FM98_TEST_HOOKS
// The native tests' (scripts/fm-audio/fmp-test/native; never in the WASM): every register write that reaches the ymfm chip.
void (*fm98_test_trace)(uint64_t unit, unsigned reg, unsigned val);
static void ymfm_trace(void *user, uint64_t unit, unsigned reg, unsigned val) {
  (void)user;
  if (fm98_test_trace) fm98_test_trace(unit, reg, val);
}
#define YMFM_TRACE_HOOK ymfm_trace
#else
#define YMFM_TRACE_HOOK 0
#endif

static const struct ymfmh_hooks ymfm_hooks = {0, ymfm_interrupt, ymfm_mix, ymfm_ssg_write, YMFM_TRACE_HOOK};

// ---------------------------------------------------------------- about the module

API uint32_t fm98_version(void) { return FM98_API_VERSION; }
API uint32_t fm98_sample_rate(void) { return FM98_SAMPLE_RATE; }

// Numbers the page needs to read the state, and the limits it should keep. The same indexes as the PMD engine's;
// 13 is the largest file of the ADPCM slot (a PVI), which is what the PMD engine's PPC is.
API uint32_t fm98_layout(uint32_t which) {
  switch (which) {
  case 0: return STATE_WORDS;
  case 1: return HEADER_WORDS;
  case 2: return TRACK_OFF;
  case 3: return TRACK_STRIDE;
  case 4: return TRACK_WORDS_N;
  case 5: return DRUM_OFF;
  case 6: return DRUM_STRIDE;
  case 7: return SSG_OFF;
  case 8: return SSG_STRIDE;
  case 9: return TONE_OFF;
  case 10: return TONE_WORDS;
  case 11: return TONE_COUNT;
  case 12: return FM98_SONG_MAX;
  case 13: return FM98_PVI_MAX;
  case 14: return FM98_BANK_MAX;
  case 15: return FM98_RENDER_MAX_FRAMES;
  case 16: return FM98_SKIP_MAX_FRAMES;
  case 17: return FM98_RHYTHM_ROM_SIZE;
  case 18: return FM98_POOL_BUFFER_MAX;
  case 19: return FM98_MEASURE_MAX_TICKS;
  default: return 0;
  }
}

// ---------------------------------------------------------------- the drum ROM

bool fmplayer_drum_rom_load(struct opna_drum *drum) {
  if (!rhythm_rom_set) return false;
  opna_drum_set_rom(drum, rhythm_rom);
  return true;
}

// len 8192: the YM2608's rhythm ROM, in the order MAME's ym2608_adpcm_rom.bin has (OPNA_ROM_*_START of libopna/opnadrum.h).
// len 0 (with any pointer in the pool, or 0): take the ROM away. The page gives either the ROM image we ship
// (apps/fm-audio/rhythm, CC0) or a ROM the user put next to the song; the module does not tell them apart. A ROM of one
// byte value all through is refused (a wrong file does not replace the rhythm sound we ship: fm98_rom_is_blank). Taking the
// ROM away drops the 8192 bytes and the decoded drums, so that nothing of it is left to sound.
API int fm98_set_rhythm_rom(const uint8_t *rom, uint32_t len) {
  if (!len) {
    rhythm_rom_set = false;
    memset(rhythm_rom, 0, sizeof(rhythm_rom));
    if (g.loaded && g.chip == CHIP_YMFM) ymfmh_set_rom(0);
    if (g.loaded) {
      for (int d = 0; d < DRUM_COUNT; d++) {
        g.opna.drum.drums[d].data = 0;
        g.opna.drum.drums[d].playing = false;
        g.opna.drum.drums[d].index = 0;
        g.opna.drum.drums[d].len = 0;
      }
    }
    return FM98_OK;
  }
  if (len != FM98_RHYTHM_ROM_SIZE) return FM98_ERR_SIZE;
  if (!fm98_in_pool(rom, len)) return FM98_ERR_ARG;
  if (fm98_rom_is_blank(rom, len)) return FM98_ERR_FORMAT;
  memcpy(rhythm_rom, rom, len);
  rhythm_rom_set = true;
  if (g.loaded) opna_drum_set_rom(&g.opna.drum, rhythm_rom);
  if (g.loaded && g.chip == CHIP_YMFM) ymfmh_set_rom(rhythm_rom);
  return FM98_OK;
}

API uint32_t fm98_has_rhythm_rom(void) { return rhythm_rom_set; }

// ---------------------------------------------------------------- loading

static void free_banks(void) {
  free(g.ppz_decode);
  g.ppz_decode = 0;
}

API void fm98_fmp_unload(void) {
  free_banks();
  memset(&g, 0, sizeof(g));
}

// A file is named when its name has a character that is not a space; slot 0 is the PVI of the ADPCM, slot 1 the PPZ8's.
static void refresh_pcm_status(void) {
  for (int i = 0; i < FMDRIVER_PCMCOUNT; i++) {
    const char *name = g.work.pcmname[i];
    bool named = false;
    for (int c = 0; c < 8; c++) {
      if (name[c] && name[c] != ' ') named = true;
    }
    if (!named) {
      g.pcm_status[i] = PCM_NONE;
    } else if (g.pcm_status[i] != PCM_LOADED && g.pcm_status[i] != PCM_BAD) {
      g.pcm_status[i] = PCM_NEEDED;
    }
  }
}

static void apply_options(void) {
  opna_ssg_set_mix(&g.opna.ssg, opt_ssg_mix);
  opna_ssg_set_ymf288(&g.opna.ssg, &g.opna.resampler, opt_ssg_ymf288);
  opna_fm_set_hires_sin(&g.opna.fm, opt_fm_hires_sin);
  opna_fm_set_hires_env(&g.opna.fm, opt_fm_hires_env);
  ppz8_set_interpolation(&g.ppz8, (enum ppz8_interp)opt_ppz8_interp);
  // ymfm's SSG takes the level (0x10000 is the gain that makes it as loud as libopna's); the rest is libopna's alone.
  if (g.chip == CHIP_YMFM) ymfmh_set_ssg_mix(opt_ssg_mix);
}

// Which cores make the sound of the songs loaded after this call: chip 0 libopna (98fmplayer's own chip: the bytes of the
// reference port), 1 ymfm; ssg 0 libopna's SSG, 1 ymfm's (ymfm only). The default is ymfm with libopna's SSG. Not while a
// song is loaded (a song does not change its chip half way): unload first.
API int fm98_fmp_set_core(uint32_t chip, uint32_t ssg) {
  if (g.loaded) return FM98_ERR_STATE;
  if (chip > CHIP_YMFM || ssg > SSG_YMFM || (chip == CHIP_LIBOPNA && ssg != SSG_LIBOPNA)) return FM98_ERR_ARG;
  opt_chip = chip;
  opt_ssg = ssg;
  return FM98_OK;
}

// What is set: which 0 the chip, 1 the SSG (the numbers of fm98_fmp_set_core).
API uint32_t fm98_fmp_core(uint32_t which) { return which == 0 ? opt_chip : which == 1 ? opt_ssg : 0; }

// The sound options (they hold for the songs loaded after, and now for the song that is loaded).
// ssg_mix_q16: the SSG's level when the SSG is not the YMF288's (0x10000 is 0 dB).
// ppz8_interp: 0 none, 1 linear, 2 sinc.
API int fm98_set_options(uint32_t ssg_ymf288, uint32_t ssg_mix_q16, uint32_t fm_hires_sin,
                         uint32_t fm_hires_env, uint32_t ppz8_interp) {
  if (ppz8_interp > PPZ8_INTERP_SINC || ssg_mix_q16 > 0x100000u) return FM98_ERR_ARG;
  opt_ssg_ymf288 = ssg_ymf288 != 0;
  opt_ssg_mix = ssg_mix_q16;
  opt_fm_hires_sin = fm_hires_sin != 0;
  opt_fm_hires_env = fm_hires_env != 0;
  opt_ppz8_interp = (int)ppz8_interp;
  if (g.loaded) apply_options();
  return FM98_OK;
}

// The bounds the tone tables of the file lie in: the table of the FM tones begins at fmtoneptr (right after the header),
// and ends where the next block of the file begins: a part, the ADPCM tones, the SSG tones, or the names of the PCM files
// that are 0x12 bytes before the header of the song's text. The file has no count of its own (the compiler's output is
// what the two songs we have look like; a song of another compiler is not known to follow it).
static uint32_t next_block_after(uint32_t start) {
  const struct driver_fmp *p = &g.fmp;
  const uint32_t datalen = p->datalen;
  uint32_t limit = datalen;
  uint32_t candidates[FMP_DATA_NUM + 3];
  uint32_t n = 0;
  for (int i = 0; i < FMP_DATA_NUM; i++) candidates[n++] = p->datainfo.partptr[i];
  candidates[n++] = p->datainfo.adpcmptr;
  candidates[n++] = p->datainfo.ssgtoneptr;
  const uint32_t id_block = read16le(g.song_orig);  // where "FMC" or "ELF" is: the text follows, and the names 0x12 before
  candidates[n++] = id_block >= 0x12 ? id_block - 0x12 : 0xffff;
  for (uint32_t i = 0; i < n; i++) {
    const uint32_t c = candidates[i];
    if (c != 0xffff && c > start && c < limit) limit = c;
  }
  return limit;
}

static void count_tones(void) {
  const struct driver_fmp *p = &g.fmp;
  const uint32_t fm_start = p->datainfo.fmtoneptr;
  g.tone_count = 0;
  g.ssg_tone_count = 0;
  if (fm_start < p->datalen) {
    uint32_t n = (next_block_after(fm_start) - fm_start) / FM98_TONE_BYTES;
    g.tone_count = n > FM98_TONES_MAX ? FM98_TONES_MAX : n;
  }
  const uint32_t ssg_start = p->datainfo.ssgtoneptr;
  if (ssg_start != 0xffff && ssg_start < p->datalen) {
    uint32_t n = (next_block_after(ssg_start) - ssg_start) / FM98_SSG_TONE_BYTES;
    g.ssg_tone_count = n > FM98_TONES_MAX ? FM98_TONES_MAX : n;
  }
}

// Loads an FMP song (or PLAY6's: the header says which). The bytes are copied; the page may free its buffer afterwards. Any
// song loaded before, and what came with it, is dropped. The rhythm ROM and the mask stay.
API int fm98_fmp_load(const uint8_t *data, uint32_t len) {
  // What fails here leaves no song, but for a pointer that is not the page's own: that is a
  // mistake of the caller, and the song that is loaded stays.
  if (len && len <= FM98_SONG_MAX && !fm98_in_pool(data, len)) return FM98_ERR_ARG;
  fm98_fmp_unload();
  if (!len || len > FM98_SONG_MAX) return FM98_ERR_SIZE;
  memcpy(g.song_orig, data, len);
  memcpy(g.song, data, len);
  g.song_len = len;
  // fmp_load reads the header and refuses what is not an FMP or PLAY6 file (the "FMC" or "ELF" mark, a known version, a file
  // that holds the header). It is the check of the engine's format; it is made before the chip is touched.
  memset(&g.fmp, 0, sizeof(g.fmp));
  if (!fmp_load(&g.fmp, g.song, (uint16_t)len)) {
    fm98_fmp_unload();
    return FM98_ERR_FORMAT;
  }
  memset(&g.opna, 0, sizeof(g.opna));
  memset(&g.timer, 0, sizeof(g.timer));
  memset(&g.ppz8, 0, sizeof(g.ppz8));
  g.chip = opt_chip;
  g.ssg = opt_ssg;
  // libopna is set up in any case: with ymfm it still holds the SSG (hybrid) and the PPZ8 beside it.
  fmplayer_init_work_opna(&g.work, &g.ppz8, &g.opna, &g.timer, g.adpcm_ram);
  if (g.chip == CHIP_YMFM) {
    g.work.opna_writereg = ymfm_writereg;
    g.work.opna_readreg = ymfm_readreg;
    g.work.opna_status = ymfm_status;
    ymfmh_reset(&ymfm_hooks, g.adpcm_ram, rhythm_rom_set ? rhythm_rom : 0, g.ssg, opt_ssg_mix, mask_opna);
  }
  // The driver's setup is some 600 writes. Each takes time on the ymfm chip (its busy time); the song would
  // begin 832 frames late (15 ms), and the first tick would come in the middle of the setup. They are made in no time,
  // as they are for libopna (ymfm_host.h).
  ymfmh_set_untimed(g.chip == CHIP_YMFM);
  fmp_init(&g.work, &g.fmp);
  ymfmh_set_untimed(0);
  g.work.loop_timerb_cnt = (uint32_t)-1;
  apply_options();
  opna_set_mask(&g.opna, mask_opna);
  ppz8_set_mask(&g.ppz8, mask_ppz8);
  g.work_start = fmp_cmdload_total;
  g.loaded = true;
  count_tones();
  refresh_pcm_status();
  return FM98_OK;
}

// The files the song names. slot: 0 the PVI of the ADPCM, 1 the PPZ8's PVI or PZI. Copies the name (Shift_JIS, without
// the trailing spaces, no extension, 8 bytes at most) and ends it with a 0 byte; returns the length (0: the song names
// nothing in this slot, which is also what slots 2 and 3 say: FMP has two).
API int fm98_fmp_pcm_name(uint32_t slot, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT || cap < 9 || !fm98_in_pool(out, cap)) return FM98_ERR_ARG;
  uint32_t n = 0;
  const char *name = g.work.pcmname[slot];
  for (int c = 0; c < 8 && name[c]; c++) out[n++] = (uint8_t)name[c];
  while (n && out[n - 1] == ' ') n--;
  out[n] = 0;
  return (int)n;
}

API int fm98_fmp_pcm_status(uint32_t slot) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT) return FM98_ERR_ARG;
  return g.pcm_status[slot];
}

// Gives the driver a file it named: slot 0 a PVI (the ADPCM: 98fmplayer writes it into the chip as it is), slot 1 a PVI or a PZI
// for the PPZ8 (told apart by the header; 98fmplayer's own player takes a PVI there). Only before PCM is made (the load writes
// into the chip's memory).
API int fm98_fmp_load_pcm(uint32_t slot, const uint8_t *data, uint32_t len) {
  if (!g.loaded || g.frames) return FM98_ERR_STATE;
  if (slot >= FMDRIVER_PCMCOUNT) return FM98_ERR_ARG;
  if (slot >= 2) return FM98_ERR_UNSUPPORTED;
  if (!len || !fm98_in_pool(data, len)) return FM98_ERR_ARG;
  if (slot == 0) {
    if (len > FM98_PVI_MAX) return FM98_ERR_SIZE;
    if (len < FM98_PVI_MIN) {
      g.pcm_status[0] = PCM_BAD;
      return FM98_ERR_FORMAT;
    }
    // The ADPCM RAM is filled through the chip's data register, a byte a write (up to 260,000): in no time.
    ymfmh_set_untimed(g.chip == CHIP_YMFM);
    const bool loaded_ok = fmp_adpcm_load(&g.work, (uint8_t *)data, len);
    ymfmh_set_untimed(0);
    if (!loaded_ok) {
      g.pcm_status[0] = PCM_BAD;
      return FM98_ERR_FORMAT;
    }
    g.pcm_status[0] = PCM_LOADED;
    return FM98_OK;
  }
  if (len > FM98_BANK_MAX) return FM98_ERR_SIZE;
  const bool pzi = len >= 4 && (!memcmp(data, "PZI0", 4) || !memcmp(data, "PZI1", 4));
  uint32_t samples = pzi ? ppz8_pzi_decodebuf_samples(len) : ppz8_pvi_decodebuf_samples(len);
  if (!samples) {
    g.pcm_status[1] = PCM_BAD;
    return FM98_ERR_FORMAT;
  }
  int16_t *decode = calloc(samples, sizeof(int16_t));
  if (!decode) return FM98_ERR_NOMEM;
  // The loaders of 98fmplayer write the voice table before they know the file is good: keep the bank as
  // it was, to put it back when the file is not.
  const struct ppz8_pcmbuf saved = g.ppz8.buf[0];
  bool ok = pzi ? ppz8_pzi_load(&g.ppz8, 0, data, len, decode) : ppz8_pvi_load(&g.ppz8, 0, data, len, decode);
  if (ok && !pzi && !g.ppz8.buf[0].voice[0].len) ok = false;  // not one voice in it
  if (!ok) {
    g.ppz8.buf[0] = saved;
    free(decode);
    g.pcm_status[1] = PCM_BAD;
    return FM98_ERR_FORMAT;
  }
  free(g.ppz_decode);
  g.ppz_decode = decode;
  g.pcm_status[1] = PCM_LOADED;
  return FM98_OK;
}

// A number that says what the PPZ bank holds: its voice table and the length of its samples (FNV-1a). 0 when there is
// no song. A failed load must leave it as it was.
API uint32_t fm98_fmp_ppz_digest(void) {
  if (!g.loaded) return 0;
  const struct ppz8_pcmbuf *buf = &g.ppz8.buf[0];
  uint32_t h = 2166136261u;
#define MIX(v) h = (h ^ (uint32_t)(v)) * 16777619u
  MIX(buf->buflen);
  MIX(buf->data != 0);
  for (int i = 0; i < 128; i++) {
    MIX(buf->voice[i].start);
    MIX(buf->voice[i].len);
    MIX(buf->voice[i].loopstart);
    MIX(buf->voice[i].loopend);
    MIX(buf->voice[i].origfreq);
  }
#undef MIX
  return h ? h : 1;
}

// ---------------------------------------------------------------- making PCM

// Makes `frames` frames of sound into `buf` (stereo, interleaved), or, when buf is 0, throws them away (into the
// scratch buffer of FM98_WORK_CHUNK frames). Between blocks of FM98_WORK_CHUNK frames it looks at the work the
// driver has done since the load: more than the frames made allow, and the song is cut for good (g.stalled).
static int make_sound(int16_t *buf, uint32_t frames) {
  for (uint32_t done = 0; done < frames;) {
    uint32_t n = frames - done > FM98_WORK_CHUNK ? FM98_WORK_CHUNK : frames - done;
    int16_t *to = buf ? buf + (size_t)done * 2 : g.scratch;
    if (!buf) memset(g.scratch, 0, (size_t)n * 4);
    if (g.chip == CHIP_YMFM) {
      // The host makes the n frames (or throws them away: a skip) and may have made more for the next call.
      if (ymfmh_render(buf ? to : 0, n) < 0) {
        g.stalled = true;
        return FM98_ERR_STALLED;
      }
    } else {
      opna_timer_mix(&g.timer, to, n);
    }
    done += n;
    g.frames += n;
    if ((uint64_t)(uint32_t)(fmp_cmdload_total - g.work_start) > FM98_WORK_BASE + (uint64_t)FM98_WORK_PER_FRAME * g.frames) {
      g.stalled = true;
      return FM98_ERR_STALLED;
    }
  }
  return (int)frames;
}

// PCM: at most FM98_RENDER_MAX_FRAMES a call (4096 to 8192 is the size to use).
API int fm98_fmp_render(int16_t *out, uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_RENDER_MAX_FRAMES) return FM98_ERR_ARG;
  if (!fm98_in_pool(out, (uint64_t)frames * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)frames * 4);
  return make_sound(out, frames);
}

// Runs the song for `frames` frames and throws the sound away (to seek forward: the chip and the
// driver have to run to be where they are). At most FM98_SKIP_MAX_FRAMES (5 seconds) a call.
API int fm98_fmp_skip(uint32_t frames) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (g.stalled) return FM98_ERR_STALLED;
  if (!frames || frames > FM98_SKIP_MAX_FRAMES) return FM98_ERR_ARG;
  return make_sound(0, frames);
}

API void fm98_fmp_set_mask(uint32_t opna_mask, uint32_t ppz8_mask) {
  mask_opna = opna_mask & 0xffffu;
  mask_ppz8 = ppz8_mask & 0xffu;
  if (g.loaded) {
    opna_set_mask(&g.opna, mask_opna);
    ppz8_set_mask(&g.ppz8, mask_ppz8);
    if (g.chip == CHIP_YMFM) ymfmh_set_mask(mask_opna);
  }
}

// ---------------------------------------------------------------- the length of the song

static unsigned measure_read(struct fmdriver_work *w, unsigned addr) {
  (void)w;
  (void)addr;
  return 0xff;
}

static void measure_write(struct fmdriver_work *w, unsigned addr, unsigned data) {
  (void)w;
  if (addr == 0x26) m.timerb = data & 0xff;
}

// The driver asks for the status once for each tick it is to run (fmp_opna_interrupt runs one tick for a status that
// says timer B). Work out the time the ticks since the last call took (a tick of timer B is (256 - register) * 16 frames),
// then say whether to go on.
static uint8_t measure_status(struct fmdriver_work *w, bool a1) {
  (void)a1;
  if (m.result >= 0) return 0;
  uint32_t cnt = w->timerb_cnt;
  m.frames += (uint64_t)(cnt - m.last_cnt) * ((256u - m.timerb) * 16u);
  m.last_cnt = cnt;
  // A song whose parts all end without coming round is over: the driver says it has stopped (and calls it loop 255; it
  // says playing = false at its next tick, so the loop count must not be read first).
  if (!w->playing || m.fmp.status.stopped) {
    m.result = 1;
  } else {
    if (!m.loop_seen && w->loop_cnt >= 1) {
      m.loop_seen = true;
      m.loop_frames = m.frames > 0xffffffffu ? 0xffffffffu : (uint32_t)m.frames;
    }
    if (w->loop_cnt >= m.loops) {
      m.result = 0;
    } else if (cnt >= m.max_ticks || (uint32_t)(fmp_cmdload_total - m.work_start) > FM98_MEASURE_WORK_MAX) {
      m.result = 2;
    }
  }
  return m.result >= 0 ? 0 : 2;
}

// Runs a copy of the song (no sound, no chip) until the driver has gone round its loop `loops`
// times, the song ends, or max_ticks ticks of timer B have run (at most FM98_MEASURE_MAX_TICKS).
// out (4 words): [0] result: 0 the loops were reached, 1 the song ended first, 2 the budget ran
// out (the numbers are then what had run); [1] ticks; [2] frames (at 55467 Hz) to the end of
// the last loop (or of the song); [3] the frame where the song first came round to its loop
// (0xffffffff if it never did). The song that is being played is not touched.
API int fm98_fmp_measure(uint32_t loops, uint32_t max_ticks, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (loops < 1 || loops > 0xff || !max_ticks || max_ticks > FM98_MEASURE_MAX_TICKS) return FM98_ERR_ARG;
  if (!fm98_in_pool(out, 16) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(&m, 0, sizeof(m));
  memcpy(m.song, g.song_orig, g.song_len);
  m.loops = loops;
  m.max_ticks = max_ticks;
  m.result = -1;
  m.loop_frames = 0xffffffffu;
  m.work_start = fmp_cmdload_total;
  const uint32_t total_before = fmp_cmdload_total;  // the song that is played has its own count
  m.work.opna_writereg = measure_write;
  m.work.opna_readreg = measure_read;
  m.work.opna_status = measure_status;
  if (!fmp_load(&m.fmp, m.song, (uint16_t)g.song_len)) return FM98_ERR_FORMAT;
  fmp_init(&m.work, &m.fmp);
  // One call of the interrupt is one tick: it goes on until the status says no more. A song that has stopped asks for nothing
  // (nothing is counted), so the number of calls is bounded by the ticks asked for, too.
  for (uint64_t calls = 0; m.result < 0 && calls < (uint64_t)max_ticks + 4; calls++) m.work.driver_opna_interrupt(&m.work);
  fmp_cmdload_total = total_before;
  // The last status call may have come before the last tick had its time counted.
  m.frames += (uint64_t)(m.work.timerb_cnt - m.last_cnt) * ((256u - m.timerb) * 16u);
  out[0] = m.result < 0 ? 2 : (uint32_t)m.result;
  out[1] = m.work.timerb_cnt;
  out[2] = m.frames > 0xffffffffu ? 0xffffffffu : (uint32_t)m.frames;
  out[3] = m.loop_frames;
  if (m.result == 0 || m.result == 1) {
    g.work.loop_timerb_cnt = m.work.timerb_cnt;
  }
  return FM98_OK;
}

// ---------------------------------------------------------------- reading the song

// A line of the song's text: FMP has three (the driver's own: 0 1 2; the player shows them as the comment), as the file
// has them (Shift_JIS), without the end 0 and without the terminal's escape sequences (a song's comment may colour itself:
// ESC [ ... a letter, and ESC ! and one more byte for the player's sync). Copies at most cap bytes and returns the length
// of the line (more than cap: cut), or -1 when there is no such line.
API int fm98_fmp_text(uint32_t line, uint8_t *out, uint32_t cap) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (line >= 256 || !cap || !fm98_in_pool(out, cap)) return FM98_ERR_ARG;
  if (line >= FM98_COMMENT_LINES) return -1;
  const char *s = g.work.get_comment(&g.work, (int)line);
  if (!s) return -1;
  uint8_t clean[FMP_COMMENT_BUFLEN];
  size_t n = 0;
  for (size_t i = 0; i < FMP_COMMENT_BUFLEN && s[i]; i++) {
    const uint8_t c = (uint8_t)s[i];
    if (c == 0x1b) {
      if (s[i + 1] == '[') {
        i += 2;
        while (i < FMP_COMMENT_BUFLEN && s[i] && !((uint8_t)s[i] >= 0x40 && (uint8_t)s[i] <= 0x7e)) i++;  // the parameters, up to the final byte
      } else if (s[i + 1] == '!' && s[i + 2]) {
        i += 2;
      }
      continue;
    }
    clean[n++] = c;
  }
  memcpy(out, clean, n < cap ? n : cap);
  return (int)n;
}

// How many tones the song has in its FM tone table (records of 25 bytes from the end of the header), and in its SSG tone table
// (records of 6 bytes from the pointer 2 bytes before the song's text block). See count_tones for where the tables end.
API int fm98_fmp_tone_count(void) {
  if (!g.loaded) return FM98_ERR_STATE;
  return (int)g.tone_count;
}

API int fm98_fmp_ssg_tone_count(void) {
  if (!g.loaded) return FM98_ERR_STATE;
  return (int)g.ssg_tone_count;
}

// Tone number `index` of the song's table, as a tone record (TONE_WORDS words). The number is the index: FMP's tone
// command names a tone by its place in the table.
API int fm98_fmp_tone(uint32_t index, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!fm98_in_pool(out, TONE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  if (index >= g.tone_count) return FM98_ERR_ARG;
  // From the song as it was loaded: the driver writes into its copy as it plays.
  fm98_tone_from_file(out, index, &g.song_orig[g.fmp.datainfo.fmtoneptr + index * FM98_TONE_BYTES]);
  return FM98_OK;
}

// SSG tone number `index`: 6 words, the six bytes of the file in their order: start level, attack rate, decay rate, sustain
// level, sustain rate, release rate (fmp_cmd7c_tone_ssg).
API int fm98_fmp_ssg_tone(uint32_t index, uint32_t *out) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (!fm98_in_pool(out, FM98_SSG_TONE_BYTES * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  if (index >= g.ssg_tone_count) return FM98_ERR_ARG;
  const uint8_t *b = &g.song_orig[g.fmp.datainfo.ssgtoneptr + index * FM98_SSG_TONE_BYTES];
  for (int i = 0; i < FM98_SSG_TONE_BYTES; i++) out[i] = b[i];
  return FM98_OK;
}

// ---------------------------------------------------------------- the state

static const uint8_t pan_table[4] = {0, 1, 2, 3};

// Fills the state: STATE_WORDS words (see fm98_common.h; fm98_layout gives the numbers). The levels
// are the peak since the last read (as FMDSP's meters take them: the unit is the output's, full
// scale 1 << 15). Returns the number of words. What FMP has no word for is 0: the tempo (the driver's own
// number is the timer B value, H_TIMERB), the measure counters, the volume downs of PMD.
API int fm98_fmp_state(uint32_t *out, uint32_t cap_words) {
  if (!g.loaded) return FM98_ERR_STATE;
  if (cap_words < STATE_WORDS || !fm98_in_pool(out, (uint64_t)STATE_WORDS * 4) || ((uintptr_t)out & 3)) return FM98_ERR_ARG;
  memset(out, 0, (size_t)STATE_WORDS * 4);
  const struct fmdriver_work *w = &g.work;
  const struct driver_fmp *p = &g.fmp;
  out[H_VERSION] = FM98_API_VERSION;
  out[H_FLAGS] = 1u | (w->playing ? 2u : 0) | (w->paused ? 4u : 0) | (g.tone_count ? 16u : 0) | (g.stalled ? 64u : 0) |
                 (g.chip == CHIP_YMFM ? 128u : 0) | (g.ssg == SSG_YMFM ? 256u : 0);
  out[H_LOOP_CNT] = w->loop_cnt;
  out[H_TIMERB] = p->timerb;
  out[H_TIMERB_CNT] = w->timerb_cnt;
  out[H_TIMERB_CNT_LOOP] = w->timerb_cnt_loop;
  out[H_LOOP_TIMERB_CNT] = w->loop_timerb_cnt;
  out[H_FRAMES_LO] = (uint32_t)g.frames;
  out[H_FRAMES_HI] = (uint32_t)(g.frames >> 32);
  out[H_SSG_NOISE_FREQ] = w->ssg_noise_freq;
  out[H_OPNA_MASK] = opna_get_mask(&g.opna);
  out[H_PPZ8_MASK] = ppz8_get_mask(&g.ppz8);
  out[H_MEAS_LEN] = p->datainfo.bar;
  for (int i = 0; i < FMDRIVER_PCMCOUNT; i++) out[H_PCM_STATUS_0 + i] = g.pcm_status[i];
  // The SSG registers as the chip has them. With the ymfm chip the host keeps a copy of every write to them, whichever SSG sounds
  // (libopna's has the writes in the hybrid, ymfm's in the other form).
  uint8_t ssg_regs[16];
  for (unsigned i = 0; i < 16; i++) ssg_regs[i] = g.chip == CHIP_YMFM ? (uint8_t)ymfmh_ssg_reg(i) : g.opna.ssg.regs[i];
  out[H_SSG_REG_NOISE] = ssg_regs[6];
  out[H_SSG_REG_MIXER] = ssg_regs[7];
  out[H_SSG_ENV_PERIOD] = ssg_regs[0xb] | ((uint32_t)ssg_regs[0xc] << 8);
  out[H_SSG_ENV_SHAPE] = ssg_regs[0xd];
  out[H_RHYTHM_TL] = p->rhythm.tl_volume;

  // Tracks. Levels and pans come from the chip (the way FMDSP takes them).
  for (int t = 0; t < FMDRIVER_TRACK_NUM; t++) {
    const struct fmdriver_track_status *s = &w->track_status[t];
    uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * t];
    o[T_PLAYING] = s->playing;
    o[T_INFO] = s->info;
    o[T_TICKS] = s->ticks;
    o[T_TICKS_LEFT] = s->ticks_left;
    o[T_KEY] = s->key;
    o[T_ACTUAL_KEY] = s->actual_key;
    o[T_TONENUM] = s->tonenum;
    o[T_VOLUME] = s->volume;
    o[T_GATE] = s->gate;
    o[T_DETUNE] = (uint32_t)(int32_t)s->detune;
    o[T_FMSLOTMASK] = (s->fmslotmask[0] ? 1u : 0) | (s->fmslotmask[1] ? 2u : 0) |
                      (s->fmslotmask[2] ? 4u : 0) | (s->fmslotmask[3] ? 8u : 0);
    o[T_SSG_TONE] = s->ssg_tone;
    o[T_SSG_NOISE] = s->ssg_noise;
    o[T_PPZ8_CH] = s->ppz8_ch;
  }
  {
    // FM: FM1 FM2 FM3 (FM3's extended parts have no channel of their own) FM4 FM5 FM6
    static const int fm_track[6] = {FMDRIVER_TRACK_FM_1, FMDRIVER_TRACK_FM_2, FMDRIVER_TRACK_FM_3,
                                    FMDRIVER_TRACK_FM_4, FMDRIVER_TRACK_FM_5, FMDRIVER_TRACK_FM_6};
    struct opna *chip = &g.opna;
    uint32_t rhythm_active = 0;
    if (g.chip == CHIP_YMFM) {
      // ymfm: the levels are the peaks of each part's output since the last read (what libopna's leveldata is), made
      // by the host as it mixes; the pan and the drum's sides are in the registers.
      const uint8_t *r = ymfmh_regs();
      for (int c = 0; c < 6; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * fm_track[c]];
        const uint8_t pan = r[0x100 * (c / 3) + 0xb4 + c % 3];
        o[T_LEVEL] = ymfmh_level((unsigned)c);
        o[T_PAN] = pan_table[((pan & 0x80) ? 2 : 0) | ((pan & 0x40) ? 1 : 0)];
      }
      for (int c = 0; c < 3; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_SSG_1 + c)];
        o[T_LEVEL] = g.ssg == SSG_YMFM ? ymfmh_level(6u + (unsigned)c) : leveldata_read(&chip->resampler.leveldata[c]);
        o[T_PAN] = 3;
      }
      uint32_t *adp = &out[TRACK_OFF + TRACK_STRIDE * FMDRIVER_TRACK_ADPCM];
      adp[T_LEVEL] = ymfmh_level(9);
      adp[T_PAN] = ((r[0x101] & 0x80) ? 2u : 0) | ((r[0x101] & 0x40) ? 1u : 0);
      const unsigned playing = ymfmh_drums_playing();
      for (int d = 0; d < DRUM_COUNT; d++) {
        uint32_t *o = &out[DRUM_OFF + DRUM_STRIDE * d];
        o[0] = ymfmh_level(10u + (unsigned)d);
        o[1] = (playing >> d) & 1u;
        o[2] = (r[0x18 + d] & 0x80) ? 1u : 0;
        o[3] = (r[0x18 + d] & 0x40) ? 1u : 0;
        if ((playing >> d) & 1u) rhythm_active |= 1u << d;
      }
    } else {
      for (int c = 0; c < 6; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * fm_track[c]];
        o[T_LEVEL] = leveldata_read(&chip->fm.channel[c].leveldata);
        o[T_PAN] = pan_table[(chip->fm.lselect[c] ? 2 : 0) | (chip->fm.rselect[c] ? 1 : 0)];
      }
      for (int c = 0; c < 3; c++) {
        uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_SSG_1 + c)];
        o[T_LEVEL] = leveldata_read(&chip->resampler.leveldata[c]);
        o[T_PAN] = 3;
      }
      uint32_t *adp = &out[TRACK_OFF + TRACK_STRIDE * FMDRIVER_TRACK_ADPCM];
      adp[T_LEVEL] = leveldata_read(&chip->adpcm.leveldata);
      adp[T_PAN] = ((chip->adpcm.control2 & 0x80) ? 2u : 0) | ((chip->adpcm.control2 & 0x40) ? 1u : 0);
      for (int d = 0; d < DRUM_COUNT; d++) {
        uint32_t *o = &out[DRUM_OFF + DRUM_STRIDE * d];
        o[0] = leveldata_read(&chip->drum.drums[d].leveldata);
        o[1] = chip->drum.drums[d].playing;
        o[2] = chip->drum.drums[d].left;
        o[3] = chip->drum.drums[d].right;
        if (chip->drum.drums[d].playing) rhythm_active |= 1u << d;
      }
    }
    for (int c = 0; c < 8; c++) {
      uint32_t *o = &out[TRACK_OFF + TRACK_STRIDE * (FMDRIVER_TRACK_PPZ8_1 + c)];
      o[T_LEVEL] = leveldata_read(&g.ppz8.channel[c].leveldata);
      o[T_PAN] = g.ppz8.channel[c].pan;  // 0..9
    }
    out[H_RHYTHM_ACTIVE] = rhythm_active;
  }
  // The software envelope of the SSG parts (FMP's: start level, attack, decay, sustain level, sustain rate, release rate;
  // the page's reader has the PMD form AR DR SR RR and SL, and the start level where PMD has AL) and what the chip holds now.
  for (int c = 0; c < SSG_COUNT; c++) {
    const struct fmp_part *part = &p->parts[FMP_PART_SSG_1 + c];
    uint32_t *o = &out[SSG_OFF + SSG_STRIDE * c];
    o[S_NEW_ENV] = 1;
    o[S_P0] = part->u.ssg.env.attack_rate;
    o[S_P0 + 1] = part->u.ssg.env.decay_rate;
    o[S_P0 + 2] = part->u.ssg.env.sustain_rate;
    o[S_P0 + 3] = part->u.ssg.env.release_rate;
    o[S_SL] = part->u.ssg.env.sustain_lv;
    o[S_AL] = part->u.ssg.env.startvol;
    o[S_STATE_NEW] = (part->u.ssg.env_f.attack ? 8u : 0) | (part->u.ssg.env_f.decay ? 4u : 0) |
                     (part->u.ssg.env_f.sustain ? 2u : 0) | (part->u.ssg.env_f.release ? 1u : 0);
    o[S_ENV_VOL] = part->u.ssg.curr_vol;
    o[S_VOL] = part->current_vol;
    const uint8_t *regs = ssg_regs;
    o[S_CHIP_PERIOD] = (regs[2 * c] | ((uint32_t)(regs[2 * c + 1] & 0xf) << 8));
    o[S_CHIP_VOLUME] = regs[8 + c];
    o[S_CHIP_MIXER] = ((regs[7] >> c) & 1u) | ((((regs[7] >> (c + 3)) & 1u)) << 1);
  }
  // The six FM channels as the chip has them.
  {
    struct fmplayer_tonedata td;
    if (g.chip == CHIP_YMFM) {
      fm98_tonedata_from_registers(&td, ymfmh_regs());
    } else {
      tonedata_from_opna(&td, &g.opna);
      // libopna numbers its slots by operator (1 2 3 4); a tone record, and the page, keep the chip's register order (1 3 2 4).
      for (int c = 0; c < 6; c++) {
        const struct fmplayer_tonedata_slot two = td.ch[c].slot[1];
        td.ch[c].slot[1] = td.ch[c].slot[2];
        td.ch[c].slot[2] = two;
      }
    }
    static const int fm_track[6] = {FMDRIVER_TRACK_FM_1, FMDRIVER_TRACK_FM_2, FMDRIVER_TRACK_FM_3,
                                    FMDRIVER_TRACK_FM_4, FMDRIVER_TRACK_FM_5, FMDRIVER_TRACK_FM_6};
    for (int c = 0; c < TONE_COUNT; c++) {
      fm98_put_tone(&out[TONE_OFF + TONE_WORDS * c], &td.ch[c], w->track_status[fm_track[c]].tonenum);
    }
  }
  return STATE_WORDS;
}
