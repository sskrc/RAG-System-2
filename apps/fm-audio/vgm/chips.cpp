#include "chips.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include <new>

#include "ymfm_adpcm.h"
#include "ymfm_opl.h"
#include "ymfm_opm.h"
#include "ymfm_opn.h"

namespace vgm {
namespace {

const int kLevelMax = 32768;

int note_of(double freq) {
  if (!(freq >= 8.0) || freq > 30000.0) return -1;
  const int n = (int)floor(12.0 * log2(freq / 16.3516) + 0.5);
  return n < 0 || n > 131 ? -1 : n;
}

// 0.75 dB a step (the total level of the OPN, OPM and OPL families)
int tl_level(unsigned tl, unsigned max) {
  if (tl >= max) return 0;
  return (int)(kLevelMax * exp2(-0.1246 * (double)tl));
}

void put_name(char *out, const char *prefix, int n) {
  int k = 0;
  while (*prefix && k < 12) out[k++] = *prefix++;
  if (n >= 100) out[k++] = (char)('0' + n / 100 % 10);
  if (n >= 10) out[k++] = (char)('0' + n / 10 % 10);
  out[k++] = (char)('0' + n % 10);
  out[k] = 0;
}

// The carriers of the four operators for each algorithm, as the slots of the register order (operator 1, 3, 2, 4): a bit for each.
unsigned carrier_slots(unsigned alg) {
  switch (alg & 7) {
    case 4: return (1u << 2) | (1u << 3);
    case 5: case 6: return (1u << 1) | (1u << 2) | (1u << 3);
    case 7: return 15;
    default: return 1u << 3;
  }
}

// ---------------------------------------------------------------- the host of ymfm

class Host : public ymfm::ymfm_interface {
 public:
  const uint8_t *rom_a = nullptr;
  uint32_t len_a = 0;
  const uint8_t *rom_b = nullptr;  // read only, when the chip has no writable memory
  uint32_t len_b = 0;
  uint8_t *ram_b = nullptr;        // the delta-T memory of a chip that has one (256 KiB), copied from the song's image
  uint32_t ram_len = 0;

  ~Host() override { free(ram_b); }

  bool make_ram(const uint8_t *image, uint32_t image_len) {
    ram_len = 256 * 1024;
    ram_b = (uint8_t *)calloc(ram_len, 1);
    if (!ram_b) {
      ram_len = 0;
      return false;
    }
    const uint32_t n = image_len < ram_len ? image_len : ram_len;
    if (n) memcpy(ram_b, image, n);
    return true;
  }

  uint8_t ymfm_external_read(ymfm::access_class type, uint32_t address) override {
    if (type == ymfm::ACCESS_ADPCM_A) return address < len_a ? rom_a[address] : 0;
    if (type == ymfm::ACCESS_ADPCM_B) {
      if (ram_b) return address < ram_len ? ram_b[address] : 0;
      return address < len_b ? rom_b[address] : 0;
    }
    return 0;
  }

  void ymfm_external_write(ymfm::access_class type, uint32_t address, uint8_t data) override {
    if (type == ymfm::ACCESS_ADPCM_B && ram_b && address < ram_len) ram_b[address] = data;
  }
};

// ---------------------------------------------------------------- the part every ymfm chip has: the resampling

class FmBase : public ChipBase {
 public:
  void set_rate(uint32_t native) {
    native_ = native;
    step_ = ((uint64_t)native << 16) / SAMPLE_RATE;
  }
  void render1(int32_t *l, int32_t *r) override {
    phase_ += step_;
    while (phase_ >= 0x10000) {
      phase_ -= 0x10000;
      pl_ = cl_;
      pr_ = cr_;
      next(&cl_, &cr_);
    }
    // between the last two frames the chip made
    const int64_t f = (int64_t)phase_;
    const int32_t ol = (int32_t)(pl_ + (((int64_t)(cl_ - pl_) * f) >> 16));
    const int32_t orr = (int32_t)(pr_ + (((int64_t)(cr_ - pr_) * f) >> 16));
    if (pan == PAN_LEFT) {
      *l += ol + orr;
    } else if (pan == PAN_RIGHT) {
      *r += ol + orr;
    } else {
      *l += ol;
      *r += orr;
    }
  }

