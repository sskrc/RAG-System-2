// MIDI Polyphony Splitter - Splits polyphonic MIDI tracks into monophonic tracks

import { apiFetch, apiUrl, routes } from '../lib/api';

interface MidiEvent {
    deltaTime: number;
    time: number;
    type: string;
    status?: number;
    metaType?: number;
    channel?: number;
    note?: number;
    velocity?: number;
    controller?: number;
    value?: number;
    program?: number;
    pressure?: number;
    data?: number[];
}

interface MidiData {
    format: number;
    division: number;
    tracks: MidiEvent[][];
}

const readVarLen = (data: Uint8Array, offset: number) => {
    let value = 0;
    let bytesRead = 0;
    let byte: number;
    do {
        byte = data[offset + bytesRead];
        value = (value << 7) | (byte & 0x7f);
        bytesRead++;
    } while (byte & 0x80 && offset + bytesRead < data.length);
    return { value, bytesRead };
};

const writeVarLen = (value: number): number[] => {
    const bytes: number[] = [];
    bytes.push(value & 0x7f);
    value >>= 7;
    while (value > 0) {
        bytes.unshift((value & 0x7f) | 0x80);
        value >>= 7;
    }
    return bytes;
};

const parseTrack = (data: Uint8Array): MidiEvent[] => {
    const events: MidiEvent[] = [];
    let offset = 0;
    let currentTime = 0;
    let runningStatus = 0;

    while (offset < data.length) {
        const { value: deltaTime, bytesRead } = readVarLen(data, offset);
        offset += bytesRead;
        currentTime += deltaTime;

        let statusByte = data[offset];

        if (statusByte < 0x80) {
            statusByte = runningStatus;
        } else {
            offset++;
            // Only a channel message sets the running status. A meta event or
            // sysex in between leaves it, so the notes after a tempo change
            // that omit their status byte are still notes; they were read as
            // meta events of type <note number> before (PA-292).
            if (statusByte < 0xf0) runningStatus = statusByte;
        }

        if (statusByte === 0xff) {
            const metaType = data[offset++];
            const { value: length, bytesRead: lenBytes } = readVarLen(data, offset);
            offset += lenBytes;
            const metaData = Array.from(data.slice(offset, offset + length));
            offset += length;
            events.push({ deltaTime, time: currentTime, type: 'meta', metaType, data: metaData });
        } else if (statusByte === 0xf0 || statusByte === 0xf7) {
            const { value: length, bytesRead: lenBytes } = readVarLen(data, offset);
            offset += lenBytes;
            const sysexData = Array.from(data.slice(offset, offset + length));
            offset += length;
            events.push({ deltaTime, time: currentTime, type: 'sysex', status: statusByte, data: sysexData });
        } else if ((statusByte & 0xf0) === 0x90) {
            const channel = statusByte & 0x0f;
            const note = data[offset++];
            const velocity = data[offset++];
            events.push({
                deltaTime, time: currentTime,
                type: velocity > 0 ? 'noteOn' : 'noteOff',
                status: statusByte, channel, note, velocity,
            });
        } else if ((statusByte & 0xf0) === 0x80) {
            const channel = statusByte & 0x0f;
            const note = data[offset++];
            const velocity = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'noteOff', status: statusByte, channel, note, velocity });
        } else if ((statusByte & 0xf0) === 0xb0) {
            const channel = statusByte & 0x0f;
            const controller = data[offset++];
            const value = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'controller', status: statusByte, channel, controller, value });
        } else if ((statusByte & 0xf0) === 0xc0) {
            const channel = statusByte & 0x0f;
            const program = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'program', status: statusByte, channel, program });
        } else if ((statusByte & 0xf0) === 0xe0) {
            const channel = statusByte & 0x0f;
            const lsb = data[offset++];
            const msb = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'pitchBend', status: statusByte, channel, value: (msb << 7) | lsb });
        } else if ((statusByte & 0xf0) === 0xa0) {
            const channel = statusByte & 0x0f;
            const note = data[offset++];
            const pressure = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'aftertouch', status: statusByte, channel, note, pressure });
        } else if ((statusByte & 0xf0) === 0xd0) {
            const channel = statusByte & 0x0f;
            const pressure = data[offset++];
            events.push({ deltaTime, time: currentTime, type: 'channelPressure', status: statusByte, channel, pressure });
        }
    }
    return events;
};

export const parseMidi = (arrayBuffer: ArrayBuffer): MidiData => {
    const view = new DataView(arrayBuffer);
    let offset = 0;

    const headerChunk = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (headerChunk !== 'MThd') throw new Error('Invalid MIDI file');

    offset = 8;
    const format = view.getUint16(offset);
    const trackCount = view.getUint16(offset + 2);
    const division = view.getUint16(offset + 4);
    offset += 6;

    const tracks: MidiEvent[][] = [];
    for (let i = 0; i < trackCount; i++) {
        const trackHeader = String.fromCharCode(
            view.getUint8(offset), view.getUint8(offset + 1),
            view.getUint8(offset + 2), view.getUint8(offset + 3),
        );
        if (trackHeader !== 'MTrk') throw new Error('Invalid track header');
        offset += 4;
        const trackLength = view.getUint32(offset);
        offset += 4;
        const trackData = new Uint8Array(arrayBuffer, offset, trackLength);
        tracks.push(parseTrack(trackData));
        offset += trackLength;
    }
    return { format, division, tracks };
};

