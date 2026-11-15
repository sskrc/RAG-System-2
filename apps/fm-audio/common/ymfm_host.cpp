// The ymfm host of the PMD engine and the FMP engine (ymfm_host.h has the contract; fm-music-viewer-f2e3-2026-11-15.md the reasons).
//
// ymfm (BSD-3-Clause, Aaron Giles) is used as it is, from the pinned commit of engines.json: the chip class
// is derived from, nothing of ymfm is copied or patched. What is here is the host ymfm asks for (timers, busy,
// the outside memory), the order in which the parts of the chip are clocked and mixed (so that every channel
// can be metered and muted: ymfm's own generate() makes one sum), and the SSG in the two forms the engine offers.
#include "ymfm_host.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <vector>

// ymfm's OPN file is part of this one (ymfm_opn.cpp, from the pinned commit, is included, not copied, and not built on its
// own): the FM engine is a template whose members it instantiates, and the part this file calls directly (the output of one
// channel) needs them here, where a linker cannot be relied on to find a copy that the optimizer may have inlined away.
#include "ymfm_opn.cpp"

namespace {

constexpr uint64_t kNever = UINT64_MAX;
constexpr unsigned kFifoMask = YMFMH_FIFO_FRAMES - 1;
constexpr uint32_t kClockPerUnit = 8;
constexpr int kHalf = 128;                         // the window of the SSG filter: 2 * kHalf raw samples
constexpr unsigned kRawMask = 1023;                // ring of raw SSG samples (the window needs 256)
constexpr double kSsgCutoff = 24000.0 / 249600.0;  // cycles per raw sample
constexpr double kSsgBeta = 9.0;
constexpr double kSsgGain = 0.2;                   // ymfm's SSG is 13.98 dB louder than libopna's: this is what makes them equal
constexpr double kPi = 3.14159265358979323846;

// 98fmplayer's leveldata, without the atomics: the peak since the last read.
struct Level {
  unsigned level = 0;
  bool read = false;
  void update(unsigned v) {
    if (read || v > level) level = v;
    read = false;
  }
  unsigned take() {
    read = true;
    return level;
  }
};

unsigned magnitude(int32_t v) { return v < 0 ? 0u - static_cast<unsigned>(v) : static_cast<unsigned>(v); }

double bessel_i0(double x) {
  double sum = 1, term = 1;
  for (int k = 1; k < 50; k++) {
    term *= (x / (2 * k)) * (x / (2 * k));
    sum += term;
  }
  return sum;
}

// The chip, clocked one FM frame at a time by Host. ymfm's ym2608::generate() would make a sum of everything; this makes
// the same sum (the clocking is ym2608's: the FM engine every frame, ADPCM-A every third envelope step, ADPCM-B every
// frame, a 16-bit clamp at the end) a part at a time, to know the level of each and to be able to leave one out.
class Chip final : public ymfm::ym2608 {
 public:
  explicit Chip(ymfm::ymfm_interface &intf) : ym2608(intf) {}

  // The state of a chip as it was made and reset, kept, and put back at every load: ymfm's reset() leaves the
  // envelope counter, the LFO and the clock count where they were, so that a song would not sound the same after another.
  void remember_start() {
    reset();
    ymfm::ymfm_saved_state save(pristine_, true);
    save_restore(save);
  }

  void start_over() {
    ymfm::ymfm_saved_state load(pristine_, false);
    save_restore(load);
    mask = 0;
    drums_playing = 0;
    for (auto &l : fm_level) l = Level();
    for (auto &l : drum_level) l = Level();
    adpcm_level = Level();
  }

  unsigned channels() const { return ymfm::bitfield(m_irq_enable, 7) ? 6 : 3; }

  void frame(int32_t &left, int32_t &right) {
    const uint32_t fm_channels = channels() == 6 ? 0x3f : 0x07;
    const uint32_t env = m_fm.clock(fm_engine::ALL_CHANNELS);
    if (ymfm::bitfield(env, 0, 2) == 0) drums_playing &= ~m_adpcm_a.clock(ymfm::bitfield(env, 2) ? 0x0f : 0x3f);
    m_adpcm_b.clock();
    int32_t l = 0, r = 0;
    for (unsigned c = 0; c < 6; c++) {
      if (!((fm_channels >> c) & 1)) {
        fm_level[c].update(0);
        continue;
      }
      fm_engine::output_data one;
      one.clear();
      m_fm.output(one, 1, 32767, 1u << c);
      fm_level[c].update(std::max(magnitude(one.data[0]), magnitude(one.data[1])));
      if (!((mask >> c) & 1)) {
        l += one.data[0];
        r += one.data[1];
      }
    }
    for (unsigned d = 0; d < 6; d++) {
      fm_engine::output_data one;
      one.clear();
      if (rom_ok) m_adpcm_a.output(one, 1u << d);
      drum_level[d].update(std::max(magnitude(one.data[0]), magnitude(one.data[1])));
      if (!((mask >> (9 + d)) & 1)) {
        l += one.data[0];
        r += one.data[1];
      }
    }
    {
      fm_engine::output_data one;
      one.clear();
      m_adpcm_b.output(one, 1);
      adpcm_level.update(std::max(magnitude(one.data[0]), magnitude(one.data[1])));
      if (!((mask >> 15) & 1)) {
        l += one.data[0];
        r += one.data[1];
      }
    }
    left = std::clamp(l, -32768, 32767);
    right = std::clamp(r, -32768, 32767);
  }