 protected:
  // One frame at the chip's own rate.
  virtual void next(int32_t *l, int32_t *r) = 0;
  uint32_t native_ = 0;
  uint64_t step_ = 0;
  uint64_t phase_ = 0;
  int32_t pl_ = 0, pr_ = 0, cl_ = 0, cr_ = 0;
};

template <class T>
void mix_outputs(const typename T::output_data &o, int32_t *l, int32_t *r) {
  if (T::OUTPUTS >= 4) {
    *l = o.data[0] + o.data[2];
    *r = o.data[1] + o.data[3];
  } else if (T::OUTPUTS >= 2) {
    *l = o.data[0];
    *r = o.data[1];
  } else {
    *l = *r = o.data[0];
  }
}

// ---------------------------------------------------------------- the OPN family: YM2612, YM2203, YM2608, YM2610(B)

enum OpnKind { K2612, K2203, K2608, K2610 };

const double kSsgGain = 0.2;  // ymfm's SSG is louder than the FM by 13.98 dB against the references the engines of the PMD family were fitted to

template <class Chip, OpnKind Kind>
class Opn : public FmBase {
 public:
  Opn(const ChipSpec &spec, const Song &song) : chip_(host_) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    if (Kind == K2610) {
      host_.rom_a = song.rom_a;
      host_.len_a = song.rom_a_len;
    }
    if (Kind == K2608) {  // the rhythm: the image the page gives (silent without one)
      host_.rom_a = song.rhythm_rom;
      host_.len_a = song.rhythm_rom ? song.rhythm_len : 0;
    }
    if (Kind == K2610 || Kind == K2608) {
      host_.rom_b = song.rom_b;
      host_.len_b = song.rom_b_len;
    }
    ok_ = true;
    if (Kind == K2608) ok_ = host_.make_ram(song.rom_b, song.rom_b_len);
    set_fidelity();
    chip_.reset();
    set_rate(chip_.sample_rate(clock));
    memset(reg_, 0, sizeof(reg_));
    memset(pulse_, 0, sizeof(pulse_));
    if (spec.variant == 1 && Kind == K2610) {}
  }
  bool ok() const { return ok_ && native_ >= 1000 && native_ <= 400000; }

  void write(unsigned port, unsigned reg, unsigned val) override {
    port &= 1;
    reg &= 0xff;
    val &= 0xff;
    if (Kind == K2612 && port == 1) {  // the YM2612 has the second bank for the channels 4 to 6 only
    }
    if (port == 0 && reg == 0x28) {
      const int v = voice_of_keyon(val & 7);
      if (v >= 0) {
        const unsigned slots = val >> 4;
        key_[v] = slots != 0;
        if (silenced & (1u << v)) val &= 0x0f;
      }
    }
    if (port == 0 && Kind == K2612 && reg == 0x2a) {
      if (silenced & (1u << 5)) return;
      pulse_[5] = 24000;
    }
    if (port == 0 && Kind != K2612 && reg < 0x10) {
      reg_[0][reg] = (uint8_t)val;
      const int vol = reg - 8;
      if (vol >= 0 && vol < 3 && (silenced & (1u << (ssg_base() + vol)))) val = 0;
    } else {
      reg_[port][reg] = (uint8_t)val;
    }
    if (Kind == K2608 && port == 0 && reg == 0x10) {  // the rhythm: bit 7 set dumps, clear plays the bits
      for (int d = 0; d < 6; d++) {
        if (!(val & (1u << d))) continue;
        pulse_[rhythm_base() + d] = (val & 0x80) ? 0 : 20000;
      }
      if (!(val & 0x80)) {
        unsigned mask = 0;
        for (int d = 0; d < 6; d++)
          if (silenced & (1u << (rhythm_base() + d))) mask |= 1u << d;
        val &= ~mask;
      }
    }
    if (Kind == K2610 && port == 1 && reg == 0x00) {  // ADPCM-A: bit 7 dumps, clear plays the bits
      for (int d = 0; d < 6; d++) {
        if (!(val & (1u << d))) continue;
        pulse_[rhythm_base() + d] = (val & 0x80) ? 0 : 20000;
      }
      if (!(val & 0x80)) {
        unsigned mask = 0;
        for (int d = 0; d < 6; d++)
          if (silenced & (1u << (rhythm_base() + d))) mask |= 1u << d;
        val &= ~mask;
      }
    }
    if ((Kind == K2608 && port == 1 && reg == 0x00) || (Kind == K2610 && port == 0 && reg == 0x10)) {  // ADPCM-B control
      const int v = delta_voice();
      if (val & 0x80) {
        if (silenced & (1u << v)) val &= ~0x80u;
        else pulse_[v] = 20000;
      }
      if (val & 1) pulse_[v] = 0;
    }
    chip_.write(port * 2, (uint8_t)reg);
    chip_.write(port * 2 + 1, (uint8_t)val);
  }

  int voice_count() const override {
    switch (Kind) {
      case K2612: return 6;
      case K2203: return 3 + 3;
      case K2608: return 6 + 3 + 6 + 1;
      default: return 4 + 3 + 6 + 1;
    }
  }

  void voice_name(int i, char *out) const override {
    if (i < fm_count()) {
      put_name(out, Kind == K2612 || Kind == K2203 ? "FM" : "FM", fm_logical(i) + 1);
    } else if (i < fm_count() + 3) {
      put_name(out, "SSG", i - fm_count() + 1);
    } else if (Kind != K2203 && i < fm_count() + 9) {
      put_name(out, Kind == K2608 ? "Rhythm" : "ADPCM-A", i - fm_count() - 3 + 1);
    } else {
      put_name(out, "ADPCM-B", 0);
      out[7] = 0;
    }
  }

