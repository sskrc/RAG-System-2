/* The level meter: how loud the engine says a channel is, on the scale FMDSP draws, and how a bar falls.

   The engine gives each channel the peak of what the chip made since the state was last read (one block, about
   75 ms). A bar that followed that number would flicker at the block rate, so the bar jumps up to a peak and falls
   from it on the screen's own clock, and a thin mark holds the highest value for a moment before it falls. With
   "reduce motion" asked for, nothing falls: the bar is what the block says. */

/** FMDSP's scale: 48 dB below full scale (1 << 15) is the bottom of the meter. */
export const METER_RANGE_DB = 48;
const FULL_SCALE = 32768;

/** The meter's value, 0 to 1, for the chip's peak `level` (1 << 15 is full). */
export function meterOf(level: number): number {
    if (!(level > 0)) return 0;
    const value = (20 * Math.log10(level / FULL_SCALE)) / METER_RANGE_DB + 1;
    return Math.min(1, Math.max(0, value));
}

/** How fast the bar falls, in meter heights per second. */
export const BAR_FALL_PER_SEC = 2.4;
/** How long the peak mark is held before it falls (seconds), and how fast it falls after. */
export const PEAK_HOLD_SEC = 0.6;
const PEAK_FALL_PER_SEC = 0.7;

export interface MeterReading {
    bar: number;
    peak: number;
}

interface Meter {
    bar: number;
    peak: number;
    /** Seconds the peak has been held. */
    held: number;
}

export class MeterTracker {
    readonly #meters = new Map<string, Meter>();

    /** Moves the meter of `key` by `dtSec` toward `target` (the block's value) and says where it is. */
    step(key: string, target: number, dtSec: number, reduceMotion: boolean): MeterReading {
        let meter = this.#meters.get(key);
        if (!meter) {
            meter = { bar: 0, peak: 0, held: 0 };
            this.#meters.set(key, meter);
        }
        const dt = Math.max(0, dtSec);
        if (reduceMotion) {
            meter.bar = target;
            meter.peak = target;
            meter.held = 0;
            return { bar: meter.bar, peak: meter.peak };
        }
        meter.bar = target >= meter.bar ? target : Math.max(target, meter.bar - BAR_FALL_PER_SEC * dt);
        if (target >= meter.peak) {
            meter.peak = target;
            meter.held = 0;
        } else {
            meter.held += dt;
            if (meter.held > PEAK_HOLD_SEC) meter.peak = Math.max(target, meter.peak - PEAK_FALL_PER_SEC * dt, meter.bar);
        }
        return { bar: meter.bar, peak: Math.max(meter.peak, meter.bar) };
    }

    /** Anything still falling: the screen keeps drawing while this is true after the song has stopped. */
    moving(): boolean {
        for (const meter of this.#meters.values()) if (meter.bar > 0.001 || meter.peak > 0.001) return true;
        return false;
    }

    reset(): void {
        this.#meters.clear();
    }
}