  unsigned mask = 0;
  bool rom_ok = false;
  uint32_t drums_playing = 0;
  Level fm_level[6];
  Level drum_level[6];
  Level adpcm_level;

 private:
  std::vector<uint8_t> pristine_;
};

class Host final : public ymfm::ymfm_interface, public ymfm::ssg_override {
 public:
  Host() : chip_(*this), ymssg_(*this) {
    chip_.ssg_override(*this);
    chip_.remember_start();
    for (int parity = 0; parity < 2; parity++) {
      // The centre of the output frame n among the raw samples (k at output 4k + 1.5): (18 n + 7) / 4. Only n's parity
      // changes its fraction, so two kernels do. A Kaiser window, a gain of one at DC.
      const double centre = (18.0 * parity + 7.0) / 4.0;
      kernel_k0_[parity] = static_cast<long>(std::floor(centre));
      const double i0beta = bessel_i0(kSsgBeta);
      double norm = 0;
      for (int i = 0; i < 2 * kHalf; i++) {
        kernel_[parity][i] = 0.0;
        const long k = kernel_k0_[parity] - kHalf + 1 + i;
        const double x = static_cast<double>(k) - centre;
        const double w = x / kHalf;
        if (w <= -1 || w >= 1) continue;
        const double win = bessel_i0(kSsgBeta * std::sqrt(1 - w * w)) / i0beta;
        const double arg = 2 * kPi * kSsgCutoff * x;
        const double s = std::fabs(arg) < 1e-12 ? 1.0 : std::sin(arg) / arg;
        kernel_[parity][i] = 2 * kSsgCutoff * s * win;
        norm += kernel_[parity][i];
      }
      for (double &h : kernel_[parity]) h /= norm;
    }
  }

  // ---- ymfm_interface
  void ymfm_set_timer(uint32_t tnum, int32_t clocks) override {
    if (tnum > 1) return;
    timer_end_[tnum] = clocks < 0 ? kNever : unit_ + (static_cast<uint64_t>(clocks) + kClockPerUnit - 1) / kClockPerUnit;
  }
  void ymfm_set_busy_end(uint32_t clocks) override { busy_end_ = unit_ * kClockPerUnit + clocks; }
  bool ymfm_is_busy() override { return unit_ * kClockPerUnit < busy_end_; }
  void ymfm_update_irq(bool asserted) override { irq_ = asserted; }
  uint8_t ymfm_external_read(ymfm::access_class type, uint32_t address) override {
    if (type == ymfm::ACCESS_ADPCM_A) return (rom_ && address < YMFMH_ROM_SIZE) ? rom_[address] : 0;
    if (type == ymfm::ACCESS_ADPCM_B && ram_) return ram_[address & (YMFMH_RAM_SIZE - 1)];
    return 0;
  }
  void ymfm_external_write(ymfm::access_class type, uint32_t address, uint8_t data) override {
    if (type == ymfm::ACCESS_ADPCM_B && ram_) ram_[address & (YMFMH_RAM_SIZE - 1)] = data;
  }

  // ---- ssg_override: the chip's SSG registers go to the SSG the engine chose
  void ssg_reset() override {}
  uint8_t ssg_read(uint32_t reg) override { return reg < 0x10 ? ssg_regs_[reg] : 0xff; }
  void ssg_write(uint32_t reg, uint8_t data) override {
    if (reg >= 0x10) return;
    if (ssg_ == YMFMH_SSG_YMFM) {
      ymssg_.write(reg, data);
    } else if (hooks_.ssg_write) {
      hooks_.ssg_write(hooks_.user, reg, data);
    }
  }
  void ssg_prescale_changed() override {}

