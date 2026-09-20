import { describe, expect, it } from 'vitest';
import {
    LATE_TOLERANCE_SEC,
    MELODIC_MIN_SEC,
    PERCUSSION_MIN_SEC,
    PREFERRED_DRUM_SUFFIX,
    START_LATENCY_SEC,
    bpmAtTick,
    buildTempoMap,
    drumPresetName,
    melodicPresetName,
    noteScheduleTime,
    presetVariableName,
    secondsToTicks,
    songSecondsAt,
    ticksToSeconds,
    wafNoteDuration,
} from '../midiTiming';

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
    const anchor = { positionSec: 10, startedAtCtx: ctxAtPress + START_LATENCY_SEC };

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
