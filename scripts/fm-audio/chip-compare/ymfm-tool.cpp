// F2e-1: the ymfm side of the chip comparison (fm-music-viewer-f2e1-2026-11-14.md).
//
// Plays a trace (the same text file libopna-tool writes and reads: "fm-rtrace 1", "# key value" lines, then
// "<frame> <reg hex> <value hex>") into ymfm::ym2608 and writes PCM at the rate of the chip's FM part,
// 7987200 / 144 = 55466.67 Hz, one frame per FM sample, the same frames libopna-tool makes.
//
// ymfm runs at OPN_FIDELITY_MAX, the setting its own comment gives the best SSG: one output sample per 8 master
// clocks (998.4 kHz), the FM part repeated 18 times, the SSG part 4 times (the SSG makes a sample per 32 clocks,
// 249.6 kHz). To get back to the rate of the frame:
//   FM and ADPCM (data[0], data[1]): the first of the 18 repeats of each FM sample, which is the FM sample itself.
//   SSG (data[2]): the 249.6 kHz source (the first of its 4 repeats) is brought to 55466.67 Hz by a Kaiser-windowed
//                  sinc (cut-off 24 kHz). libopna does the same kind of thing with its own filter, so the two
//                  paths differ in the filter alone.
// The SSG is added to both sides as ymfm gives it (a gain of 1); ymfm has no mixing level for it of its own.
//
// Time inside a frame. A trace has no time between the writes of one frame (a driver on an emulator runs in no time), and
// libopna works with that: it keys a slot off at once and on again at its next envelope step, so that a key-off and a
// key-on in one frame retrigger the note. ymfm does what the chip does: a key state is looked at once per FM sample, so a
// key-off and a key-on that no sample comes between are one key-on that never stopped, and the note does not restart. On
// the real machine the driver cannot write that fast: the chip is busy for 32 x prescale clocks after a write (ymfm's
// ymfm_set_busy_end, 192 clocks = 24 output samples at this fidelity = 24 us) and the driver waits for it. --write-gap G
// makes ymfm do the same: every write takes G output samples (the chip keeps running through them), and a write that is
// due while the chip is still busy with the one before waits for it. G = 0 plays the trace as it is.
//
// Reads (ymfm_external_read) give the rhythm ROM image for ADPCM-A (8192 bytes, the same file libopna-tool takes)
// and a 256 KiB RAM for ADPCM-B; ADPCM-B writes go to that RAM.
//
// ymfm is the pinned commit (apps/fm-audio/engines.json), used as it is.
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "ymfm_opn.h"

namespace {

struct Host : ymfm::ymfm_interface {
    std::vector<uint8_t> rom = std::vector<uint8_t>(8192, 0);
    std::vector<uint8_t> ram = std::vector<uint8_t>(1 << 18, 0);
    uint8_t ymfm_external_read(ymfm::access_class type, uint32_t address) override {
        if (type == ymfm::ACCESS_ADPCM_A) return address < rom.size() ? rom[address] : 0;
        if (type == ymfm::ACCESS_ADPCM_B) return ram[address & (ram.size() - 1)];
        return 0;
    }
    void ymfm_external_write(ymfm::access_class type, uint32_t address, uint8_t data) override {
        if (type == ymfm::ACCESS_ADPCM_B) ram[address & (ram.size() - 1)] = data;
    }
};

double bessel_i0(double x) {
    double sum = 1, term = 1;
    for (int k = 1; k < 50; k++) {
        term *= (x / (2 * k)) * (x / (2 * k));
        sum += term;
    }
    return sum;
}

}  // namespace

