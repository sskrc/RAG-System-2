import { describe, expect, it } from 'vitest';
import {
    MAX_KEY_HEIGHT,
    MAX_TICK_WIDTH,
    MIN_TICK_WIDTH,
    beginPinch,
    clampKeyHeight,
    pinchView,
} from '../midiZoom';

const view = { tickWidth: 0.15, keyHeight: 14, scrollLeft: 300, scrollTop: 700 };

describe('pinch axes', () => {
    it('side by side zooms time only', () => {
        const s = beginPinch({ x: 100, y: 200 }, { x: 300, y: 220 }, view);
        expect([s.zoomX, s.zoomY]).toEqual([true, false]);
    });

    it('one above the other zooms pitch only', () => {
        const s = beginPinch({ x: 100, y: 100 }, { x: 120, y: 300 }, view);
        expect([s.zoomX, s.zoomY]).toEqual([false, true]);
    });

    it('a diagonal zooms both', () => {
        const s = beginPinch({ x: 100, y: 100 }, { x: 250, y: 250 }, view);
        expect([s.zoomX, s.zoomY]).toEqual([true, true]);
    });

    it('the keys column zooms pitch at any angle, never time', () => {
        const s = beginPinch({ x: 10, y: 100 }, { x: 40, y: 140 }, view, false);
        expect([s.zoomX, s.zoomY]).toEqual([false, true]);
    });

    it('a span too short to divide by stays put', () => {
        const s = beginPinch({ x: 10, y: 100 }, { x: 12, y: 110 }, view, false);
        expect(s.zoomY).toBe(false);
    });
});

describe('pinch view', () => {
    it('spreading twice as wide doubles the tick width', () => {
        const s = beginPinch({ x: 150, y: 200 }, { x: 250, y: 200 }, view);
        const v = pinchView(s, { x: 100, y: 200 }, { x: 300, y: 200 });
        expect(v.tickWidth).toBeCloseTo(0.3, 9);
        expect(v.keyHeight).toBe(14);
    });

    it('keeps the content under the midpoint under the midpoint', () => {
        const a = { x: 150, y: 150 }, b = { x: 250, y: 250 };
        const s = beginPinch(a, b, view);
        const tick = (view.scrollLeft + 200) / view.tickWidth;
        const row = (view.scrollTop + 200) / view.keyHeight;
        const v = pinchView(s, { x: 80, y: 90 }, { x: 320, y: 330 });
        expect((v.scrollLeft + 200) / v.tickWidth).toBeCloseTo(tick, 9);
        expect((v.scrollTop + 210) / v.keyHeight).toBeCloseTo(row, 9);
    });

    it('moving both fingers together pans without zooming', () => {
        const s = beginPinch({ x: 100, y: 200 }, { x: 300, y: 200 }, view);
        const v = pinchView(s, { x: 60, y: 170 }, { x: 260, y: 170 });
        expect(v.tickWidth).toBe(view.tickWidth);
        expect(v.scrollLeft).toBeCloseTo(view.scrollLeft + 40, 9);
        expect(v.scrollTop).toBeCloseTo(view.scrollTop + 30, 9);
    });

    it('clamps to the same limits as the wheel', () => {
        const s = beginPinch({ x: 190, y: 190 }, { x: 220, y: 220 }, { ...view, tickWidth: 4, keyHeight: 50 });
        const wide = pinchView(s, { x: 0, y: 0 }, { x: 900, y: 900 });
        expect(wide.tickWidth).toBe(MAX_TICK_WIDTH);
        expect(wide.keyHeight).toBe(MAX_KEY_HEIGHT);
        const s2 = beginPinch({ x: 0, y: 0 }, { x: 900, y: 0 }, { ...view, tickWidth: 0.02 });
        expect(pinchView(s2, { x: 440, y: 0 }, { x: 460, y: 0 }).tickWidth).toBe(MIN_TICK_WIDTH);
    });
});

describe('key height', () => {
    it('stays on a quarter pixel so the keys column lays out exactly', () => {
        expect(clampKeyHeight(14 * 1.1 * 1.1 * 1.1)).toBe(18.75);
        expect((clampKeyHeight(15.4) * 4) % 1).toBe(0);
    });
});