  void voice(int i, VoiceInfo *v) const override {
    v->key = false;
    v->no_key = false;
    v->note = -1;
    v->level = 0;
    v->tone = -1;
    if (i < fm_count()) {
      const int c = fm_logical(i);
      const int port = c / 3, ch = c % 3;
      if (Kind == K2612 && c == 5 && (reg_[0][0x2b] & 0x80)) {  // the DAC
        v->no_key = true;
        v->level = pulse_[5];
        v->key = pulse_[5] > 0;
        return;
      }
      v->key = key_[i];
      const unsigned hi = reg_[port][0xa4 + ch], lo = reg_[port][0xa0 + ch];
      const unsigned fnum = ((hi & 7) << 8) | lo, block = (hi >> 3) & 7;
      v->note = note_of((double)fnum * ldexp(1.0, (int)block - 1) * ((double)clock / fm_div()) / 1048576.0);
      const unsigned car = carrier_slots(reg_[port][0xb0 + ch]);
      unsigned tl = 127;
      for (unsigned k = 0; k < 4; k++) {
        if (!(car & (1u << k))) continue;
        const unsigned t = reg_[port][0x40 + ch + 4 * k] & 0x7f;
        if (t < tl) tl = t;
      }
      v->level = v->key ? tl_level(tl, 127) : 0;
      return;
    }
    const int s = i - fm_count();
    if (s < 3) {  // the SSG
      const unsigned vol = reg_[0][8 + s] & 0x1f;
      const unsigned mixer = reg_[0][7];
      const bool tone_on = !(mixer & (1u << s)), noise_on = !(mixer & (8u << s));
      const unsigned period = (reg_[0][2 * s] | ((reg_[0][2 * s + 1] & 15) << 8));
      const unsigned level = vol & 0x10 ? 12 : (vol & 15);
      v->key = level != 0 && (tone_on || noise_on);
      v->no_key = !tone_on;
      if (tone_on) v->note = note_of((double)clock / ssg_div() / 16.0 / (period ? period : 1));
      v->level = level == 0 ? 0 : (int)(kLevelMax * exp2(((int)level - 15) * 0.5));
      if (!v->key) v->level = 0;
      return;
    }
    v->no_key = true;
    v->level = pulse_[i];
    v->key = pulse_[i] > 0;
  }

  void set_silenced(uint32_t mask) override {
    silenced = mask;
    for (int i = 0; i < fm_count(); i++) {
      if (!(mask & (1u << i))) continue;
      const int c = fm_logical(i);
      chip_.write(0, 0x28);
      chip_.write(1, (uint8_t)(c < 3 ? c : c + 1));  // all slots off
      key_[i] = false;
    }
    if (Kind != K2612) {
      for (int s = 0; s < 3; s++) {
        chip_.write(0, (uint8_t)(8 + s));
        chip_.write(1, (mask & (1u << (ssg_base() + s))) ? 0 : reg_[0][8 + s]);
      }
    }
    for (int i = 0; i < voice_count(); i++)
      if ((mask & (1u << i)) && i >= fm_count() + 3) pulse_[i] = 0;
  }

  void decay(uint32_t frames) override {
    const double f = exp2(-(double)frames / (0.25 * SAMPLE_RATE));
    for (int i = 0; i < 24; i++) pulse_[i] = (int)(pulse_[i] * f);
  }

 protected:
  void next(int32_t *l, int32_t *r) override {
    typename Chip::output_data o;
    chip_.generate(&o, 1);
    if (Kind == K2612) {
      *l = o.data[0];
      *r = o.data[1];
    } else if (Kind == K2203) {
      *l = *r = o.data[0] + (int32_t)((o.data[1] + o.data[2] + o.data[3]) * kSsgGain);
    } else {
      *l = o.data[0] + (int32_t)(o.data[2] * kSsgGain);
      *r = o.data[1] + (int32_t)(o.data[2] * kSsgGain);
    }
  }

 private:
  void set_fidelity() {
    if constexpr (Kind != K2612) chip_.set_fidelity(ymfm::OPN_FIDELITY_MIN);
  }
  int fm_count() const { return Kind == K2612 ? 6 : Kind == K2203 ? 3 : Kind == K2608 ? 6 : 4; }
  // voice index -> the channel 0..5 of the chip (the YM2610 has the channels 1, 2, 5 and 6 of the six)
  int fm_logical(int i) const {
    if (Kind == K2610) {
      static const int map[4] = {1, 2, 4, 5};
      return map[i & 3];
    }
    return i;
  }
  int voice_of_keyon(unsigned code) const {
    int c;
    if (code < 3) c = (int)code;
    else if (code >= 4 && code < 7) c = (int)code - 1;
    else return -1;
    if (Kind == K2203) return c < 3 ? c : -1;
    if (Kind == K2610) {
      for (int i = 0; i < 4; i++)
        if (fm_logical(i) == c) return i;
      return -1;
    }
    return c;
  }
  int ssg_base() const { return fm_count(); }
  int rhythm_base() const { return fm_count() + 3; }
  int delta_voice() const { return fm_count() + 9; }
  double fm_div() const { return Kind == K2203 ? 72.0 : 144.0; }
  double ssg_div() const { return Kind == K2203 ? 2.0 : 4.0; }

  Host host_;
  Chip chip_;
  bool ok_ = true;
  uint8_t reg_[2][256];
  bool key_[8] = {false, false, false, false, false, false, false, false};
  int pulse_[24];
};

// ---------------------------------------------------------------- YM2151 (OPM)

class Opm : public FmBase {
 public:
  Opm(const ChipSpec &spec, const Song &) : chip_(host_) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    chip_.reset();
    set_rate(chip_.sample_rate(clock));
    memset(reg_, 0, sizeof(reg_));
  }
  bool ok() const { return native_ >= 1000 && native_ <= 400000; }

