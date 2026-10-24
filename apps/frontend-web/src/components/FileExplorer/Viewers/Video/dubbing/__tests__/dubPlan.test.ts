import { describe, expect, it } from 'vitest';
import { askedSpeed, CATCH_UP_LAG, CATCH_UP_SPEED, clockAt, dueSounds, fitLine, heardSpeed, lagBefore, MAX_ASKED_SPEED, MIN_ROOM_SHARE, placeLines, segmentOf, speedLimit } from '../dubPlan';

describe('the speed asked of the voice', () => {
    it('is 1 for a line that fits, and never above 1.3', () => {
        expect(askedSpeed(2, 3)).toBe(1);
        expect(askedSpeed(3, 3)).toBe(1);
        expect(askedSpeed(2, 0)).toBe(1);
        expect(askedSpeed(9, 3)).toBe(MAX_ASKED_SPEED);
    });

    it('allows for the voice giving less than it was asked', () => {
        // 1.3 asked is 1.24 heard (the prototype): a line 1.2 times its room is asked a little under 1.3,
        // not 1.2, which would have left it over the room.
        expect(heardSpeed(1.3)).toBeCloseTo(1.24, 2);
        const asked = askedSpeed(3.6, 3);
        expect(asked).toBeCloseTo(1.25, 2);
        expect(3.6 / heardSpeed(asked)).toBeLessThanOrEqual(3.0 + 0.01);
    });
});

describe('fitting a line to its room', () => {
    // A voice whose line is 4.2 s at speed 1 and shortens as the prototype measured it.
    const voice = (natural: number) => async (asked: number) => ({ length: natural / heardSpeed(asked) });

    it('reads once when it fits, twice when it does not, never a third time', async () => {
        let calls = 0;
        const counted = (natural: number) => async (asked: number) => {
            calls += 1;
            return voice(natural)(asked);
        };
        expect((await fitLine(5, counted(4.2))).asked).toBe(1);
        expect(calls).toBe(1);
        calls = 0;
        const fitted = await fitLine(3.6, counted(4.2));
        expect(calls).toBe(2);
        expect(fitted.sound.length).toBeLessThanOrEqual(3.6 + 0.01);
        calls = 0;
        const hopeless = await fitLine(2, counted(6));
        expect(calls).toBe(2);
        expect(hopeless.asked).toBe(MAX_ASKED_SPEED);
        expect(hopeless.sound.length).toBeGreaterThan(2);
    });
});

describe('catching up', () => {
    const voice = (natural: number) => async (asked: number) => ({ length: natural / heardSpeed(asked) });

    it('lets the voice read faster the further behind the dub is, to a limit', () => {
        expect(speedLimit(0)).toBe(MAX_ASKED_SPEED);
        expect(speedLimit(-1)).toBe(MAX_ASKED_SPEED);
        expect(speedLimit(CATCH_UP_LAG / 2)).toBeCloseTo((MAX_ASKED_SPEED + CATCH_UP_SPEED) / 2, 5);
        expect(speedLimit(CATCH_UP_LAG)).toBe(CATCH_UP_SPEED);
        expect(speedLimit(30)).toBe(CATCH_UP_SPEED);
        // A line twice its room is asked the limit, and the late dub's is higher.
        expect(askedSpeed(6, 3)).toBe(MAX_ASKED_SPEED);
        expect(askedSpeed(6, 3, speedLimit(2))).toBe(CATCH_UP_SPEED);
    });

    it('reads a late line to the room left after the lateness, so the next one is on time again', async () => {
        // Room 3 s, the line 3.4 s at speed 1, the dub 0.8 s late: it should end by the next cue (2.2 s from its late start).
        const late = await fitLine(3, voice(3.4), 0.8);
        expect(late.asked).toBeGreaterThan(1.3);
        expect(late.asked).toBeLessThanOrEqual(CATCH_UP_SPEED);
        expect(late.sound.length).toBeLessThan(3.4 / heardSpeed(1.3));
        // On time it is read only as much as it needs: 3.4 s in 3 s.
        const onTime = await fitLine(3, voice(3.4), 0);
        expect(onTime.asked).toBeLessThan(late.asked);
        expect(onTime.asked).toBeLessThanOrEqual(MAX_ASKED_SPEED);
        // A line that fits its room even after the lateness is read at speed 1.
        expect((await fitLine(5, voice(3), 1)).asked).toBe(1);
    });

    it('does not crush a line to nothing: the room left is never under its share of the room', async () => {
        // Lateness of 10 s on a 3 s room: the budget stays MIN_ROOM_SHARE of it, and the speed at the limit.
        const crushed = await fitLine(3, voice(3.4), 10);
        expect(crushed.asked).toBe(CATCH_UP_SPEED);
        expect(MIN_ROOM_SHARE).toBeGreaterThan(0);
        expect(crushed.sound.length).toBeCloseTo(3.4 / heardSpeed(CATCH_UP_SPEED), 5);
    });

    it('finds how late a line would begin after the lines before it', () => {
        expect(lagBefore([], 5)).toBe(0);
        // A line 2..6, the next due at 5: it begins at 6.15, 1.15 late.
        expect(lagBefore([{ start: 2, length: 4 }], 5)).toBeCloseTo(1.15, 5);
        // The chain counts: a late line pushes the one after it.
        expect(lagBefore([{ start: 0, length: 5 }, { start: 1, length: 3 }], 4)).toBeCloseTo(5 + 0.15 + 3 + 0.15 - 4, 5);
        // A gap recovers it.
        expect(lagBefore([{ start: 0, length: 5 }], 20)).toBe(0);
    });
});