  // ---- the API
  void reset(const ymfmh_hooks *hooks, uint8_t *ram, const uint8_t *rom, unsigned ssg, uint32_t mix, unsigned mask) {
    hooks_ = hooks ? *hooks : ymfmh_hooks();
    ram_ = ram;
    rom_ = rom;
    ssg_ = ssg == YMFMH_SSG_YMFM ? YMFMH_SSG_YMFM : YMFMH_SSG_HOOK;
    ssg_gain_ = kSsgGain * (static_cast<double>(mix) / 65536.0);
    unit_ = 0;
    busy_end_ = 0;
    timer_end_[0] = timer_end_[1] = kNever;
    irq_ = false;
    in_irq_ = false;
    untimed_ = false;
    overrun_ = false;
    fm_next_ = 0;
    ssg_next_ = 0;
    fifo_w_ = fifo_r_ = mixed_ = 0;
    raw_count_ = 0;
    std::memset(regs_, 0, sizeof(regs_));
    std::memset(ssg_regs_, 0, sizeof(ssg_regs_));
    std::memset(delay_, 0, sizeof(delay_));
    std::memset(raw_, 0, sizeof(raw_));
    for (auto &l : ssg_level_) l = Level();
    chip_.rom_ok = rom != nullptr;
    ymssg_.reset();
    chip_.start_over();
    chip_.mask = mask & 0xffffu;
    ssg_mask_ = (mask >> 6) & 7u;
    // The reset armed or cancelled timers at time 0 and may have raised the IRQ line: neither is a request to the driver.
    timer_end_[0] = timer_end_[1] = kNever;
    irq_ = false;
  }

  void set_rom(const uint8_t *rom) {
    rom_ = rom;
    chip_.rom_ok = rom != nullptr;
  }
  void set_mask(unsigned mask) {
    chip_.mask = mask & 0xffffu;
    ssg_mask_ = (mask >> 6) & 7u;
  }
  void set_ssg_mix(uint32_t q16) { ssg_gain_ = kSsgGain * (static_cast<double>(q16) / 65536.0); }
  void set_untimed(int untimed) { untimed_ = untimed != 0; }

  void write(unsigned reg, unsigned val) {
    reg &= 0x1ff;
    val &= 0xff;
    if (overrun_) return;
    // The prescaler (0x2d to 0x2f) changes the length of a frame and of a timer's step: the time model here is fixed at
    // the PC-98's, and PMD never writes it. A song that pokes it is not obeyed.
    if (reg >= 0x2d && reg <= 0x2f) return;
    if (reg < 0x10) {
      flush();  // the SSG of the hook mixes the frames made so far with the registers as they were
      ssg_regs_[reg] = static_cast<uint8_t>(val);
    }
    regs_[reg] = static_cast<uint8_t>(val);
    if (reg == 0x10) {
      const uint32_t channels = val & 0x3f;
      if (val & 0x80) chip_.drums_playing &= ~channels;
      else chip_.drums_playing |= channels;
    }
    if (hooks_.trace) hooks_.trace(hooks_.user, unit_, reg, val);
    if (reg < 0x100) {
      chip_.write_address(static_cast<uint8_t>(reg));
      chip_.write_data(static_cast<uint8_t>(val));
    } else {
      chip_.write_address_hi(static_cast<uint8_t>(reg));
      chip_.write_data_hi(static_cast<uint8_t>(val));
    }
    if (!untimed_) run_to(unit_ + YMFMH_WRITE_GAP);
  }

  unsigned read(unsigned reg) const { return reg < 0x10 ? ssg_regs_[reg] : 0xffu; }

  unsigned status(int hi) {
    if (overrun_) return 0;
    return hi ? chip_.read_status_hi() : chip_.read_status();
  }

  int render(int16_t *out, unsigned frames) {
    if (overrun_) return -1;
    while (!overrun_ && fifo_w_ - fifo_r_ < frames) {
      const uint64_t need = frames - (fifo_w_ - fifo_r_);
      run_to(YMFMH_UNITS_PER_FRAME * (fm_next_ + need));
    }
    if (overrun_) return -1;
    flush();
    if (out) {
      for (unsigned i = 0; i < frames; i++) {
        const unsigned at = static_cast<unsigned>((fifo_r_ + i) & kFifoMask) * 2;
        out[2 * i] = fifo_[at];
        out[2 * i + 1] = fifo_[at + 1];
      }
    }
    fifo_r_ += frames;
    return 0;
  }

