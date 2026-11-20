// Makes the fixtures of furnace-test/ with Furnace's own engine (a native build of the same sources): small songs of our own, written by the engine's
// saveFur and saveDMF, so the files are what Furnace writes and none is a song of anyone else's (the demos of the Furnace repository are not under the GPL).
//   maker <outdir>
// Needs -Xclang -fno-access-control only if it touched private members: it does not.
#include <stdio.h>
#include <unistd.h>
#include <string>
#include "engine/engine.h"

void reportError(String what) { fprintf(stderr, "ERR: %s\n", what.c_str()); }

DivEngine e;

static void note(int chan, int order, int row, int n, int ins, int vol = -1) {
  DivPattern *p = e.song.subsong[0]->pat[chan].getPattern(order, true);
  p->newData[row][DIV_PAT_NOTE] = (short)n;
  p->newData[row][DIV_PAT_INS] = (short)ins;
  p->newData[row][DIV_PAT_VOL] = (short)vol;
}

static bool write(const char *dir, const char *name, SafeWriter *w) {
  if (!w) return false;
  std::string path = std::string(dir) + "/" + name;
  FILE *f = fopen(path.c_str(), "wb");
  if (!f) return false;
  fwrite(w->getFinalBuf(), 1, w->size(), f);
  fclose(f);
  printf("%s %zu bytes\n", name, (size_t)w->size());
  return true;
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  e.prePreInit();
  e.preInit(true);
  e.setAudio(DIV_AUDIO_DUMMY);
  // 1. the default song (a Sega Genesis: YM2612 and SN76489) with a small tune and a loop
  e.createNewFromDefaults();
  if (!e.init()) { fprintf(stderr, "init failed\n"); return 1; }
  e.song.name = "Fixture Genesis";
  e.song.author = "RAG-System";
  DivSubSong *sub = e.song.subsong[0];
  sub->patLen = 32;
  const int tune[] = {60 + 12, 60 + 16, 60 + 19, 60 + 24, 60 + 19, 60 + 16, 60 + 12, 253};
  for (int r = 0; r < 32; r += 4) {
    note(0, 0, r, tune[(r / 4) % 8], 0);
    note(2, 0, r, 60 + 7 + (r % 8 ? 0 : 5), 0);
  }
  note(6, 0, 0, 60 + 24, 0);
  note(6, 0, 8, 60 + 31, 0);
  if (!write(argv[1], "genesis.fur", e.saveFur())) return 1;
  if (!write(argv[1], "genesis.dmf", e.saveDMF(27))) return 1;
  // 2. a second chip beside the first (a NES: pulse waves, a triangle, noise)
  if (!e.addSystem(DIV_SYSTEM_NES)) { fprintf(stderr, "no NES\n"); return 1; }
  e.song.name = "Fixture Genesis and NES";
  const int first = e.song.chans - 5;
  for (int r = 0; r < 32; r += 2) note(first, 0, r, 60 + 12 + (r / 2) % 7, 0);
  note(first + 2, 0, 0, 60, 0);
  if (!write(argv[1], "genesis-nes.fur", e.saveFur())) return 1;
  // 3. a third chip, the PC speaker: its dispatch makes a thread of its own for the real speaker's output when it is reset (a WASM has none to make)
  if (!e.addSystem(DIV_SYSTEM_PCSPKR)) { fprintf(stderr, "no PC speaker\n"); return 1; }
  e.song.name = "Fixture Genesis, NES and PC speaker";
  for (int r = 0; r < 32; r += 4) note(e.song.chans - 1, 0, r, 60 + 12 + (r / 4) * 2, 0);
  if (!write(argv[1], "genesis-nes-pcspkr.fur", e.saveFur())) return 1;
  // the engine's threads (the log and the audio backend) outlive main: the files are written, so the process ends here
  fflush(stdout);
  _exit(0);
}
