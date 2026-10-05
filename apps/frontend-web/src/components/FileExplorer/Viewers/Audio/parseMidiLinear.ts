import { Header, Midi, Track } from '@tonejs/midi';
import { parseMidi, type MidiData, type MidiEvent } from 'midi-file';

/*
 * `new Midi(buffer)` from @tonejs/midi, with the note-on / note-off pairing
 * done in linear time.
 *
 * The library pairs each note-on with the first later note-off of the same
 * pitch by `noteOns.shift()` and `noteOffs.findIndex` + `splice` over the
 * whole track: quadratic. A 150 000-note file took over 15 seconds to open,
 * 43% of it in that loop (PA-326). Here the note-offs are queued per pitch
 * and each queue is read once, front to back. The pairing is the same: for
 * each note-on in order, the earliest unused note-off of its pitch at or
 * after it. A note-off earlier than the note-on is skipped (and, as note-ons
 * come in time order, is never wanted later either).
 *
 * Everything else is the library's own: its Header, its Track (built from
 * the events without the notes, then given the notes through addNote), and
 * the steps of its constructor as of @tonejs/midi 2.0.28 - absolute times,
 * the per-program/channel track split, and dropping an empty first track of
 * a format-1 file. parseMidiLinear.test.ts compares the two on crafted files.
 */

type Timed = MidiEvent & { absoluteTime: number };

/** @tonejs/midi's (unexported) splitTracks: one track per [program, channel]. */
function splitTracks(tracks: Timed[][]): Timed[][] {
    const out: Timed[][] = [];
    for (const events of tracks) {
        const defaultTrack = out.length;
        const trackMap = new Map<string, number>();
        const currentProgram = new Array<number>(16).fill(0);
        for (const event of events) {
            let target = defaultTrack;
            const channel = (event as { channel?: number }).channel;
            if (channel !== undefined) {
                if (event.type === 'programChange') currentProgram[channel] = event.programNumber;
                const key = `${currentProgram[channel]} ${channel}`;
                const known = trackMap.get(key);
                if (known !== undefined) target = known;
                else {
                    target = defaultTrack + trackMap.size;
                    trackMap.set(key, target);
                }
            }
            if (!out[target]) out.push([]);
            out[target].push(event);
        }
    }
    return out;
}

function buildTrack(events: Timed[], header: Header): Track {
    const track = new Track(events.filter(e => e.type !== 'noteOn' && e.type !== 'noteOff'), header);

    const offsByPitch = new Map<number, Timed[]>();
    for (const e of events) {
        if (e.type !== 'noteOff') continue;
        const queue = offsByPitch.get(e.noteNumber);
        if (queue) queue.push(e);
        else offsByPitch.set(e.noteNumber, [e]);
    }
    const next = new Map<number, number>();
    let channel: number | null = null;
    for (const on of events) {
        if (on.type !== 'noteOn') continue;
        channel = on.channel;
        const offs = offsByPitch.get(on.noteNumber);
        if (!offs) continue;
        let i = next.get(on.noteNumber) ?? 0;
        while (i < offs.length && offs[i].absoluteTime < on.absoluteTime) i++;
        if (i === offs.length) {
            next.set(on.noteNumber, i);
            continue;
        }
        const off = offs[i] as Timed & { velocity: number };
        next.set(on.noteNumber, i + 1);
        track.addNote({
            durationTicks: off.absoluteTime - on.absoluteTime,
            midi: on.noteNumber,
            noteOffVelocity: off.velocity / 127,
            ticks: on.absoluteTime,
            velocity: on.velocity / 127,
        });
    }
    // The library leaves the channel of the last note-on (0 without notes).
    if (channel !== null) track.channel = channel;
    return track;
}

export function parseMidiLinear(buffer: ArrayBuffer): Midi {
    const data: MidiData = parseMidi(new Uint8Array(buffer));
    for (const events of data.tracks) {
        let ticks = 0;
        for (const event of events) {
            ticks += event.deltaTime;
            (event as Timed).absoluteTime = ticks;
        }
    }
    data.tracks = splitTracks(data.tracks as Timed[][]);

    const midi = new Midi();
    midi.header = new Header(data);
    midi.tracks = (data.tracks as Timed[][]).map(events => buildTrack(events, midi.header));
    if (data.header.format === 1 && midi.tracks.length > 0 && midi.tracks[0].duration === 0) midi.tracks.shift();
    return midi;
}
