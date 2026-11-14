import { describe, expect, it } from 'vitest';
import {
    DEFAULT_PPQ,
    LATE_TOLERANCE_SEC,
    MAX_PLAYBACK_RATE,
    MELODIC_MIN_SEC,
    MIN_PLAYBACK_RATE,
    PERCUSSION_MIN_SEC,
    PREFERRED_DRUM_SUFFIX,
    SMPTE_NOMINAL_BPM,
    bpmAtTick,
    buildTempoMap,
    catchUpAnchor,
    clampPlaybackRate,
    contextSeconds,
    drumPresetName,
    melodicPresetName,
    noteScheduleTime,
    presetVariableName,
    rateForBpm,
    readTimeDivision,
    secondsToTicks,
    ticksToSeconds,
    timingBasis,
    wafNoteDuration,
} from '../midiTiming';
import { START_LATENCY_SEC, type PlaybackAnchor, retimeAnchor, songSecondsAt } from '../../Common/playbackClock';

const PPQ = 480;

describe('tempo map', () => {
    // setono_hanayome.mid: 120 bpm for four beats, then 102 bpm.
    const map = buildTempoMap([{ ticks: 0, bpm: 120 }, { ticks: 1920, bpm: 102 }], PPQ);

    it('converts ticks across a tempo change', () => {
        expect(ticksToSeconds(1920, map, PPQ)).toBeCloseTo(2.0, 9);
        // one beat at 102 bpm after the change
        expect(ticksToSeconds(2400, map, PPQ)).toBeCloseTo(2.0 + 60 / 102, 9);
    });

    it('round-trips seconds and ticks on both sides of the change', () => {
        for (const tick of [0, 1, 1919, 1920, 2370, 2400, 153099]) {
            expect(secondsToTicks(ticksToSeconds(tick, map, PPQ), map, PPQ)).toBeCloseTo(tick, 6);
        }
    });

    it('reports the tempo in force at a tick', () => {
        expect(bpmAtTick(0, map)).toBe(120);
        expect(bpmAtTick(1919, map)).toBe(120);
        expect(bpmAtTick(1920, map)).toBe(102);
    });

    it('lets the last of several events on one tick win', () => {
        const dup = buildTempoMap([{ ticks: 0, bpm: 120 }, { ticks: 960, bpm: 90 }, { ticks: 960, bpm: 180 }], PPQ);
        expect(bpmAtTick(960, dup)).toBe(180);
        // two beats at 120 then one beat at 180
        expect(ticksToSeconds(1440, dup, PPQ)).toBeCloseTo(1.0 + 60 / 180, 9);
    });

    it('assumes 120 bpm before the first event and for files without tempo', () => {
        expect(buildTempoMap([], PPQ)).toEqual([{ ticks: 0, bpm: 120, cumulativeSeconds: 0 }]);
        const late = buildTempoMap([{ ticks: 480, bpm: 60 }], PPQ);
        expect(ticksToSeconds(480, late, PPQ)).toBeCloseTo(0.5, 9);
        expect(ticksToSeconds(960, late, PPQ)).toBeCloseTo(1.5, 9);
    });

    it('ignores malformed tempo events', () => {
        const map2 = buildTempoMap([{ ticks: 0, bpm: 120 }, { ticks: NaN, bpm: 90 }, { ticks: 480, bpm: 0 }], PPQ);
        expect(map2).toHaveLength(1);
    });
});