  void write(unsigned, unsigned reg, unsigned val) override {
    reg &= 0xff;
    val &= 0xff;
    if (reg == 0x08) {
      const unsigned c = val & 7;
      key_[c] = ((val >> 3) & 15) != 0;
      if (silenced & (1u << c)) val &= 7;
    }
    reg_[reg] = (uint8_t)val;
    chip_.write(0, (uint8_t)reg);
    chip_.write(1, (uint8_t)val);
  }
  int voice_count() const override { return 8; }
  void voice_name(int i, char *out) const override { put_name(out, "FM", i + 1); }
  void voice(int i, VoiceInfo *v) const override {
    v->key = key_[i];
    v->no_key = false;
    v->tone = -1;
    static const int semis[16] = {1, 2, 3, 3, 4, 5, 6, 6, 7, 8, 9, 9, 10, 11, 12, 12};
    const unsigned kc = reg_[0x28 + i];
    // KC is relative to 3.579545 MHz (A4 is octave 4, note 10)
    const int n = (int)((kc >> 4) & 7) * 12 + semis[kc & 15];
    const int shift = (int)floor(12.0 * log2((double)clock / 3579545.0) + 0.5);
    v->note = n + shift >= 0 && n + shift <= 131 ? n + shift : -1;
    const unsigned car = carrier_slots(reg_[0x20 + i]);
    unsigned tl = 127;
    for (unsigned k = 0; k < 4; k++) {
      if (!(car & (1u << k))) continue;
      const unsigned t = reg_[0x60 + i + 8 * k] & 0x7f;
      if (t < tl) tl = t;
    }
    v->level = v->key ? tl_level(tl, 127) : 0;
  }
  void set_silenced(uint32_t mask) override {
    silenced = mask;
    for (int c = 0; c < 8; c++) {
      if (!(mask & (1u << c))) continue;
      chip_.write(0, 0x08);
      chip_.write(1, (uint8_t)c);
      key_[c] = false;
    }
  }

 protected:
  void next(int32_t *l, int32_t *r) override {
    ymfm::ym2151::output_data o;
    chip_.generate(&o, 1);
    *l = o.data[0];
    *r = o.data[1];
  }

 private:
  Host host_;
  ymfm::ym2151 chip_;
  uint8_t reg_[256];
  bool key_[8] = {false, false, false, false, false, false, false, false};
};

// ---------------------------------------------------------------- the OPL family: YM3812, YM3526, Y8950, YMF262

enum OplKind { K3812, K3526, K8950, K262 };

const uint8_t kOplOps[9] = {0, 1, 2, 8, 9, 10, 16, 17, 18};

template <class Chip, OplKind Kind>
class Opl : public FmBase {
 public:
  Opl(const ChipSpec &spec, const Song &song) : chip_(host_) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    ok_ = true;
    if (Kind == K8950) {
      ok_ = host_.make_ram(song.rom_b, song.rom_b_len);
    }
    chip_.reset();
    set_rate(chip_.sample_rate(clock));
    memset(reg_, 0, sizeof(reg_));
  }
  bool ok() const { return ok_ && native_ >= 1000 && native_ <= 400000; }

  void write(unsigned port, unsigned reg, unsigned val) override {
    port &= Kind == K262 ? 1 : 0;
    reg &= 0xff;
    val &= 0xff;
    unsigned send = val;
    if (reg >= 0xb0 && reg <= 0xb8) {
      const int v = (int)(reg - 0xb0) + (int)port * 9;
      key_[v] = (val & 0x20) != 0;
      if (silenced & (1u << v)) send &= ~0x20u;
    }
    if (port == 0 && reg == 0xbd) {
      rhythm_ = (val & 0x20) != 0;
      send = val & ~rhythm_mask();
    }
    reg_[port][reg] = (uint8_t)val;
    chip_.write(port * 2, (uint8_t)reg);
    chip_.write(port * 2 + 1, (uint8_t)send);
  }
  int voice_count() const override { return Kind == K262 ? 18 : 9; }
  void voice_name(int i, char *out) const override {
    if (rhythm_ && i >= 6 && i < 9) {
      static const char *const names[3] = {"BD", "SD HH", "TOM CYM"};
      const char *s = names[i - 6];
      int k = 0;
      while (*s) out[k++] = *s++;
      out[k] = 0;
      return;
    }
    put_name(out, "FM", i + 1);
  }
  void voice(int i, VoiceInfo *v) const override {
    const int port = i / 9, c = i % 9;
    v->no_key = false;
    v->tone = -1;
    v->note = -1;
    v->level = 0;
    if (port == 0 && rhythm_ && c >= 6) {
      v->no_key = true;
      const unsigned bd = reg_[0][0xbd];
      v->key = c == 6 ? (bd & 0x10) != 0 : c == 7 ? (bd & 0x09) != 0 : (bd & 0x06) != 0;
      v->level = v->key ? tl_level(reg_[0][0x43 + kOplOps[c]] & 0x3f, 64) : 0;
      return;
    }
    v->key = key_[i];
    const unsigned hi = reg_[port][0xb0 + c], lo = reg_[port][0xa0 + c];
    const unsigned fnum = ((hi & 3) << 8) | lo, block = (hi >> 2) & 7;
    v->note = note_of((double)fnum * ldexp(1.0, (int)block) * (double)native_ / 1048576.0);
    unsigned tl = reg_[port][0x43 + kOplOps[c]] & 0x3f;
    if (reg_[port][0xc0 + c] & 1) {
      const unsigned m = reg_[port][0x40 + kOplOps[c]] & 0x3f;
      if (m < tl) tl = m;
    }
    v->level = v->key ? tl_level(tl, 64) : 0;
  }
  void set_silenced(uint32_t mask) override {
    silenced = mask;
    for (int i = 0; i < voice_count(); i++) {
      if (!(mask & (1u << i))) continue;
      const int port = i / 9, c = i % 9;
      chip_.write(port * 2, (uint8_t)(0xb0 + c));
      chip_.write(port * 2 + 1, (uint8_t)(reg_[port][0xb0 + c] & ~0x20u));
      key_[i] = false;
    }
    if (rhythm_) {
      chip_.write(0, 0xbd);
      chip_.write(1, (uint8_t)(reg_[0][0xbd] & ~rhythm_mask()));
    }
  }

 protected:
  void next(int32_t *l, int32_t *r) override {
    typename Chip::output_data o;
    chip_.generate(&o, 1);
    mix_outputs<Chip>(o, l, r);
  }

 private:
  // the bits of register 0xbd of the silenced rhythm voices
  unsigned rhythm_mask() const {
    unsigned m = 0;
    if (silenced & (1u << 6)) m |= 0x10;
    if (silenced & (1u << 7)) m |= 0x09;
    if (silenced & (1u << 8)) m |= 0x06;
    return m;
  }

  Host host_;
  Chip chip_;
  bool ok_ = true;
  uint8_t reg_[2][256];
  bool key_[18] = {};
  bool rhythm_ = false;
};

