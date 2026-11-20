// The references of the register-log engine's chips (reference.sh): other emulators, driven with the same registers as the fixtures ref-sn.vgm, ref-ay.vgm and
// ref-opn2.vgm. They are test tools only: nothing here is in the engine.
//   ref sn  OUT        emu76489 (the pinned commit) at 44100 Hz: the SN76489 of ref-sn.vgm            (int16, mono)
//   ref ay  OUT        emu2149 (the pinned commit) at 44100 Hz: the AY-3-8910 of ref-ay.vgm          (int16, mono)
//   ref opn2 NUKED YMFM  Nuked-OPN2 and ymfm, each at the YM2612's own rate (7670454 / 144 Hz), with the registers of ref-opn2.vgm (int16, mono: the left)
#include <stdint.h>
#include <stdio.h>
#include <string.h>

extern "C" {
#include "emu2149.h"
#include "emu76489.h"
#include "ym3438.h"
}
#include "ymfm_opn.h"

static void dump(const char *path, const int16_t *p, size_t n) {
  FILE *f = fopen(path, "wb");
  fwrite(p, 2, n, f);
  fclose(f);
}

template <class W>
static void opn_note(W w) {  // the registers of make_fixtures.py opn_note, key on
  for (int k = 0; k < 4; k++) {
    static const int tl[4] = {0x20, 0x7F, 0x7F, 0x7F};
    w(0, 0x30 + 4 * k, 0x01);
    w(0, 0x40 + 4 * k, tl[k]);
    w(0, 0x50 + 4 * k, 0x1F);
    w(0, 0x60 + 4 * k, 0x00);
    w(0, 0x70 + 4 * k, 0x00);
    w(0, 0x80 + 4 * k, 0x0F);
    w(0, 0x90 + 4 * k, 0x00);
  }
  w(0, 0xB0, 0x07);
  w(0, 0xB4, 0xC0);
  w(0, 0xA4, (4 << 3) | 2);
  w(0, 0xA0, 0x8D);
  w(0, 0x28, 0xF0);
}

int main(int argc, char **argv) {
  if (argc >= 3 && !strcmp(argv[1], "sn")) {
    SNG *s = SNG_new(3579545, 44100);
    SNG_reset(s);
    for (unsigned b : {0x90u, 0x8Eu, 0x0Fu, 0xB4u, 0xA8u, 0x0Au}) SNG_writeIO(s, b);
    static int16_t out[44100];
    for (int i = 0; i < 44100; i++) out[i] = SNG_calc(s);
    dump(argv[2], out, 44100);
    return 0;
  }
  if (argc >= 3 && !strcmp(argv[1], "ay")) {
    PSG *p = PSG_new(1789773, 44100);
    PSG_reset(p);
    static const int regs[][2] = {{0, 0xFE}, {1, 0}, {2, 0xC8}, {3, 0}, {4, 0x40}, {5, 0}, {7, 0x38}, {8, 0x0F}, {9, 0x0A}, {10, 0x10}, {11, 0}, {12, 4}, {13, 0x0A}};
    for (auto &r : regs) PSG_writeReg(p, r[0], r[1]);
    static int16_t out[44100];
    for (int i = 0; i < 44100; i++) out[i] = (int16_t)PSG_calc(p);
    dump(argv[2], out, 44100);
    return 0;
  }
  if (argc >= 4 && !strcmp(argv[1], "opn2")) {
    const int n = 20000;
    static int16_t a[20000], b[20000];
    {
      ym3438_t chip;
      OPN2_SetChipType(ym3438_mode_ym2612);
      OPN2_Reset(&chip);
      opn_note([&](int, int reg, int val) {
        OPN2_Write(&chip, 0, (Bit8u)reg);
        for (int i = 0; i < 24; i++) { Bit16s buf[2]; OPN2_Clock(&chip, buf); }
        OPN2_Write(&chip, 1, (Bit8u)val);
        for (int i = 0; i < 24; i++) { Bit16s buf[2]; OPN2_Clock(&chip, buf); }
      });
      for (int i = 0; i < n; i++) {
        // the output is multiplexed: each of the 24 clocks of a sample gives the channel that is at the DAC, and the sample is their sum
        int sum = 0;
        for (int k = 0; k < 24; k++) {
          Bit16s buf[2] = {0, 0};
          OPN2_Clock(&chip, buf);
          sum += buf[0];
        }
        a[i] = (int16_t)sum;
      }
    }
    {
      ymfm::ymfm_interface host;
      ymfm::ym2612 chip(host);
      chip.reset();
      opn_note([&](int, int reg, int val) { chip.write(0, (uint8_t)reg); chip.write(1, (uint8_t)val); });
      for (int i = 0; i < n; i++) {
        ymfm::ym2612::output_data o;
        chip.generate(&o, 1);
        b[i] = (int16_t)o.data[0];
      }
    }
    dump(argv[2], a, n);
    dump(argv[3], b, n);
    return 0;
  }
  return 2;
}