describe('WebAudioFont preset names', () => {
    it('names melodic presets by program with a fixed variant', () => {
        expect(melodicPresetName(0)).toBe('0000_GeneralUserGS_sf2_file');
        expect(melodicPresetName(64)).toBe('0640_GeneralUserGS_sf2_file');
        expect(melodicPresetName(127)).toBe('1270_GeneralUserGS_sf2_file');
        expect(melodicPresetName(999)).toBe('1270_GeneralUserGS_sf2_file');
    });

    // Shape of WebAudioFontPlayer.loader.drumKeys(): one entry per note per variant.
    const catalog = [
        '35_0_Chaos_sf2_file', '35_12_JCLive_sf2_file',
        '36_0_SBLive_sf2', '36_12_JCLive_sf2_file',
        '42_0_SBLive_sf2',
    ];

    it('picks one drum file per percussion note, preferring the full-coverage variant', () => {
        expect(drumPresetName(36, catalog)).toBe(`12836${PREFERRED_DRUM_SUFFIX}`);
        expect(drumPresetName(42, catalog)).toBe('12842_0_SBLive_sf2');
    });

    it('falls back to the first variant listed for that note', () => {
        expect(drumPresetName(35, catalog)).toBe('12835_0_Chaos_sf2_file');
    });

    it('returns null for a note the catalogue does not carry', () => {
        expect(drumPresetName(81, catalog)).toBeNull();
        expect(drumPresetName(36, [])).toBeNull();
    });

    it('derives the global each file assigns itself to', () => {
        expect(presetVariableName('0640_GeneralUserGS_sf2_file')).toBe('_tone_0640_GeneralUserGS_sf2_file');
        expect(presetVariableName('1270_GeneralUserGS_sf2_file')).toBe('_tone_1270_GeneralUserGS_sf2_file');
        expect(presetVariableName('12836_0_SBLive_sf2')).toBe('_drum_36_0_SBLive_sf2');
        expect(presetVariableName('12835_0_Chaos_sf2_file')).toBe('_drum_35_0_Chaos_sf2_file');
    });
});

describe('note length handed to WebAudioFont', () => {
    it('lets one-shot drum samples ring out', () => {
        expect(wafNoteDuration(0.002, true)).toBe(PERCUSSION_MIN_SEC);
        expect(wafNoteDuration(3, true)).toBe(3);
    });

    it('keeps the melodic floor as before', () => {
        expect(wafNoteDuration(0.002, false)).toBe(MELODIC_MIN_SEC);
        expect(wafNoteDuration(0.5, false)).toBe(0.5);
    });
});

describe('playback clock', () => {
    // Playback resumed at song 10 s; the anchor sits START_LATENCY ahead of the clock.
    const ctxAtPress = 100;
    const anchor: PlaybackAnchor = { positionSec: 10, startedAtCtx: ctxAtPress + START_LATENCY_SEC, rate: 1 };

    it('holds the playhead until the anchor, then runs with the clock', () => {
        expect(songSecondsAt(anchor, ctxAtPress)).toBe(10);
        expect(songSecondsAt(anchor, anchor.startedAtCtx)).toBe(10);
        expect(songSecondsAt(anchor, anchor.startedAtCtx + 1.5)).toBeCloseTo(11.5, 9);
    });

    it('schedules the note at the start position in the future on the first pass', () => {
        // The first scheduler pass runs a little after the press.
        const firstPass = ctxAtPress + 0.01;
        const at = noteScheduleTime(anchor, 10, firstPass);
        expect(at).toBeCloseTo(anchor.startedAtCtx, 9);
        expect(at!).toBeGreaterThan(firstPass);
    });

    it('maps a later note to the same clock the playhead uses', () => {
        const at = noteScheduleTime(anchor, 12.25, ctxAtPress);
        expect(at).toBeCloseTo(anchor.startedAtCtx + 2.25, 9);
        // when the playhead shows 12.25 s, the clock reads exactly `at`
        expect(songSecondsAt(anchor, at!)).toBeCloseTo(12.25, 9);
    });

    it('plays a slightly late note immediately and drops one past the tolerance', () => {
        const now = anchor.startedAtCtx + 5;
        expect(noteScheduleTime(anchor, 15 - LATE_TOLERANCE_SEC / 2, now)).toBe(now);
        expect(noteScheduleTime(anchor, 15 - LATE_TOLERANCE_SEC * 2, now)).toBeNull();
    });
});


