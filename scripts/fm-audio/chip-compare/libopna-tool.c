// F2e-1: the libopna side of the chip comparison (fm-music-viewer-f2e1-2026-11-14.md).
//
// Two jobs, both on the pinned 98fmplayer (libopna and the PMD driver, used as they are; this file only calls them):
//
//   dump   SONG.M [options] > trace    runs the PMD driver on libopna as wrapper.c does, and writes down every
//                                      write the driver makes to the chip: (frame, register, value), the frame
//                                      being how many frames libopna had made when the driver wrote. It also
//                                      writes the PCM libopna made (the sound the driver heard itself).
//   render TRACE [options]             plays a trace into libopna alone (no driver) and writes the PCM.
//
// A trace is text: "fm-rtrace 1" on the first line, "# key value" lines, then "<frame> <reg hex> <value hex>".
// A write at frame t is applied before frame t is made. The chip's rate is 7987200 / 144 = 55466.67 Hz (libopna
// calls it 55467); one frame is one sample of the FM part.
//
// Build: see run.sh. The sources are the pinned tarball of 98fmplayer unpacked and patched with
// apps/fm-audio/patches/98fmplayer-safety.patch, as scripts/fm-audio/build-in-container.sh does.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>

#include "common/fmplayer_common.h"
#include "common/fmplayer_drumrom.h"
#include "fmdriver/fmdriver.h"
#include "fmdriver/fmdriver_pmd.h"
#include "fmdriver/ppz8.h"
#include "libopna/opna.h"
#include "libopna/opnatimer.h"

enum { SRATE = 55467, SONG_BUF = 0x10000 + 0x200, ROM_SIZE = 0x2000, MAX_FRAMES = 55467 * 600 };

static uint8_t rhythm_rom[ROM_SIZE];
static bool rhythm_rom_set;

// What common/fmplayer_work_opna.c asks of its host: the rhythm ROM (wrapper.c does the same).
bool fmplayer_drum_rom_load(struct opna_drum *drum) {
  if (!rhythm_rom_set) return false;
  opna_drum_set_rom(drum, rhythm_rom);
  return true;
}
bool fmplayer_drum_loaded(void) { return rhythm_rom_set; }

static uint8_t *read_file(const char *path, size_t *len) {
  FILE *f = fopen(path, "rb");
  if (!f) { fprintf(stderr, "cannot open %s\n", path); exit(2); }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  uint8_t *b = calloc(1, (size_t)n + 1);
  if (fread(b, 1, (size_t)n, f) != (size_t)n) { fprintf(stderr, "short read %s\n", path); exit(2); }
  fclose(f);
  *len = (size_t)n;
  return b;
}

static void write_pcm(const char *path, const int16_t *pcm, size_t frames) {
  FILE *f = fopen(path, "wb");
  if (!f) { fprintf(stderr, "cannot write %s\n", path); exit(2); }
  fwrite(pcm, 4, frames, f);
  fclose(f);
}

static uint8_t adpcm_ram[OPNA_ADPCM_RAM_SIZE];
static struct opna opna;
static struct opna_timer timer;
static struct ppz8 ppz8;
static struct fmdriver_work work;
static struct driver_pmd pmd;
static uint8_t song[SONG_BUF];

static FILE *trace_out;
static uint64_t trace_count;
static void hook_write(struct fmdriver_work *w, unsigned addr, unsigned data) {
  (void)w;
  fprintf(trace_out, "%llu %x %x\n", (unsigned long long)opna.generated_frames, addr & 0x1ff, data & 0xff);
  trace_count++;
  opna_timer_writereg(&timer, addr, data);
}

static void apply_options(bool ssg_ymf288) {
  opna_ssg_set_mix(&opna.ssg, 0x10000);
  opna_ssg_set_ymf288(&opna.ssg, &opna.resampler, ssg_ymf288);
}

static int usage(void) {
  fprintf(stderr,
          "libopna-tool dump SONG --seconds S --trace OUT [--pcm OUT] [--ppc FILE] [--rom FILE] [--fm-voldown N]\n"
          "libopna-tool render TRACE --frames N --pcm OUT [--rom FILE] [--ssg-ymf288]\n");
  return 2;
}

