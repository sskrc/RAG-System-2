import { describe, expect, it } from 'vitest';
import { BAR_FALL_PER_SEC, MeterTracker, METER_RANGE_DB, PEAK_HOLD_SEC, meterOf } from '../fmMeter';

describe('the meter\'s scale (FMDSP\'s)', () => {
    it('is full at full scale and empty 48 dB below it', () => {
        expect(meterOf(32768)).toBe(1);
        expect(meterOf(65536)).toBe(1);
        expect(meterOf(32768 * Math.pow(10, -METER_RANGE_DB / 20))).toBeCloseTo(0, 6);
        expect(meterOf(1)).toBe(0);
        expect(meterOf(0)).toBe(0);
    });

    it('is half-way 24 dB down, and does not take a number that is not a level', () => {
        expect(meterOf(32768 * Math.pow(10, -24 / 20))).toBeCloseTo(0.5, 6);
        expect(meterOf(Number.NaN)).toBe(0);
        expect(meterOf(-5)).toBe(0);
    });
});

describe('a bar and its peak', () => {
    it('jumps up to the level at once', () => {
        const tracker = new MeterTracker();
        expect(tracker.step('a', 0.8, 0.016, false)).toEqual({ bar: 0.8, peak: 0.8 });
    });

    it('falls from there on the screen\'s own clock', () => {
        const tracker = new MeterTracker();
        tracker.step('a', 0.8, 0.016, false);
        const later = tracker.step('a', 0, 0.1, false);
        expect(later.bar).toBeCloseTo(0.8 - BAR_FALL_PER_SEC * 0.1, 6);
    });

    it('holds the peak for a moment and then lets it fall', () => {
        const tracker = new MeterTracker();
        tracker.step('a', 0.9, 0.016, false);
        // the bar has gone, the peak is still there
        let reading = tracker.step('a', 0, PEAK_HOLD_SEC / 2, false);
        reading = tracker.step('a', 0, PEAK_HOLD_SEC / 4, false);
        expect(reading.peak).toBe(0.9);
        reading = tracker.step('a', 0, 1, false);
        expect(reading.peak).toBeLessThan(0.9);
    });

    it('keeps each channel\'s own', () => {
        const tracker = new MeterTracker();
        tracker.step('a', 0.9, 0.016, false);
        expect(tracker.step('b', 0.1, 0.016, false).bar).toBe(0.1);
    });

    it('does not fall at all when less motion is asked for: the bar is what the block says', () => {
        const tracker = new MeterTracker();
        tracker.step('a', 0.8, 0.016, true);
        expect(tracker.step('a', 0.3, 0.5, true)).toEqual({ bar: 0.3, peak: 0.3 });
        expect(tracker.step('a', 0, 5, true)).toEqual({ bar: 0, peak: 0 });
    });

    it('says whether anything is still moving, and forgets on reset', () => {
        const tracker = new MeterTracker();
        expect(tracker.moving()).toBe(false);
        tracker.step('a', 0.5, 0.016, false);
        expect(tracker.moving()).toBe(true);
        tracker.step('a', 0, 10, false);
        tracker.step('a', 0, 10, false);
        expect(tracker.moving()).toBe(false);
        tracker.step('a', 0.5, 0.016, false);
        tracker.reset();
        expect(tracker.moving()).toBe(false);
    });
});