describe('playback rate (Set Tempo)', () => {
    const ctxAtPress = 100;
    const anchor: PlaybackAnchor = { positionSec: 10, startedAtCtx: ctxAtPress + START_LATENCY_SEC, rate: 2 };

    it('runs the song rate times as fast as the clock and schedules on the same line', () => {
        expect(songSecondsAt(anchor, anchor.startedAtCtx + 1)).toBeCloseTo(12, 9);
        const at = noteScheduleTime(anchor, 13, ctxAtPress);
        expect(at).toBeCloseTo(anchor.startedAtCtx + 1.5, 9);
        // the playhead reaches the note exactly when it sounds
        expect(songSecondsAt(anchor, at!)).toBeCloseTo(13, 9);
        expect(contextSeconds(anchor, 0.5)).toBeCloseTo(0.25, 9);
    });

    it('keeps the song position continuous when the rate changes mid-song', () => {
        const playing: PlaybackAnchor = { positionSec: 10, startedAtCtx: 100, rate: 1 };
        const changeAt = 103.25;
        const next = retimeAnchor(playing, 1.5, changeAt);
        expect(songSecondsAt(next, changeAt)).toBeCloseTo(songSecondsAt(playing, changeAt), 9);
        expect(next.rate).toBe(1.5);
        // from there on, 1.5 song seconds per context second
        expect(songSecondsAt(next, changeAt + 2) - songSecondsAt(next, changeAt)).toBeCloseTo(3, 9);
        // and a note after the change is queued where the playhead will be
        const at = noteScheduleTime(next, 16, changeAt)!;
        expect(songSecondsAt(next, at)).toBeCloseTo(16, 9);
    });

    it('survives a chain of changes without drifting', () => {
        let a: PlaybackAnchor = { positionSec: 0, startedAtCtx: 0, rate: 1 };
        let expected = 0;
        let t = 0;
        for (const [dt, rate] of [[1.3, 2], [0.7, 0.5], [2.1, 3.3], [0.01, 1]] as const) {
            expected += dt * a.rate;
            t += dt;
            a = retimeAnchor(a, rate, t);
            expect(songSecondsAt(a, t)).toBeCloseTo(expected, 9);
        }
    });

    it('only swaps the rate while the start hold has not run out', () => {
        const next = retimeAnchor(anchor, 1, ctxAtPress + 0.01);
        expect(next).toEqual({ ...anchor, rate: 1 });
        expect(songSecondsAt(next, ctxAtPress + 0.01)).toBe(10);
    });

    it('turns a BPM entry into a rate against the file tempo, within bounds', () => {
        expect(rateForBpm(240, 120)).toBe(2);
        expect(rateForBpm(51, 102)).toBe(0.5);
        expect(rateForBpm(999, 60)).toBe(MAX_PLAYBACK_RATE);
        expect(rateForBpm(1, 120)).toBe(MIN_PLAYBACK_RATE);
        expect(clampPlaybackRate(Number.NaN)).toBe(1);
        expect(clampPlaybackRate(-2)).toBe(1);
    });
});

describe('scheduler catch-up', () => {
    const anchor: PlaybackAnchor = { positionSec: 0, startedAtCtx: 10, rate: 1 };

    it('leaves the anchor alone while the scheduler keeps ahead', () => {
        // last pass queued up to song 5.2 s; the clock is at song 5 s
        expect(catchUpAnchor(anchor, 5.2, 15)).toBeNull();
        // slightly behind, within what a late note may be
        expect(catchUpAnchor(anchor, 5 - LATE_TOLERANCE_SEC / 2, 15)).toBeNull();
    });

    it('moves the song back to the last queued position after a stall', () => {
        // nothing ran for a second: the clock is at song 6 s, notes were queued up to 5.2 s
        const ctxNow = 16;
        const next = catchUpAnchor(anchor, 5.2, ctxNow)!;
        expect(next).toEqual({ positionSec: 5.2, startedAtCtx: ctxNow + START_LATENCY_SEC, rate: 1 });
        // the first note not yet queued is now in the future instead of dropped
        expect(noteScheduleTime(anchor, 5.3, ctxNow)).toBeNull();
        expect(noteScheduleTime(next, 5.3, ctxNow)).toBeCloseTo(ctxNow + START_LATENCY_SEC + 0.1, 9);
        // and the playhead holds where the audio stopped
        expect(songSecondsAt(next, ctxNow)).toBe(5.2);
    });

    it('measures the tolerance in context time at the current rate', () => {
        const fast: PlaybackAnchor = { positionSec: 0, startedAtCtx: 10, rate: 2 };
        // song 10 s at ctx 15; 0.08 song s behind = 0.04 context s, inside the tolerance
        expect(catchUpAnchor(fast, 10 - 0.08, 15)).toBeNull();
        expect(catchUpAnchor(fast, 10 - 0.12, 15)?.rate).toBe(2);
    });
});

