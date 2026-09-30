import { describe, expect, it } from 'vitest';
import { createMidiFile, parseMidi, splitPolyphony } from '../midiPolyphonySplitter';

const smf = (...tracks: number[][]): ArrayBuffer => {
    const bytes = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, 0x01, 0xe0];
    for (const t of tracks) bytes.push(0x4d, 0x54, 0x72, 0x6b, (t.length >>> 24) & 0xff, (t.length >>> 16) & 0xff, (t.length >>> 8) & 0xff, t.length & 0xff, ...t);
    return new Uint8Array(bytes).buffer;
};

// Two notes at once, a tempo change while they sound, then both note-offs by
// running status (no status byte), and the End-of-Track on the same tick as
// the last note-off.
const TRACK = [
    0x00, 0x90, 60, 100,              // t=0    note on C4
    0x00, 64, 100,                    // t=0    note on E4 (running status)
    0x83, 0x60, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // t=480 tempo
    0x00, 60, 0,                      // t=480  note off C4 (running status 0x90, velocity 0)
    0x83, 0x60, 64, 0,                // t=960  note off E4 (running status)
    0x00, 0xff, 0x2f, 0x00,           // t=960  End of Track
];

// The same notes with every status byte written, for the End-of-Track alone.
const TRACK_EXPLICIT = [
    0x00, 0x90, 60, 100,
    0x00, 0x90, 64, 100,
    0x83, 0x60, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
    0x00, 0x80, 60, 0,
    0x83, 0x60, 0x80, 64, 0,
    0x00, 0xff, 0x2f, 0x00,
];

describe('MIDI polyphony split (PA-292)', () => {
    it('keeps the running status across a meta event', () => {
        const [events] = parseMidi(smf(TRACK)).tracks;
        expect(events.map(e => [e.type, e.time, e.note ?? e.metaType])).toEqual([
            ['noteOn', 0, 60], ['noteOn', 0, 64], ['meta', 480, 0x51],
            ['noteOff', 480, 60], ['noteOff', 960, 64], ['meta', 960, 0x2f],
        ]);
    });

    it.each([['running status', TRACK], ['explicit status', TRACK_EXPLICIT]])('writes each split track with its note-offs before a single End-of-Track (%s)', (_label, bytes) => {
        const split = splitPolyphony(parseMidi(smf(bytes)));
        expect(split.tracks).toHaveLength(2);
        const reread = parseMidi(createMidiFile(split).slice().buffer as ArrayBuffer).tracks;
        for (const track of reread) {
            const eots = track.filter(e => e.type === 'meta' && e.metaType === 0x2f);
            expect(eots).toHaveLength(1);
            expect(track[track.length - 1]).toBe(eots[0]);
            expect(eots[0].time).toBe(960);
            expect(track.filter(e => e.type === 'noteOn')).toHaveLength(1);
            expect(track.filter(e => e.type === 'noteOff')).toHaveLength(1);
        }
    });
});