export const splitPolyphony = (midiData: MidiData): MidiData => {
    const newTracks: MidiEvent[][] = [];

    midiData.tracks.forEach((track) => {
        const nonNoteEvents = track.filter((e) => e.type !== 'noteOn' && e.type !== 'noteOff');
        const noteEvents = track.filter((e) => e.type === 'noteOn' || e.type === 'noteOff');

        if (noteEvents.length === 0) {
            newTracks.push(track);
            return;
        }

        const trackGroups: { events: MidiEvent[]; activeNotes: Set<number> }[] = [];

        noteEvents.forEach((event) => {
            if (event.type === 'noteOn') {
                let assignedTrack = -1;
                for (let i = 0; i < trackGroups.length; i++) {
                    if (trackGroups[i].activeNotes.size === 0) {
                        assignedTrack = i;
                        break;
                    }
                }
                if (assignedTrack === -1) {
                    assignedTrack = trackGroups.length;
                    trackGroups.push({ events: [], activeNotes: new Set() });
                }
                trackGroups[assignedTrack].events.push(event);
                trackGroups[assignedTrack].activeNotes.add(event.note!);
            } else if (event.type === 'noteOff') {
                for (let i = 0; i < trackGroups.length; i++) {
                    if (trackGroups[i].activeNotes.has(event.note!)) {
                        trackGroups[i].events.push(event);
                        trackGroups[i].activeNotes.delete(event.note!);
                        break;
                    }
                }
            }
        });

        trackGroups.forEach((group) => {
            const allEvents = [...nonNoteEvents, ...group.events];
            allEvents.sort((a, b) => a.time - b.time);
            newTracks.push(allEvents);
        });
    });

    return { ...midiData, tracks: newTracks };
};

const isEndOfTrack = (event: MidiEvent) => event.type === 'meta' && event.metaType === 0x2f;

export const createMidiFile = (midiData: MidiData): Uint8Array => {
    const tracks: Uint8Array[] = [];

    midiData.tracks.forEach((track) => {
        const trackBytes: number[] = [];
        let lastTime = 0;
        // The End-of-Track the source wrote is dropped and one is written last,
        // at its time or after the last event, whichever is later. Kept in the
        // sort, it tied with the final note-off at the same tick and came
        // first, so that note-off landed past the end of the track (and every
        // split track carried two EOTs) (PA-292).
        let endTime = 0;
        const sortedEvents = [...track]
            .filter((event) => {
                if (!isEndOfTrack(event)) return true;
                endTime = Math.max(endTime, event.time);
                return false;
            })
            .sort((a, b) => a.time - b.time);

        sortedEvents.forEach((event) => {
            const deltaTime = event.time - lastTime;
            lastTime = event.time;
            trackBytes.push(...writeVarLen(deltaTime));

            if (event.type === 'noteOn' || event.type === 'noteOff') {
                trackBytes.push(event.status!, event.note!, event.velocity!);
            } else if (event.type === 'controller') {
                trackBytes.push(event.status!, event.controller!, event.value!);
            } else if (event.type === 'program') {
                trackBytes.push(event.status!, event.program!);
            } else if (event.type === 'pitchBend') {
                trackBytes.push(event.status!, event.value! & 0x7f, (event.value! >> 7) & 0x7f);
            } else if (event.type === 'aftertouch') {
                trackBytes.push(event.status!, event.note!, event.pressure!);
            } else if (event.type === 'channelPressure') {
                trackBytes.push(event.status!, event.pressure!);
            } else if (event.type === 'meta') {
                trackBytes.push(0xff, event.metaType!);
                trackBytes.push(...writeVarLen(event.data!.length));
                trackBytes.push(...event.data!);
            } else if (event.type === 'sysex') {
                trackBytes.push(event.status!);
                trackBytes.push(...writeVarLen(event.data!.length));
                trackBytes.push(...event.data!);
            }
        });

        trackBytes.push(...writeVarLen(Math.max(0, endTime - lastTime)), 0xff, 0x2f, 0x00); // End of track
        tracks.push(new Uint8Array(trackBytes));
    });

    const header = new Uint8Array([
        0x4d, 0x54, 0x68, 0x64, // "MThd"
        0x00, 0x00, 0x00, 0x06,
        0x00, 0x01, // Format 1
        (tracks.length >> 8) & 0xff, tracks.length & 0xff,
        (midiData.division >> 8) & 0xff, midiData.division & 0xff,
    ]);

    const trackChunks = tracks.map((track) => {
        const hdr = new Uint8Array([
            0x4d, 0x54, 0x72, 0x6b, // "MTrk"
            (track.length >> 24) & 0xff,
            (track.length >> 16) & 0xff,
            (track.length >> 8) & 0xff,
            track.length & 0xff,
        ]);
        const combined = new Uint8Array(hdr.length + track.length);
        combined.set(hdr, 0);
        combined.set(track, hdr.length);
        return combined;
    });

    const totalLength = header.length + trackChunks.reduce((sum, c) => sum + c.length, 0);
    const result = new Uint8Array(totalLength);
    let offset = 0;
    result.set(header, offset);
    offset += header.length;
    trackChunks.forEach((chunk) => {
        result.set(chunk, offset);
        offset += chunk.length;
    });
    return result;
};

/**
 * Fetch MIDI binary from API, split polyphony, return downloadable Blob.
 */
export const splitAndDownload = async (fileUuid: string, filename: string): Promise<void> => {
    const resp = await apiFetch(apiUrl(routes.file, { uuid: fileUuid }));
    const arrayBuffer = await resp.arrayBuffer();

    const midiData = parseMidi(arrayBuffer);
    const splitData = splitPolyphony(midiData);
    const outputBuffer = createMidiFile(splitData);

    const blob = new Blob([outputBuffer.buffer.slice(outputBuffer.byteOffset, outputBuffer.byteOffset + outputBuffer.byteLength) as ArrayBuffer], { type: 'audio/midi' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.replace(/\.(mid|midi)$/i, '_mono.$1');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};