// ---------------------------------------------------------------- YM2413 (OPLL)

class Opll : public FmBase {
 public:
  Opll(const ChipSpec &spec, const Song &) : chip_(host_) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    chip_.reset();
    set_rate(chip_.sample_rate(clock));
    memset(reg_, 0, sizeof(reg_));
  }
  bool ok() const { return native_ >= 1000 && native_ <= 400000; }

  void write(unsigned, unsigned reg, unsigned val) override {
    reg &= 0xff;
    val &= 0xff;
    unsigned send = val;
    if (reg >= 0x20 && reg <= 0x28) {
      const int c = (int)reg - 0x20;
      key_[c] = (val & 0x10) != 0;
      if (silenced & (1u << c)) send &= ~0x10u;
    }
    if (reg == 0x0e) {
      rhythm_ = (val & 0x20) != 0;
      send = val & ~rhythm_mask();
    }
    if (reg < 64) reg_[reg] = (uint8_t)val;
    chip_.write(0, (uint8_t)reg);
    chip_.write(1, (uint8_t)send);
  }
  int voice_count() const override { return 9; }
  void voice_name(int i, char *out) const override {
    if (rhythm_ && i >= 6) {
      static const char *const names[3] = {"BD", "SD HH", "TOM CYM"};
      const char *s = names[i - 6];
      int k = 0;
      while (*s) out[k++] = *s++;
      out[k] = 0;
      return;
    }
    put_name(out, "FM", i + 1);
  }
  void voice(int i, VoiceInfo *v) const override {
    v->no_key = false;
    v->tone = (reg_[0x30 + i] >> 4) & 15;
    v->note = -1;
    unsigned vol = reg_[0x30 + i] & 15;
    if (rhythm_ && i >= 6) {
      v->no_key = true;
      v->tone = -1;
      const unsigned r = reg_[0x0e];
      v->key = i == 6 ? (r & 0x10) != 0 : i == 7 ? (r & 0x09) != 0 : (r & 0x06) != 0;
      vol = i == 6 ? reg_[0x36] & 15 : i == 7 ? reg_[0x37] & 15 : reg_[0x38] & 15;
    } else {
      v->key = key_[i];
      const unsigned fnum = ((reg_[0x20 + i] & 1) << 8) | reg_[0x10 + i], block = (reg_[0x20 + i] >> 1) & 7;
      v->note = note_of((double)fnum * ldexp(1.0, (int)block) * (double)native_ / 524288.0);
    }
    v->level = v->key ? (int)(kLevelMax * exp2(-0.5 * (double)vol)) : 0;
  }
  void set_silenced(uint32_t mask) override {
    silenced = mask;
    for (int c = 0; c < 9; c++) {
      if (!(mask & (1u << c))) continue;
      chip_.write(0, (uint8_t)(0x20 + c));
      chip_.write(1, (uint8_t)(reg_[0x20 + c] & ~0x10u));
      key_[c] = false;
    }
    if (rhythm_) {
      chip_.write(0, 0x0e);
      chip_.write(1, (uint8_t)(reg_[0x0e] & ~rhythm_mask()));
    }
  }

 protected:
  void next(int32_t *l, int32_t *r) override {
    ymfm::ym2413::output_data o;
    chip_.generate(&o, 1);
    // the YM2413 has two outputs: the melodic channels and the rhythm. Both are the one sound.
    *l = *r = o.data[0] + o.data[1];
  }

 private:
  unsigned rhythm_mask() const {
    unsigned m = 0;
    if (silenced & (1u << 6)) m |= 0x10;
    if (silenced & (1u << 7)) m |= 0x09;
    if (silenced & (1u << 8)) m |= 0x06;
    return m;
  }
  Host host_;
  ymfm::ym2413 chip_;
  uint8_t reg_[64];
  bool key_[9] = {};
  bool rhythm_ = false;
};

