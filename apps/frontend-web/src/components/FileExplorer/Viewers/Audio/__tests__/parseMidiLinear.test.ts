import { describe, expect, it } from 'vitest';
import { Midi } from '@tonejs/midi';
import { writeMidi, type MidiData, type MidiEvent } from 'midi-file';
import { parseMidiLinear } from '../parseMidiLinear';

/** A MIDI file from absolute-time events per track. */
const file = (format: 0 | 1, tracks: Array<Array<[number, Record<string, unknown>]>>): ArrayBuffer => {
    const data: MidiData = {
        header: { format, numTracks: tracks.length, ticksPerBeat: 480 },
        tracks: tracks.map(events => {
            let last = 0;
            const out = events
                .sort((a, b) => a[0] - b[0])
                .map(([at, e]) => {
                    const deltaTime = at - last;
                    last = at;
                    return { ...e, deltaTime } as MidiEvent;
                });
            out.push({ deltaTime: 0, meta: true, type: 'endOfTrack' } as MidiEvent);
            return out;
        }),
    };
    return new Uint8Array(writeMidi(data)).buffer;
};

const on = (channel: number, noteNumber: number, velocity = 100) => ({ type: 'noteOn', channel, noteNumber, velocity });
const off = (channel: number, noteNumber: number, velocity = 64) => ({ type: 'noteOff', channel, noteNumber, velocity });

const same = (buf: ArrayBuffer) => expect(parseMidiLinear(buf).toJSON()).toEqual(new Midi(buf).toJSON());

describe('parseMidiLinear (PA-326)', () => {
    it('pairs notes exactly as @tonejs/midi does', () => {
        same(file(0, [[
            [0, { type: 'setTempo', meta: true, microsecondsPerBeat: 500000 }],
            [0, { type: 'programChange', channel: 0, programNumber: 5 }],
            // Overlapping notes of one pitch: first on takes first off.
            [0, on(0, 60)], [100, on(0, 60)], [200, off(0, 60)], [300, off(0, 60)],
            // A note-off before any note-on of its pitch, then a real pair.
            [400, off(0, 62)], [500, on(0, 62)], [600, off(0, 62)],
            // A note-on with no note-off.
            [700, on(0, 64)],
            // A note-on of velocity 0 (read as a note-off).
            [800, on(0, 65)], [900, on(0, 65, 0)],
            // Another channel and a program change mid-track: the track splits.
            [1000, on(1, 70)], [1100, off(1, 70)],
            [1200, { type: 'programChange', channel: 0, programNumber: 9 }],
            [1300, on(0, 60)], [1300, on(0, 60)], [1400, off(0, 60)],
        ]]));
    });

    it('drops the empty conductor track of a format-1 file as the library does', () => {
        same(file(1, [
            [[0, { type: 'setTempo', meta: true, microsecondsPerBeat: 400000 }], [0, { type: 'timeSignature', meta: true, numerator: 3, denominator: 4, metronome: 24, thirtyseconds: 8 }]],
            [[0, { type: 'trackName', meta: true, text: 'Lead' }], [0, on(2, 72)], [480, off(2, 72)], [480, on(2, 74)], [960, off(2, 74)]],
            [[0, { type: 'controller', channel: 3, controllerType: 7, value: 90 }], [0, on(3, 40)], [1920, off(3, 40)]],
        ]));
    });

    it('opens 150 000 notes quickly', () => {
        const events: Array<[number, Record<string, unknown>]> = [];
        for (let i = 0; i < 150_000; i++) {
            const pitch = 48 + (i % 24);
            events.push([i * 30, on(0, pitch)], [i * 30 + 25, off(0, pitch)]);
        }
        const buf = file(0, [events]);
        const t0 = performance.now();
        const midi = parseMidiLinear(buf);
        // The library's pairing is quadratic in the track's notes (over 15 s in the browser).
        expect(performance.now() - t0).toBeLessThan(3000);
        expect(midi.tracks[0].notes).toHaveLength(150_000);
        expect(midi.tracks[0].notes[149_999]).toMatchObject({ ticks: 149_999 * 30, durationTicks: 25 });
    });
});