describe('where each line begins', () => {
    it('keeps a line at its cue and delays the next when one runs on', () => {
        const placed = placeLines([
            { start: 0, length: 2 },
            { start: 5, length: 4 },
            { start: 6, length: 1 },
            { start: 20, length: 1 },
        ]);
        expect(placed.map((line) => line.begin)).toEqual([0, 5, 9.15, 20]);
        expect(placed.map((line) => Math.round(line.delay * 100) / 100)).toEqual([0, 0, 3.15, 0]);
        expect(placed[2].end).toBeCloseTo(10.15);
    });

    it('recovers when a gap is long enough, and a first line is never delayed', () => {
        const placed = placeLines([{ start: 3, length: 5 }, { start: 4, length: 1 }, { start: 30, length: 2 }]);
        expect(placed[0].delay).toBe(0);
        expect(placed[1].delay).toBeGreaterThan(3);
        expect(placed[2].delay).toBe(0);
        expect(placeLines([])).toEqual([]);
    });
});

describe('what is put on the clock', () => {
    const sounds = [
        { key: 'a', begin: 0, length: 10 },
        { key: 'b', begin: 12, length: 3 },
        { key: 'c', begin: 40, length: 2 },
    ];

    it('takes the sounds that end after the playhead and begin within the window', () => {
        expect(dueSounds(sounds, 0, 20).map((due) => due.key)).toEqual(['a', 'b']);
        expect(dueSounds(sounds, 16, 30).map((due) => due.key)).toEqual(['c']);
        expect(dueSounds(sounds, 100, 20)).toEqual([]);
    });

    it('starts a sound already going from where the playhead is in it', () => {
        const [a] = dueSounds(sounds, 4, 5);
        expect(a).toEqual({ key: 'a', at: 4, offset: 4 });
        const [, b] = dueSounds(sounds, 4, 20);
        expect(b).toEqual({ key: 'b', at: 12, offset: 0 });
    });

    it('maps a film second to the audio clock by the anchor and the rate', () => {
        expect(clockAt(10, 4, 100, 1)).toBe(106);
        expect(clockAt(10, 4, 100, 2)).toBe(103);
        expect(clockAt(2, 4, 100, 1)).toBe(98);
        expect(Number.isFinite(clockAt(10, 4, 100, 0))).toBe(true);
    });

    it('names the minute a second is in', () => {
        expect([0, 59.9, 60, 125, -3].map((time) => segmentOf(time, 60))).toEqual([0, 0, 1, 2, 0]);
    });
});