int main(int argc, char **argv) {
  if (argc < 3) return usage();
  const char *mode = argv[1], *input = argv[2];
  const char *pcm_path = 0, *trace_path = 0, *ppc_path = 0, *rom_path = 0;
  double seconds = 0;
  long frames_arg = -1;
  int fm_voldown = 16;  // what wrapper.c takes (the reference port's default), so that the sound is the golden
  bool ssg_ymf288 = false;
  for (int i = 3; i < argc; i++) {
    if (!strcmp(argv[i], "--seconds") && i + 1 < argc) seconds = atof(argv[++i]);
    else if (!strcmp(argv[i], "--frames") && i + 1 < argc) frames_arg = atol(argv[++i]);
    else if (!strcmp(argv[i], "--pcm") && i + 1 < argc) pcm_path = argv[++i];
    else if (!strcmp(argv[i], "--trace") && i + 1 < argc) trace_path = argv[++i];
    else if (!strcmp(argv[i], "--ppc") && i + 1 < argc) ppc_path = argv[++i];
    else if (!strcmp(argv[i], "--rom") && i + 1 < argc) rom_path = argv[++i];
    else if (!strcmp(argv[i], "--fm-voldown") && i + 1 < argc) fm_voldown = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--ssg-ymf288")) ssg_ymf288 = true;
    else return usage();
  }
  if (rom_path) {
    size_t n;
    uint8_t *r = read_file(rom_path, &n);
    if (n != ROM_SIZE) { fprintf(stderr, "the ROM is %zu bytes, not %d\n", n, ROM_SIZE); return 2; }
    memcpy(rhythm_rom, r, ROM_SIZE);
    rhythm_rom_set = true;
    free(r);
  }

  if (!strcmp(mode, "dump")) {
    if (!trace_path || seconds <= 0) return usage();
    size_t len;
    uint8_t *data = read_file(input, &len);
    if (len < 2 || len > 0xffff || data[0] != 0) { fprintf(stderr, "not a PMD song for the OPNA\n"); return 2; }
    memcpy(song, data, len);
    memset(&pmd, 0, sizeof(pmd));
    pmd.fm_voldown_orig = (uint8_t)fm_voldown;
    fmplayer_init_work_opna(&work, &ppz8, &opna, &timer, adpcm_ram);
    trace_out = fopen(trace_path, "w");
    if (!trace_out) return 2;
    // the header is written first; the frame count is the one asked for
    long total = (long)(seconds * SRATE + 0.5);
    const char *base = strrchr(input, '/');
    fprintf(trace_out, "fm-rtrace 1\n# clock 7987200\n# frames %ld\n# source %s\n", total, base ? base + 1 : input);
    work.opna_writereg = hook_write;
    if (!pmd_load(&pmd, song, (uint16_t)len)) { fprintf(stderr, "pmd_load failed\n"); return 2; }
    pmd_init(&work, &pmd);
    work.loop_timerb_cnt = (uint32_t)-1;
    apply_options(ssg_ymf288);
    if (ppc_path) {
      size_t pn;
      uint8_t *ppc = read_file(ppc_path, &pn);
      if (!pmd_ppc_load(&work, ppc, pn)) { fprintf(stderr, "pmd_ppc_load failed\n"); return 2; }
      free(ppc);
    }
    int16_t *pcm = calloc((size_t)total, 4);
    for (long done = 0; done < total;) {
      long n = total - done > 1024 ? 1024 : total - done;
      opna_timer_mix(&timer, pcm + done * 2, (unsigned)n);
      done += n;
    }
    fclose(trace_out);
    fprintf(stderr, "wrote %llu register writes, %ld frames\n", (unsigned long long)trace_count, total);
    if (pcm_path) write_pcm(pcm_path, pcm, (size_t)total);
    return 0;
  }

  if (!strcmp(mode, "render")) {
    if (!pcm_path || frames_arg <= 0 || frames_arg > MAX_FRAMES) return usage();
    FILE *f = fopen(input, "r");
    if (!f) return 2;
    opna_reset(&opna);
    opna_adpcm_set_ram_256k(&opna.adpcm, adpcm_ram);
    if (rhythm_rom_set) opna_drum_set_rom(&opna.drum, rhythm_rom);
    apply_options(ssg_ymf288);
    int16_t *pcm = calloc((size_t)frames_arg, 4);
    uint64_t made = 0;
    char line[256];
    bool head = true;
    unsigned long long t;
    unsigned reg, val;
    while (fgets(line, sizeof line, f)) {
      if (head) {
        if (strncmp(line, "fm-rtrace 1", 11)) { fprintf(stderr, "not a trace\n"); return 2; }
        head = false;
        continue;
      }
      if (line[0] == '#') continue;
      if (sscanf(line, "%llu %x %x", &t, &reg, &val) != 3) continue;
      if (t < made) { fprintf(stderr, "trace goes back at %llu\n", t); return 2; }
      if (t > (unsigned long long)frames_arg) t = (unsigned long long)frames_arg;
      if (t > made) {
        opna_mix(&opna, pcm + made * 2, (unsigned)(t - made));
        made = t;
      }
      if ((long)made >= frames_arg) break;
      opna_writereg(&opna, reg, val);
    }
    if ((long)made < frames_arg) opna_mix(&opna, pcm + made * 2, (unsigned)(frames_arg - (long)made));
    fclose(f);
    write_pcm(pcm_path, pcm, (size_t)frames_arg);
    return 0;
  }
  return usage();
}