// ---------------------------------------------------------------- the PSGs: the chip's own clock, averaged down to the output rate

// Both PSGs are square-wave counters at a fraction of the clock; the sum of the ticks that fall in an output frame, divided by their
// number, is the frame (the average is the filter: it has none of the aliasing that picking one tick would).
class PsgBase : public ChipBase {
 public:
  void set_native(uint32_t native) {
    step_ = ((uint64_t)native << 16) / SAMPLE_RATE;
    if (step_ == 0) step_ = 1;
  }
  void render1(int32_t *l, int32_t *r) override {
    acc_ += step_;
    const uint32_t n = (uint32_t)(acc_ >> 16);
    acc_ &= 0xffff;
    int64_t sl = 0, sr = 0;
    for (uint32_t i = 0; i < n; i++) {
      int32_t a, b;
      tick(&a, &b);
      sl += a;
      sr += b;
    }
    if (n) {
      last_l_ = (int32_t)(sl / n);
      last_r_ = (int32_t)(sr / n);
    }
    if (pan == PAN_LEFT) {
      *l += last_l_ + last_r_;
    } else if (pan == PAN_RIGHT) {
      *r += last_l_ + last_r_;
    } else {
      *l += last_l_;
      *r += last_r_;
    }
  }

 protected:
  virtual void tick(int32_t *l, int32_t *r) = 0;
  uint64_t step_ = 1;
  uint64_t acc_ = 0;
  int32_t last_l_ = 0, last_r_ = 0;
};

// The Texas Instruments SN76489 (the Sega PSG): three tone counters and a noise generator, one 4-bit attenuator each (2 dB a step, 15 is off).
// The tone counter counts down at clock/16 and toggles at zero, so the tone is clock/(32 n); the noise is a linear feedback shift register
// that shifts when the noise flip-flop rises, at the tone counter of 16, 32 or 64 ticks or the third tone's.
class Sn76489 : public PsgBase {
 public:
  Sn76489(const ChipSpec &spec) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    fb_ = spec.sn_feedback ? spec.sn_feedback : 9;
    width_ = spec.sn_width ? spec.sn_width : 16;
    zero_is_0x400_ = (spec.sn_flags & 1) != 0;
    negate_ = (spec.sn_flags & 2) != 0;
    stereo_enabled_ = (spec.sn_flags & 4) == 0;
    divider_ = (spec.sn_flags & 8) ? 1 : 8;  // the header's "/8 clock divider" flag: with it off the counters run at clock/2 and not at clock/16
    native_ = divider_ == 1 ? clock / 2 : clock / 16;
    set_native(native_);
    for (int i = 0; i < 4; i++) vol_[i] = 15;
    for (int i = 0; i < 3; i++) {
      tone_[i] = 0;
      cnt_[i] = 1;
      out_[i] = 1;
    }
    noise_ctl_ = 0;
    lfsr_ = 1u << (width_ - 1);
    ncnt_ = 16;
    nff_ = 1;
    stereo_ = 0xff;
    for (int a = 0; a < 15; a++) amp_[a] = (int)(3500.0 * pow(10.0, -a / 10.0));
    amp_[15] = 0;
  }

  void write(unsigned port, unsigned, unsigned val) override {
    val &= 0xff;
    if (port == 1) {  // the Game Gear's stereo register
      stereo_ = (uint8_t)val;
      return;
    }
    if (val & 0x80) {
      latch_ = (val >> 4) & 7;
      const unsigned d = val & 15;
      if (latch_ & 1) set_vol(latch_ >> 1, d);
      else if (latch_ == 6) set_noise(d);
      else tone_[latch_ >> 1] = (uint16_t)((tone_[latch_ >> 1] & 0x3f0) | d);
    } else {
      if (latch_ & 1) {
        set_vol(latch_ >> 1, val & 15);
      } else if (latch_ == 6) {
        set_noise(val & 15);
      } else {
        const int t = latch_ >> 1;
        tone_[t] = (uint16_t)((tone_[t] & 0x00f) | ((val & 0x3f) << 4));
      }
    }
  }
  int voice_count() const override { return 4; }
  void voice_name(int i, char *out) const override {
    if (i == 3) {
      const char *s = "Noise";
      int k = 0;
      while (*s) out[k++] = *s++;
      out[k] = 0;
    } else {
      put_name(out, "Tone", i + 1);
    }
  }
  void voice(int i, VoiceInfo *v) const override {
    v->tone = -1;
    v->note = -1;
    v->no_key = i == 3;
    const unsigned a = vol_[i];
    v->key = a != 15;
    v->level = a == 15 ? 0 : (int)(kLevelMax * pow(10.0, -(double)a / 10.0));
    if (i < 3 && v->key) {
      const unsigned n = tone_[i] ? tone_[i] : 1;
      v->note = note_of((double)clock / (divider_ == 1 ? 4.0 : 32.0) / n);
    }
  }
  void set_silenced(uint32_t mask) override { silenced = mask; }

 protected:
  void tick(int32_t *l, int32_t *r) override {
    for (int i = 0; i < 3; i++) {
      if (--cnt_[i] <= 0) {
        cnt_[i] = period(i);
        out_[i] ^= 1;
      }
    }
    if (--ncnt_ <= 0) {
      ncnt_ = (noise_ctl_ & 3) == 3 ? period(2) : (16 << (noise_ctl_ & 3));
      nff_ ^= 1;
      if (nff_) {
        const unsigned fbit = (noise_ctl_ & 4) ? (unsigned)__builtin_parity(lfsr_ & fb_) : (lfsr_ & 1);
        lfsr_ = (lfsr_ >> 1) | (fbit << (width_ - 1));
      }
    }
    int32_t sl = 0, sr = 0;
    for (int i = 0; i < 4; i++) {
      if (silenced & (1u << i)) continue;
      const int bit = i < 3 ? out_[i] : (int)(lfsr_ & 1);
      int a = amp_[vol_[i]];
      if (negate_) a = -a;
      const int s = bit ? a : -a;
      const bool left = !stereo_enabled_ || (stereo_ & (0x10 << i));
      const bool right = !stereo_enabled_ || (stereo_ & (0x01 << i));
      if (left) sl += s;
      if (right) sr += s;
    }
    *l = sl;
    *r = sr;
  }

 private:
  int period(int i) const {
    const unsigned n = tone_[i];
    return n ? (int)n : (zero_is_0x400_ ? 0x400 : 1);
  }
  void set_vol(int i, unsigned d) { vol_[i] = (uint8_t)(silenced & (1u << i) ? vol_[i] : d); }
  void set_noise(unsigned d) {
    noise_ctl_ = (uint8_t)d;
    lfsr_ = 1u << (width_ - 1);
  }

  uint16_t fb_;
  uint8_t width_;
  bool zero_is_0x400_, negate_, stereo_enabled_;
  uint8_t divider_;
  uint32_t native_;
  uint8_t vol_[4];
  uint16_t tone_[3];
  int cnt_[3];
  int out_[3];
  uint8_t noise_ctl_;
  uint32_t lfsr_;
  int ncnt_;
  int nff_;
  uint8_t stereo_;
  int latch_ = 0;
  int amp_[16];
};

