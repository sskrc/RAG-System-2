"""Numbers for two renderings of the same trace: libopna (A) and ymfm (B).

NumPy is used here and nowhere else in the tool (the C/C++ cores and rtrace.py need only a compiler and the
standard library); the tests skip these functions when it is missing.

A rendering is an int16 array of shape (frames, 2) at the chip's FM rate (55466.67 Hz). `compare(a, b, seg)` takes
the frames [start, end) of both and returns a flat dict of numbers, every one rounded (so that the file with the
expected numbers does not move with the last bit of a library):

  silent_a / silent_b          the peak is 0 in that rendering
  peak_a / peak_b              the largest |sample| of the two channels
  dc_a / dc_b                  the mean of the mid signal before the DC is taken away (ymfm's SSG has one)
  rms_a / rms_b                the RMS of the mid signal (L+R)/2 with the DC taken away (analyze._dc_block); the
                               other numbers (but the peaks) are of that signal too
  level_db                     20 log10(rms_b / rms_a): how much louder ymfm is than libopna (negative: quieter)
  lr_db_a / lr_db_b            20 log10(rms L / rms R): the stereo balance of each
  corr0                        the correlation of the mid signals with no shift
  lag / corr_lag               the shift (in frames, -MAXLAG..MAXLAG; positive: B is late) with the largest
                               correlation, and that correlation
  blk_corr_med / blk_corr_p10  the correlation of blocks of 2048 frames, each at its own best shift within +-96 frames (the
                               shift moves a little when one core is late by a burst of writes), over the blocks that
                               have a signal: the median, and the 10th percentile (the worst tenth)
  blk_lag_med                  the median of those shifts
  blk_resid_db_med             the median of the blocks' residuals (the sample-by-sample difference after the best gain
                               and shift, 20 log10 sqrt(1 - c^2), -120 dB at the lowest it reports: a floor of -120)
  resid_db                     the residual (A minus the best-fitting gain times B, at the best lag) against A, in dB
                               (0 dB: nothing in common; -20 dB: the two agree to 10%)
  centroid_a / centroid_b      the spectral centroid of the average power spectrum, Hz
  peaks_a / peaks_b            the 5 largest spectral peaks (Hz), at least 3 bins apart
  peaks_match                  how many of A's 5 peaks have a peak of B within 2% (or 2 bins)
  band_rms_db / band_max_db    the difference of the two spectra in 1/3-octave bands between 100 Hz and 20 kHz:
                               the RMS of the differences (dB) and the largest one (bands with less than
                               -80 dB of the strongest band of the louder rendering are left out)
  env_corr                     the correlation of the two RMS envelopes (10 ms hops)
  env_db                       the mean |difference| of the two envelopes in dB, where both are within 50 dB of
                               their own peak
  t90_a / t90_b                the time in ms for the envelope to first reach 90% of its own peak (the attack)
  decay_ms_a / decay_ms_b      the time in ms from the envelope's peak to first falling to 10% of the peak
                               (the tail; None when it does not fall)
"""
from __future__ import annotations

import math

import numpy as np

RATE = 7987200 / 144.0
MAXLAG = 8
FFT = 8192
HOP_ENV = 555  # about 10 ms
BLOCK = 2048
BLOCK_LAG = 96


DC_WINDOW = 16384  # about 0.3 s: the moving average that is taken away (a high-pass of about 2 Hz)


def _dc_block(x: np.ndarray) -> np.ndarray:
    """x minus its centred moving average over DC_WINDOW frames (the edges use the nearest value). Both cores' outputs
    are measured after this: ymfm's SSG is positive-only (the real chip's coupling capacitor takes the DC away, libopna
    models it with a high-pass of its own, ymfm leaves it to the host), and a DC offset would count as level."""
    if len(x) == 0:
        return x
    w = min(DC_WINDOW, len(x))
    pad = w // 2
    padded = np.concatenate([np.full(pad, x[0]), x, np.full(w - pad, x[-1])])
    csum = np.concatenate([[0.0], np.cumsum(padded)])
    avg = (csum[w:w + len(x)] - csum[:len(x)]) / w
    return x - avg


def _mid(x: np.ndarray) -> np.ndarray:
    return (x[:, 0].astype(np.float64) + x[:, 1].astype(np.float64)) / 2.0


def _rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(x * x))) if len(x) else 0.0


def _db(ratio: float) -> float | None:
    if ratio <= 0 or not math.isfinite(ratio):
        return None
    return 20.0 * math.log10(ratio)


