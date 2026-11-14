import { describe, expect, it } from 'vitest';
import { START_LATENCY_SEC, type PlaybackAnchor, retimeAnchor, songSecondsAt } from '../playbackClock';
import * as midiTiming from '../../Audio/midiTiming';

describe('playback clock (shared by the MIDI player and the FM player)', () => {
    const anchor: PlaybackAnchor = { positionSec: 10, startedAtCtx: 100, rate: 1 };

    it('holds the position until the context clock reaches the anchor', () => {
        expect(songSecondsAt(anchor, 99.9)).toBe(10);
        expect(songSecondsAt(anchor, 100)).toBe(10);
        expect(songSecondsAt(anchor, 101.5)).toBeCloseTo(11.5, 12);
    });

    it('runs song seconds at the anchor rate', () => {
        expect(songSecondsAt({ ...anchor, rate: 2 }, 101.5)).toBeCloseTo(13, 12);
    });

    it('a rate of 0 holds the song where it is (the FM player pauses and starves with it)', () => {
        const held: PlaybackAnchor = { positionSec: 4.25, startedAtCtx: 50, rate: 0 };
        expect(songSecondsAt(held, 50)).toBe(4.25);
        expect(songSecondsAt(held, 5000)).toBe(4.25);
    });

    it('re-cuts the anchor at a new rate without moving the song', () => {
        const next = retimeAnchor(anchor, 1.5, 102);
        expect(next).toEqual({ positionSec: 12, startedAtCtx: 102, rate: 1.5 });
        expect(songSecondsAt(next, 102)).toBe(songSecondsAt(anchor, 102));
    });

    it('keeps the start latency the MIDI scheduler also places its anchors with', () => {
        expect(START_LATENCY_SEC).toBe(0.05);
    });

    it('is the one clock: midiTiming does not carry a second copy of it', () => {
        const names = Object.keys(midiTiming);
        for (const name of ['songSecondsAt', 'retimeAnchor', 'START_LATENCY_SEC']) expect(names).not.toContain(name);
    });
});