  unsigned level(unsigned which) {
    if (which < 6) return chip_.fm_level[which].take();
    if (which < 9) return ssg_level_[which - 6].take();
    if (which == 9) return chip_.adpcm_level.take();
    if (which < 16) return chip_.drum_level[which - 10].take();
    return 0;
  }
  unsigned drums_playing() const { return chip_.drums_playing & 0x3f; }
  const uint8_t *regs() const { return regs_; }
  unsigned channels() const { return chip_.channels(); }
  uint64_t units() const { return unit_; }

 private:
  // Brings the chip to time `target` (units): every FM frame, SSG sample and timer that falls before it is done, in order of
  // time; a timer that runs out calls the driver, whose writes call run_to again from inside.
  void run_to(uint64_t target) {
    for (;;) {
      if (overrun_) return;
      const uint64_t t_fm = YMFMH_UNITS_PER_FRAME * fm_next_;
      const uint64_t t_ssg = ssg_ == YMFMH_SSG_YMFM ? 4 * ssg_next_ : kNever;
      const uint64_t t_timer = std::min(timer_end_[0], timer_end_[1]);
      const uint64_t t = std::min(std::min(t_fm, t_ssg), t_timer);
      if (t >= target) break;
      if (t > unit_) unit_ = t;
      if (t_timer == t) {
        // A timer first: what the driver writes at this instant is for the frame that is made at it.
        for (uint32_t tn = 0; tn < 2; tn++) {
          if (timer_end_[tn] <= t) {
            timer_end_[tn] = kNever;
            m_engine->engine_timer_expired(tn);
          }
        }
        service_irq();
      } else if (t_fm == t) {
        step_fm();
      } else {
        step_ssg();
      }
    }
    if (unit_ < target) unit_ = target;
  }

  // The driver's interrupt, while the line is up. It is not entered from inside itself: a timer that runs out while the
  // driver is busy only sets the flag it reads (as the interrupt of the real machine is held off).
  void service_irq() {
    while (irq_ && !in_irq_ && !overrun_) {
      const uint64_t before = unit_;
      flush();
      in_irq_ = true;
      if (hooks_.interrupt) hooks_.interrupt(hooks_.user);
      in_irq_ = false;
      if (unit_ == before) break;  // it did nothing that takes time: asking again would not change the answer
    }
  }

  void step_fm() {
    int32_t l, r;
    chip_.frame(l, r);
    const uint64_t j = fm_next_++;
    if (ssg_ != YMFMH_SSG_YMFM) {
      push(l, r);
      return;
    }
    // ymfm's SSG is brought to the frame rate by a filter that looks 128 raw samples ahead: the PCM comes YMFMH_SSG_LAG
    // frames after the chip made it.
    delay_[j & 63] = {l, r};
    if (j < YMFMH_SSG_LAG) return;
    const uint64_t n = j - YMFMH_SSG_LAG;
    const int parity = static_cast<int>(n & 1);
    const long base = 9 * static_cast<long>(n >> 1) + kernel_k0_[parity] - kHalf + 1;
    double acc = 0;
    for (int i = 0; i < 2 * kHalf; i++) {
      const long k = base + i;
      if (k < 0 || static_cast<uint64_t>(k) >= raw_count_) continue;
      acc += kernel_[parity][i] * raw_[static_cast<unsigned>(k) & kRawMask];
    }
    const Frame fm = delay_[n & 63];
    double dl = fm.l + acc * ssg_gain_, dr = fm.r + acc * ssg_gain_;
    dl = dl > 32767 ? 32767 : (dl < -32768 ? -32768 : dl);
    dr = dr > 32767 ? 32767 : (dr < -32768 ? -32768 : dr);
    push(static_cast<int32_t>(std::nearbyint(dl)), static_cast<int32_t>(std::nearbyint(dr)));
  }

  void step_ssg() {
    ymssg_.clock();
    ymfm::ssg_engine::output_data o;
    o.clear();
    ymssg_.output(o);
    int32_t sum = 0;
    for (int c = 0; c < 3; c++) {
      // The meter of an SSG channel is in libopna's unit (the peak of what it plays, the DC taken out): ymfm's channel is a square from 0 up
      // (p-p = the table's amplitude), so its centred peak is half of that at the gain 0.2; 0.75 is the factor that
      // brings it to libopna's number at volume 15 (2457 against 2446; at volume 12 +4%, at 8 +9%, at 4 +18%: the
      // two tables differ at the low volumes, as the PCM does: fm-chip-cores-2026-11-15.md section 6).
      ssg_level_[c].update(static_cast<unsigned>(static_cast<double>(o.data[c]) * ssg_gain_ * 0.75));
      if (!((ssg_mask_ >> c) & 1)) sum += o.data[c];
    }
    // ymfm mixes the three to one with a factor of 2/3, in integers
    raw_[static_cast<unsigned>(ssg_next_) & kRawMask] = sum * 2 / 3;
    ssg_next_++;
    raw_count_ = ssg_next_;
  }