def _spectrum(x: np.ndarray) -> np.ndarray:
    """The average power spectrum (hann, 50% overlap) over the signal; the signal is padded to one window at least."""
    if len(x) < FFT:
        x = np.concatenate([x, np.zeros(FFT - len(x))])
    win = np.hanning(FFT)
    acc = np.zeros(FFT // 2 + 1)
    n = 0
    for s in range(0, len(x) - FFT + 1, FFT // 2):
        seg = x[s:s + FFT] * win
        acc += np.abs(np.fft.rfft(seg)) ** 2
        n += 1
    return acc / max(n, 1)


def _peaks(power: np.ndarray, count: int = 5) -> list[float]:
    """The largest spectral peaks: local maxima, at least 3 bins apart, above -60 dB of the largest."""
    if power.max() <= 0:
        return []
    floor = power.max() * 1e-6
    idx = [i for i in range(1, len(power) - 1) if power[i] > power[i - 1] and power[i] >= power[i + 1] and power[i] > floor]
    idx.sort(key=lambda i: -power[i])
    chosen: list[int] = []
    for i in idx:
        if all(abs(i - j) >= 3 for j in chosen):
            chosen.append(i)
        if len(chosen) == count:
            break
    return [round(i * RATE / FFT, 1) for i in sorted(chosen)]


def _centroid(power: np.ndarray) -> float | None:
    total = power.sum()
    if total <= 0:
        return None
    freqs = np.arange(len(power)) * RATE / FFT
    return float((freqs * power).sum() / total)


def _bands(power: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """1/3-octave band powers (dB) from 100 Hz to 20 kHz."""
    freqs = np.arange(len(power)) * RATE / FFT
    centres = 100.0 * 2.0 ** (np.arange(0, 25) / 3.0)
    centres = centres[centres <= 20000.0 / 2 ** (1 / 6)]
    out = []
    for c in centres:
        lo, hi = c / 2 ** (1 / 6), c * 2 ** (1 / 6)
        sel = (freqs >= lo) & (freqs < hi)
        out.append(power[sel].sum() if sel.any() else 0.0)
    return centres, np.array(out)


def _envelope(x: np.ndarray) -> np.ndarray:
    m = len(x) // HOP_ENV
    if m == 0:
        return np.zeros(0)
    return np.sqrt((x[:m * HOP_ENV].reshape(m, HOP_ENV) ** 2).mean(axis=1))


def _t90(env: np.ndarray) -> float | None:
    if len(env) == 0 or env.max() <= 0:
        return None
    i = int(np.argmax(env >= 0.9 * env.max()))
    return round(i * HOP_ENV * 1000.0 / RATE, 1)


def _decay(env: np.ndarray) -> float | None:
    if len(env) == 0 or env.max() <= 0:
        return None
    top = int(np.argmax(env))
    after = np.nonzero(env[top:] <= 0.1 * env.max())[0]
    if len(after) == 0:
        return None
    return round(int(after[0]) * HOP_ENV * 1000.0 / RATE, 1)


def _corr(x: np.ndarray, y: np.ndarray) -> float | None:
    if len(x) < 2 or x.std() == 0 or y.std() == 0:
        return None
    return float(np.corrcoef(x, y)[0, 1])


def _shift(x: np.ndarray, y: np.ndarray, lag: int) -> tuple[np.ndarray, np.ndarray]:
    """x[n] against y[n - lag]: positive lag, B (y) is late."""
    if lag >= 0:
        return x[lag:], y[:len(y) - lag]
    return x[:lag], y[-lag:]


def _block_corr(x: np.ndarray, y: np.ndarray) -> tuple[float | None, float | None, float | None, float | None]:
    """Blocks of BLOCK frames of x against y shifted by up to BLOCK_LAG, the best normalised cross-correlation of each."""
    n = (len(x) - 2 * BLOCK_LAG) // BLOCK
    if n < 1:
        return None, None, None, None
    best, lags = [], []
    loud = np.sqrt(np.mean(x * x)) * 0.05
    nfft = 1 << (BLOCK + BLOCK_LAG).bit_length()
    for i in range(n):
        s = BLOCK_LAG + i * BLOCK
        bx = x[s:s + BLOCK]
        if np.sqrt(np.mean(bx * bx)) < loud:
            continue
        seg = y[s - BLOCK_LAG:s + BLOCK + BLOCK_LAG]
        fx, fy = np.fft.rfft(bx, nfft), np.fft.rfft(seg, nfft)
        xc = np.fft.irfft(np.conj(fx) * fy, nfft)[:BLOCK + 2 * BLOCK_LAG]
        # xc[k] = sum bx[j] * seg[j + k], k = 0 .. 2*BLOCK_LAG (shift k - BLOCK_LAG); normalise by the energy of the window
        c2 = np.concatenate([[0.0], np.cumsum(seg * seg)])
        ex = float(np.sum(bx * bx))
        cands = []
        for k in range(2 * BLOCK_LAG + 1):
            ey = c2[k + BLOCK] - c2[k]
            if ey > 0 and ex > 0:
                cands.append((xc[k] / math.sqrt(ex * ey), k - BLOCK_LAG))
        if cands:
            c, k = max(cands)
            best.append(c)
            lags.append(k)
    if not best:
        return None, None, None, None
    # the residual of the best-fitting gain is sqrt(1 - c^2) of the block (the sample-by-sample difference, in dB)
    resid = [20 * math.log10(max(math.sqrt(max(1.0 - c * c, 0.0)), 1e-6)) for c in best]
    return float(np.median(best)), float(np.percentile(best, 10)), float(np.median(lags)), float(np.median(resid))


def _r(v: float | None, digits: int = 4) -> float | None:
    return None if v is None else round(float(v), digits)


def compare(a: np.ndarray, b: np.ndarray, seg: tuple[int, int] | None = None) -> dict:
    if seg is not None:
        a, b = a[seg[0]:seg[1]], b[seg[0]:seg[1]]
    out: dict = {}
    pa, pb = int(np.abs(a).max()) if a.size else 0, int(np.abs(b).max()) if b.size else 0
    out["peak_a"], out["peak_b"] = pa, pb
    out["silent_a"], out["silent_b"] = pa == 0, pb == 0
    ma, mb = _mid(a), _mid(b)
    out["dc_a"], out["dc_b"] = round(float(ma.mean()), 1) if len(ma) else 0.0, round(float(mb.mean()), 1) if len(mb) else 0.0
    ma, mb = _dc_block(ma), _dc_block(mb)
    ra, rb = _rms(ma), _rms(mb)
    out["rms_a"], out["rms_b"] = round(ra, 2), round(rb, 2)
    out["level_db"] = _r(_db(rb / ra), 2) if ra > 0 and rb > 0 else None
    for tag, x in (("a", a), ("b", b)):
        l, r_ = _rms(_dc_block(x[:, 0].astype(np.float64))), _rms(_dc_block(x[:, 1].astype(np.float64)))
        out[f"lr_db_{tag}"] = _r(_db(l / r_), 2) if l > 0 and r_ > 0 else None
    if pa == 0 or pb == 0:
        return out  # nothing more to say about a silent rendering
    out["corr0"] = _r(_corr(ma, mb))
    best = (None, -2.0)
    for lag in range(-MAXLAG, MAXLAG + 1):
        x, y = _shift(ma, mb, lag)
        c = _corr(x, y)
        if c is not None and c > best[1]:
            best = (lag, c)
    out["lag"], out["corr_lag"] = best[0], _r(best[1] if best[0] is not None else None)
    bm, bp, bl, br = _block_corr(ma, mb)
    out["blk_corr_med"], out["blk_corr_p10"], out["blk_lag_med"], out["blk_resid_db_med"] = _r(bm), _r(bp), _r(bl, 1), _r(br, 1)
    if best[0] is not None:
        x, y = _shift(ma, mb, best[0])
        gain = float((x * y).sum() / (y * y).sum()) if (y * y).sum() > 0 else 0.0
        out["resid_db"] = _r(_db(_rms(x - gain * y) / _rms(x)), 2)
    sa, sb = _spectrum(ma), _spectrum(mb)
    out["centroid_a"], out["centroid_b"] = _r(_centroid(sa), 1), _r(_centroid(sb), 1)
    pka, pkb = _peaks(sa), _peaks(sb)
    out["peaks_a"], out["peaks_b"] = pka, pkb
    out["peaks_match"] = sum(1 for f in pka if any(abs(f - g) <= max(0.02 * f, 2 * RATE / FFT) for g in pkb))
    _, ba = _bands(sa)
    _, bb = _bands(sb)
    ref = max(ba.max(), bb.max())
    diffs = [10 * math.log10(y / x) for x, y in zip(ba, bb) if x > 0 and y > 0 and max(x, y) > ref * 1e-8]
    if diffs:
        out["band_rms_db"] = _r(math.sqrt(sum(d * d for d in diffs) / len(diffs)), 2)
        out["band_max_db"] = _r(max(diffs, key=abs), 2)
    ea, eb = _envelope(ma), _envelope(mb)
    n = min(len(ea), len(eb))
    if n >= 2:
        out["env_corr"] = _r(_corr(ea[:n], eb[:n]))
        ok = (ea[:n] > ea.max() * 10 ** (-50 / 20)) & (eb[:n] > eb.max() * 10 ** (-50 / 20))
        if ok.any():
            out["env_db"] = _r(float(np.mean(np.abs(20 * np.log10(eb[:n][ok] / ea[:n][ok])))), 2)
    out["t90_a"], out["t90_b"] = _t90(ea), _t90(eb)
    out["decay_ms_a"], out["decay_ms_b"] = _decay(ea), _decay(eb)
    return out
