// The reference run: mdxmini as it is pinned, with reference-mixer.patch (its file API, nothing of the engine's), renders a song at
// 62500 Hz in calls of 4096 frames, the way sdlplay.c does with its own buffer size. The PDX is looked for next to the song by the name
// the song gives (mdxmini adds ".pdx").
//   reference SONG.mdx FRAMES OUT.raw
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mdxmini.h"

int main(int argc, char **argv) {
  if (argc != 4) return 2;
  const int frames = atoi(argv[2]);
  char dir[4096];
  strncpy(dir, argv[1], sizeof(dir) - 1);
  dir[sizeof(dir) - 1] = 0;
  char *slash = strrchr(dir, '/');
  if (slash) slash[1] = 0;
  else dir[0] = 0;
  t_mdxmini d;
  memset(&d, 0, sizeof d);
  mdx_set_rate(62500);
  if (mdx_open(&d, argv[1], dir) < 0) return 1;
  // the page ends a song at its loop count: the library's own fade-out after 3 loops is not taken
  mdx_set_max_loop(&d, 0);
  FILE *f = fopen(argv[3], "wb");
  short *buf = malloc(4096 * 4);
  for (int done = 0; done < frames;) {
    const int n = frames - done > 4096 ? 4096 : frames - done;
    mdx_calc_sample(&d, buf, n);
    fwrite(buf, 4, (size_t)n, f);
    done += n;
  }
  fclose(f);
  free(buf);
  mdx_close(&d);
  return 0;
}