  void push(int32_t l, int32_t r) {
    if (fifo_w_ - fifo_r_ >= YMFMH_FIFO_FRAMES) {
      overrun_ = true;
      timer_end_[0] = timer_end_[1] = kNever;
      return;
    }
    const unsigned at = static_cast<unsigned>(fifo_w_ & kFifoMask) * 2;
    fifo_[at] = static_cast<int16_t>(l);
    fifo_[at + 1] = static_cast<int16_t>(r);
    fifo_w_++;
  }

  // Lets the caller add what it makes (the PPZ8, libopna's SSG) to the frames pushed since the last time.
  void flush() {
    if (mixed_ == fifo_w_ || !hooks_.mix_ext) {
      mixed_ = fifo_w_;
      return;
    }
    while (mixed_ < fifo_w_) {
      const unsigned at = static_cast<unsigned>(mixed_ & kFifoMask);
      const uint64_t left = fifo_w_ - mixed_;
      const uint64_t to_end = YMFMH_FIFO_FRAMES - at;
      const unsigned n = static_cast<unsigned>(std::min(left, to_end));
      hooks_.mix_ext(hooks_.user, &fifo_[at * 2], n);
      mixed_ += n;
    }
  }

  struct Frame {
    int32_t l, r;
  };

  Chip chip_;
  ymfm::ssg_engine ymssg_;
  ymfmh_hooks hooks_ = {};
  uint8_t *ram_ = nullptr;
  const uint8_t *rom_ = nullptr;
  unsigned ssg_ = YMFMH_SSG_HOOK;
  unsigned ssg_mask_ = 0;
  double ssg_gain_ = kSsgGain;
  uint64_t unit_ = 0;
  uint64_t busy_end_ = 0;  // in master clocks
  uint64_t timer_end_[2] = {kNever, kNever};
  bool irq_ = false;
  bool in_irq_ = false;
  bool untimed_ = false;
  bool overrun_ = false;
  uint64_t fm_next_ = 0;   // the next FM frame to make: it is made at unit 18 * fm_next_
  uint64_t ssg_next_ = 0;  // the next raw SSG sample: made at unit 4 * ssg_next_
  uint64_t raw_count_ = 0;
  uint64_t fifo_w_ = 0, fifo_r_ = 0, mixed_ = 0;
  uint8_t regs_[YMFMH_REGS] = {};
  uint8_t ssg_regs_[16] = {};
  Frame delay_[64] = {};
  int32_t raw_[kRawMask + 1] = {};
  int16_t fifo_[YMFMH_FIFO_FRAMES * 2] = {};
  double kernel_[2][2 * kHalf] = {};
  long kernel_k0_[2] = {};
  Level ssg_level_[3];
};

// One chip. Constructed when the module starts (its heap use is ymfm's own constructors', a few kilobytes): nothing in a
// call can fail to allocate.
Host g_host;

}  // namespace

extern "C" {

void ymfmh_reset(const struct ymfmh_hooks *hooks, uint8_t *ram, const uint8_t *rom, unsigned ssg, uint32_t ssg_mix_q16,
                 unsigned mask) {
  g_host.reset(hooks, ram, rom, ssg, ssg_mix_q16, mask);
}
void ymfmh_set_rom(const uint8_t *rom) { g_host.set_rom(rom); }
void ymfmh_set_mask(unsigned mask) { g_host.set_mask(mask); }
void ymfmh_set_ssg_mix(uint32_t q16) { g_host.set_ssg_mix(q16); }
void ymfmh_set_untimed(int untimed) { g_host.set_untimed(untimed); }
void ymfmh_write(unsigned reg, unsigned val) { g_host.write(reg, val); }
unsigned ymfmh_read(unsigned reg) { return g_host.read(reg); }
unsigned ymfmh_status(int hi) { return g_host.status(hi); }
int ymfmh_render(int16_t *out, unsigned frames) { return g_host.render(out, frames); }
unsigned ymfmh_level(unsigned which) { return g_host.level(which); }
unsigned ymfmh_drums_playing(void) { return g_host.drums_playing(); }
const uint8_t *ymfmh_regs(void) { return g_host.regs(); }
unsigned ymfmh_ssg_reg(unsigned reg) { return reg < 16 ? g_host.read(reg) : 0; }
unsigned ymfmh_fm_channels(void) { return g_host.channels(); }
uint64_t ymfmh_units(void) { return g_host.units(); }

}  // extern "C"