// The General Instrument AY-3-8910 (and the YM2149): three tone counters, a noise counter (a 17-bit shift register), a mixer, an envelope.
// Everything is driven at clock/8: the tone toggles every `period` ticks (clock/(16 period)), the noise shifts every two noise-periods of
// ticks, the envelope takes a step every two envelope-periods of ticks.
class Ay8910 : public PsgBase {
 public:
  Ay8910(const ChipSpec &spec) {
    type = spec.type;
    inst = spec.inst;
    pan = spec.pan;
    clock = spec.clock;
    native_ = clock / 8;
    set_native(native_);
    memset(reg_, 0, sizeof(reg_));
    for (int i = 0; i < 3; i++) {
      cnt_[i] = 0;
      out_[i] = 0;
    }
    ncnt_ = 0;
    lfsr_ = 1;
    ecnt_ = 0;
    epos_ = 0;
    eup_ = false;
    ehold_ = false;
    eval_ = 0;
    for (int v = 1; v < 16; v++) amp_[v] = (int)(3500.0 * exp2((v - 15) * 0.5));
    amp_[0] = 0;
  }

  void write(unsigned, unsigned reg, unsigned val) override {
    reg &= 15;
    val &= 0xff;
    static const uint8_t keep[16] = {0xff, 0x0f, 0xff, 0x0f, 0xff, 0x0f, 0x1f, 0xff, 0x1f, 0x1f, 0x1f, 0xff, 0xff, 0x0f, 0xff, 0xff};
    val &= keep[reg];
    reg_[reg] = (uint8_t)val;
    if (reg == 13) start_envelope();
  }
  int voice_count() const override { return 3; }
  void voice_name(int i, char *out) const override { put_name(out, "Tone", i + 1); }
  void voice(int i, VoiceInfo *v) const override {
    v->tone = -1;
    v->note = -1;
    const unsigned mixer = reg_[7];
    const bool tone_on = !(mixer & (1u << i)), noise_on = !(mixer & (8u << i));
    const unsigned vol = reg_[8 + i];
    const unsigned level = vol & 0x10 ? 12 : (vol & 15);
    v->key = level != 0 && (tone_on || noise_on);
    v->no_key = !tone_on;
    v->level = v->key ? (int)(kLevelMax * exp2(((int)level - 15) * 0.5)) : 0;
    if (tone_on) {
      const unsigned period = reg_[2 * i] | ((reg_[2 * i + 1] & 15) << 8);
      v->note = note_of((double)clock / 16.0 / (period ? period : 1));
    }
  }
  void set_silenced(uint32_t mask) override { silenced = mask; }