describe('time division', () => {
    const header = (hi: number, lo: number) => new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 2, hi, lo]);

    it('reads ticks per quarter note', () => {
        expect(readTimeDivision(header(0x01, 0xe0))).toEqual({ kind: 'ppq', ppq: 480 });
    });

    it('reads an SMPTE division (negative frame rate, ticks per frame)', () => {
        // -25 fps, 40 ticks per frame
        expect(readTimeDivision(header(0xe7, 0x28))).toEqual({ kind: 'smpte', framesPerSecond: 25, ticksPerFrame: 40 });
        // -29 (30 drop frame), 80 ticks per frame
        expect(readTimeDivision(header(0xe3, 0x50))).toEqual({ kind: 'smpte', framesPerSecond: 29, ticksPerFrame: 80 });
    });

    it('ignores anything that is not a standard MIDI header', () => {
        expect(readTimeDivision(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xe0]))).toBeNull();
        expect(readTimeDivision(new Uint8Array([0x4d, 0x54]))).toBeNull();
    });

    it('keeps a PPQ file as it is', () => {
        const tempos = [{ ticks: 0, bpm: 90 }];
        expect(timingBasis({ kind: 'ppq', ppq: 480 }, 480, tempos)).toEqual({ ppq: 480, tempos });
    });

    it('lays an SMPTE file on a fixed tempo that makes ticks real time', () => {
        // 25 fps × 40 ticks = 1000 ticks per second; the file's 60 bpm Set Tempo has no say
        const basis = timingBasis({ kind: 'smpte', framesPerSecond: 25, ticksPerFrame: 40 }, undefined, [{ ticks: 0, bpm: 60 }]);
        expect(basis.tempos).toEqual([{ ticks: 0, bpm: SMPTE_NOMINAL_BPM }]);
        const map = buildTempoMap(basis.tempos, basis.ppq);
        expect(ticksToSeconds(500, map, basis.ppq)).toBeCloseTo(0.5, 9);
        expect(ticksToSeconds(7750, map, basis.ppq)).toBeCloseTo(7.75, 9);
        expect(secondsToTicks(1, map, basis.ppq)).toBeCloseTo(1000, 6);
    });

    it('treats 29 as 29.97 frames per second', () => {
        const basis = timingBasis({ kind: 'smpte', framesPerSecond: 29, ticksPerFrame: 80 }, undefined, []);
        const map = buildTempoMap(basis.tempos, basis.ppq);
        expect(ticksToSeconds(30000 / 1001 * 80, map, basis.ppq)).toBeCloseTo(1, 9);
    });

    it('never hands out a ppq that turns times into NaN', () => {
        for (const [division, parserPpq] of [
            [null, undefined],
            [{ kind: 'ppq', ppq: 0 }, undefined],
            [{ kind: 'ppq', ppq: 96 }, Number.NaN],
            [{ kind: 'smpte', framesPerSecond: 25, ticksPerFrame: 0 }, undefined],
        ] as const) {
            const basis = timingBasis(division, parserPpq, []);
            const map = buildTempoMap(basis.tempos, basis.ppq);
            expect(Number.isFinite(ticksToSeconds(960, map, basis.ppq))).toBe(true);
        }
        expect(timingBasis({ kind: 'ppq', ppq: 96 }, undefined, []).ppq).toBe(96);
        expect(timingBasis(null, undefined, []).ppq).toBe(DEFAULT_PPQ);
    });
});
