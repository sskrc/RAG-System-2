// F10 probe (fm-furnace-feasibility-2026-11-20.md): load a Furnace module and render PCM on the main thread (no pthreads), through DivEngine::nextBuf. Built against the objects of a Furnace emscripten build (not part of any build here); needs -Xclang -fno-access-control for configPath.
#include <string>
#include <vector>
#include <mutex>
#include <map>
#include <functional>
#include <thread>
#include <condition_variable>
#include <future>
#include <queue>
#include <set>
#include <atomic>
#include <memory>
#include <deque>
#include <algorithm>
#include <unordered_map>
#define private public
#include "engine/engine.h"
#undef private
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <string>
void reportError(std::string s) { printf("ERR: %s\n", s.c_str()); }
DivEngine e;
int main(int argc, char** argv) {
  if (argc < 3) return 2;
  FILE* f = fopen(argv[1], "rb"); if (!f) { printf("open failed\n"); return 1; }
  fseek(f, 0, SEEK_END); long len = ftell(f); fseek(f, 0, SEEK_SET);
  unsigned char* buf = new unsigned char[len]; if (fread(buf, 1, len, f) != (size_t)len) return 1; fclose(f);
  int frames = atoi(argv[2]);
  e.prePreInit();
  e.configPath = "/nonexistent/furnace";  // startLogFile() then fails to open its file and starts no std::thread
  e.preInit(true);
  e.setAudio(DIV_AUDIO_DUMMY);
  printf("loading\n"); fflush(stdout);
  if (!e.load(buf, (size_t)len, argv[1])) { printf("load failed: %s\n", e.getLastError().c_str()); return 1; }
  printf("loaded; chans=%d\n", e.song.chans); fflush(stdout);
  if (!e.init()) { printf("init failed\n"); return 1; }
  printf("init ok; rate=%f\n", e.getAudioDescGot().rate); fflush(stdout);
  e.play();
  float* out[DIV_MAX_OUTPUTS]; std::vector<float> a(1024), b(1024);
  out[0] = a.data(); out[1] = b.data();
  unsigned long long h = 1469598103934665603ULL; double peak = 0; long done = 0;
  while (done < frames) {
    e.nextBuf(NULL, out, 0, 2, 1024);
    for (int i = 0; i < 1024; i++) { float v = a[i]; if (v > peak) peak = v; if (-v > peak) peak = -v; int s = (int)(v * 32767); h = (h ^ (unsigned)(s & 0xffff)) * 1099511628211ULL; }
    done += 1024;
  }
  printf("rendered %ld frames; peak=%f; fnv=%llx\n", done, peak, h);
  return 0;
}