 protected:
  void tick(int32_t *l, int32_t *r) override {
    for (int i = 0; i < 3; i++) {
      const unsigned p = reg_[2 * i] | ((reg_[2 * i + 1] & 15) << 8);
      if (++cnt_[i] >= (int)(p ? p : 1)) {
        cnt_[i] = 0;
        out_[i] ^= 1;
      }
    }
    const unsigned np = reg_[6] & 31;
    if (++ncnt_ >= (int)(2 * (np ? np : 1))) {
      ncnt_ = 0;
      const unsigned bit = (lfsr_ ^ (lfsr_ >> 3)) & 1;
      lfsr_ = (lfsr_ >> 1) | (bit << 16);
    }
    const unsigned ep = reg_[11] | (reg_[12] << 8);
    if (!ehold_ && ++ecnt_ >= (int)(2 * (ep ? ep : 1))) {
      ecnt_ = 0;
      step_envelope();
    }
    int32_t s = 0;
    for (int i = 0; i < 3; i++) {
      if (silenced & (1u << i)) continue;
      const unsigned mixer = reg_[7];
      const int t = (mixer & (1u << i)) ? 1 : out_[i];
      const int n = (mixer & (8u << i)) ? 1 : (int)(lfsr_ & 1);
      if (!(t & n)) continue;
      const unsigned v = reg_[8 + i];
      s += amp_[v & 0x10 ? eval_ : (v & 15)];
    }
    *l = *r = s - (int32_t)0;  // unipolar sum: the DC is taken out below
    *l -= dc();
    *r -= dc();
  }

 private:
  int dc() const {
    // the half of the loudest the channels that are on could add: a square wave centred on zero
    int32_t s = 0;
    for (int i = 0; i < 3; i++) {
      if (silenced & (1u << i)) continue;
      const unsigned mixer = reg_[7];
      if ((mixer & (1u << i)) && (mixer & (8u << i))) {  // a channel with the tone and the noise both off is a constant level
        const unsigned v = reg_[8 + i];
        s += amp_[v & 0x10 ? eval_ : (v & 15)] * 2;
        continue;
      }
      const unsigned v = reg_[8 + i];
      s += amp_[v & 0x10 ? eval_ : (v & 15)];
    }
    return s / 2;
  }
  void start_envelope() {
    const unsigned shape = reg_[13] & 15;
    eup_ = (shape & 4) != 0;
    epos_ = 0;
    ehold_ = false;
    ecnt_ = 0;
    eval_ = eup_ ? 0 : 15;
  }
  void step_envelope() {
    const unsigned shape = reg_[13] & 15;
    const bool cont = (shape & 8) != 0, alt = (shape & 2) != 0, hold = (shape & 1) != 0;
    epos_++;
    if (epos_ < 16) {
      eval_ = eup_ ? epos_ : 15 - epos_;
      return;
    }
    // a ramp is done
    if (!cont) {
      ehold_ = true;
      eval_ = 0;
    } else if (hold) {
      ehold_ = true;
      eval_ = alt ? (eup_ ? 0 : 15) : (eup_ ? 15 : 0);
    } else {
      if (alt) eup_ = !eup_;
      epos_ = 0;
      eval_ = eup_ ? 0 : 15;
    }
  }

  uint32_t native_;
  uint8_t reg_[16];
  int cnt_[3];
  int out_[3];
  int ncnt_;
  uint32_t lfsr_;
  int ecnt_;
  unsigned epos_;
  bool eup_, ehold_;
  unsigned eval_;
  int amp_[16];
};

template <class C>
ChipBase *finish(C *c) {
  if (!c->ok()) {
    delete c;
    return nullptr;
  }
  return c;
}

}  // namespace

ChipBase *make_chip(const ChipSpec &spec, const Song &song) {
  if (chip_rate(spec.type, spec.clock) == 0) return nullptr;
  switch (spec.type) {
    case T_YM2612: return finish(new (std::nothrow) Opn<ymfm::ym2612, K2612>(spec, song));
    case T_YM2203: return finish(new (std::nothrow) Opn<ymfm::ym2203, K2203>(spec, song));
    case T_YM2608: return finish(new (std::nothrow) Opn<ymfm::ym2608, K2608>(spec, song));
    case T_YM2610:
      if (spec.variant == 1) return finish(new (std::nothrow) Opn<ymfm::ym2610b, K2610>(spec, song));
      return finish(new (std::nothrow) Opn<ymfm::ym2610, K2610>(spec, song));
    case T_YM2151: return finish(new (std::nothrow) Opm(spec, song));
    case T_YM2413: return finish(new (std::nothrow) Opll(spec, song));
    case T_YM3812: return finish(new (std::nothrow) Opl<ymfm::ym3812, K3812>(spec, song));
    case T_YM3526: return finish(new (std::nothrow) Opl<ymfm::ym3526, K3526>(spec, song));
    case T_Y8950: return finish(new (std::nothrow) Opl<ymfm::y8950, K8950>(spec, song));
    case T_YMF262: return finish(new (std::nothrow) Opl<ymfm::ymf262, K262>(spec, song));
    case T_SN76489: return new (std::nothrow) Sn76489(spec);
    case T_AY8910: return new (std::nothrow) Ay8910(spec);
    default: return nullptr;
  }
}

}  // namespace vgm