int main(int argc, char **argv) {
    if (argc < 3) {
        std::fprintf(stderr, "ymfm-tool TRACE --frames N --pcm OUT [--rom FILE] [--ssg-gain G] [--write-gap OUTPUT_SAMPLES] [--trace-unit output]\n");
        return 2;
    }
    const char *trace_path = argv[1], *pcm_path = nullptr, *rom_path = nullptr;
    long frames = -1;
    double ssg_gain = 1.0;
    long write_gap = 0;
    bool unit_output = false;  // the time column of the trace is in output samples (8 clocks) and not in frames
    for (int i = 2; i < argc; i++) {
        if (!std::strcmp(argv[i], "--frames") && i + 1 < argc) frames = std::atol(argv[++i]);
        else if (!std::strcmp(argv[i], "--pcm") && i + 1 < argc) pcm_path = argv[++i];
        else if (!std::strcmp(argv[i], "--rom") && i + 1 < argc) rom_path = argv[++i];
        else if (!std::strcmp(argv[i], "--ssg-gain") && i + 1 < argc) ssg_gain = std::atof(argv[++i]);
        else if (!std::strcmp(argv[i], "--write-gap") && i + 1 < argc) write_gap = std::atol(argv[++i]);
        else if (!std::strcmp(argv[i], "--trace-unit") && i + 1 < argc) unit_output = !std::strcmp(argv[++i], "output");
        else return 2;
    }
    if (frames <= 0 || !pcm_path) return 2;

    Host host;
    if (rom_path) {
        FILE *f = std::fopen(rom_path, "rb");
        if (!f || std::fread(host.rom.data(), 1, 8192, f) != 8192) { std::fprintf(stderr, "ROM must be 8192 bytes\n"); return 2; }
        std::fclose(f);
    }
    ymfm::ym2608 chip(host);
    chip.set_fidelity(ymfm::OPN_FIDELITY_MAX);
    chip.reset();
    const uint32_t clock = 7987200;
    if (chip.sample_rate(clock) != clock / 8) { std::fprintf(stderr, "unexpected output rate\n"); return 2; }

    // The SSG source: raw samples at 249.6 kHz, 4.5 of them to a frame. Frame n looks at raw position 4.5 n
    // (+ a constant), with a window of +-HALF raw samples. Filled as the frames are made.
    const int HALF = 128;
    const double cutoff = 24000.0 / 249600.0;  // cycles per raw sample
    const double beta = 9.0;
    const double i0beta = bessel_i0(beta);
    std::vector<double> ssg_raw;
    ssg_raw.reserve(static_cast<size_t>(frames * 4.5) + 4 * HALF);
    std::vector<int32_t> fm_l(frames), fm_r(frames);

    FILE *f = std::fopen(trace_path, "r");
    if (!f) return 2;
    char line[256];
    bool head = true;
    unsigned long long t;
    unsigned reg, val;
    // The chip runs one output sample at a time (998.4 kHz); `pos` counts them. Only two things are kept: the FM
    // (and ADPCM) sample of each frame (the output at pos % 18 == 0, where the chip makes a new FM sample) and the SSG
    // raw samples (at pos % 4 == 0, where it makes a new one).
    ymfm::ym2608::output_data out[1];
    long pos = 0;
    const long end_pos = 18L * frames;
    auto run_to = [&](long target) {
        if (target > end_pos) target = end_pos;
        for (; pos < target; pos++) {
            chip.generate(out, 1);
            if (pos % 18 == 0) {
                fm_l[pos / 18] = out[0].data[0];
                fm_r[pos / 18] = out[0].data[1];
            }
            if (pos % 4 == 0) ssg_raw.push_back(out[0].data[2]);
        }
    };
    while (std::fgets(line, sizeof line, f)) {
        if (head) {
            if (std::strncmp(line, "fm-rtrace 1", 11)) { std::fprintf(stderr, "not a trace\n"); return 2; }
            head = false;
            continue;
        }
        if (line[0] == '#') continue;
        if (std::sscanf(line, "%llu %x %x", &t, &reg, &val) != 3) continue;
        // A trace of the PMD engine's ymfm core (harness pcm --trace) gives the output sample each write was made at, the gaps
        // between its writes included: that is played as it is (--write-gap 0).
        const long at = unit_output ? static_cast<long>(t) : 18L * static_cast<long>(t);
        if (at > 18L * frames) break;
        run_to(at);  // never back: a write that is late (the chip was busy) is made late
        if (pos >= end_pos) break;
        if (reg < 0x100) {
            chip.write_address(static_cast<uint8_t>(reg));
            chip.write_data(static_cast<uint8_t>(val));
        } else {
            chip.write_address_hi(static_cast<uint8_t>(reg));
            chip.write_data_hi(static_cast<uint8_t>(val));
        }
        run_to(pos + write_gap);
    }
    std::fclose(f);
    run_to(end_pos);

    // SSG: a window of the raw samples around each frame's centre. Raw sample k is held for the outputs 4k..4k+3, so its
    // middle is output 4k + 1.5; the frame n covers the outputs 18n..18n+17, its middle is 18n + 8.5. In units of raw
    // samples (index k at k * 4 + 1.5) the centre of frame n is (18 n + 8.5 - 1.5) / 4 = (18 n + 7) / 4. The fractional
    // part of that has only two values (n even and odd), so only two kernels are made. (An earlier version had 6.5, half
    // an output sample, 0.5 us, early: the comparison looks for a lag and does not see it, and it is the reason the SSG
    // hashes of expected/summary.json changed with this change.)
    std::vector<int16_t> pcm(static_cast<size_t>(frames) * 2);
    std::vector<double> kernel[2];
    long kernel_k0[2];
    for (int parity = 0; parity < 2; parity++) {
        const double centre = (18.0 * parity + 7.0) / 4.0;
        kernel_k0[parity] = static_cast<long>(std::floor(centre));
        kernel[parity].assign(2 * HALF, 0.0);
        double norm = 0;
        for (int i = 0; i < 2 * HALF; i++) {
            const long k = kernel_k0[parity] - HALF + 1 + i;
            const double x = static_cast<double>(k) - centre;
            const double w = x / HALF;
            if (w <= -1 || w >= 1) continue;
            const double win = bessel_i0(beta * std::sqrt(1 - w * w)) / i0beta;
            const double arg = 2 * M_PI * cutoff * x;
            const double s = std::fabs(arg) < 1e-12 ? 1.0 : std::sin(arg) / arg;
            kernel[parity][i] = 2 * cutoff * s * win;
            norm += kernel[parity][i];
        }
        for (double &h : kernel[parity]) h /= norm;  // a gain of one at DC
    }
    for (long n = 0; n < frames; n++) {
        const int parity = static_cast<int>(n & 1);
        // two frames are 9 raw samples: the centre of frame n is that of its parity plus 9 (n >> 1)
        const long base = 9 * (n >> 1) + kernel_k0[parity] - HALF + 1;
        double acc = 0;
        for (int i = 0; i < 2 * HALF; i++) {
            const long k = base + i;
            if (k < 0 || k >= static_cast<long>(ssg_raw.size())) continue;
            acc += kernel[parity][i] * ssg_raw[k];
        }
        double l = fm_l[n] + acc * ssg_gain, r = fm_r[n] + acc * ssg_gain;
        l = l > 32767 ? 32767 : (l < -32768 ? -32768 : l);
        r = r > 32767 ? 32767 : (r < -32768 ? -32768 : r);
        pcm[2 * n] = static_cast<int16_t>(std::lrint(l));
        pcm[2 * n + 1] = static_cast<int16_t>(std::lrint(r));
    }
    FILE *o = std::fopen(pcm_path, "wb");
    if (!o) return 2;
    std::fwrite(pcm.data(), 4, static_cast<size_t>(frames), o);
    std::fclose(o);
    return 0;
}
