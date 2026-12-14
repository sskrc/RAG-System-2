import { writeMidi, type MidiData, type MidiEvent } from 'midi-file';
import { arrayMax } from '../utils/arrayExtent';

type AbsoluteMidiEvent = MidiEvent & { absoluteTime: number };

interface InstrumentInfo {
    program: number;
    channel?: number;
    volume?: number;
    pan?: number;
    unpitched?: number;
}

interface PartInfo {
    id: string;
    name: string;
    program: number;
    channel: number;
    volume: number;
    pan?: number;
    isPercussion: boolean;
    instruments: Record<string, InstrumentInfo>;
}

interface NoteEvent {
    tick: number;
    duration: number;
    midi: number;
    velocity: number;
    partIndex: number;
    channel: number;
    program: number;
}

interface TempoEvent {
    tick: number;
    bpm: number;
}

/** A chord symbol (`<harmony>`) where it starts: the keys it sounds, or null for N.C. */
interface ChordMark {
    tick: number;
    keys: number[] | null;
}

/** What a part holds: its notes, its chord symbols, where its bars start, and where it ends. */
interface PartPlayback {
    notes: NoteEvent[];
    chords: ChordMark[];
    measureStarts: number[];
    end: number;
}

interface TimeSignatureEvent {
    tick: number;
    numerator: number;
    denominator: number;
}

const PPQ = 480;
/**
 * Largest value a MIDI variable-length quantity holds (four bytes). midi-file
 * does not check: past 2^31 its writer shifts a negative number forever and
 * grows the output until V8 refuses the array length - seconds of a frozen tab
 * and gigabytes of memory for one note with a huge <duration> (PA-216).
 */
const MAX_VLQ = 0x0fffffff;
const DEFAULT_TEMPO = 120;

const STEP_TO_SEMITONE: Record<string, number> = {
    C: 0,
    D: 2,
    E: 4,
    F: 5,
    G: 7,
    A: 9,
    B: 11,
};

const ACCIDENTAL_TO_ALTER: Record<string, number> = {
    sharp: 1,
    flat: -1,
    natural: 0,
    'double-sharp': 2,
    'sharp-sharp': 2,
    'flat-flat': -2,
    'double-flat': -2,
};

/**
 * The chord symbols, played (score-daw-chord-symbols-2026-12-14.md): a lead sheet's chords are
 * only `<harmony>`, never notes (the server's ABC scores of YuE2), so without them the player
 * played the melody alone. They go to a track of their own the player can mute.
 */
const CHORDS_TRACK_NAME = 'Chords';
const CHORDS_PROGRAM = 0;
const CHORDS_VOLUME = 0.7;
const CHORDS_VELOCITY = 0.6;
/** The root is put in C3..B3, the bass an octave under it (C2..B2): below a sung melody. */
const CHORD_ROOT_BASE = 48;
const CHORD_BASS_BASE = 36;

/** The semitones above the root of each MusicXML `<kind>` (an unknown one is major). */
const KIND_INTERVALS: Record<string, number[]> = {
    major: [0, 4, 7],
    minor: [0, 3, 7],
    augmented: [0, 4, 8],
    diminished: [0, 3, 6],
    dominant: [0, 4, 7, 10],
    'major-seventh': [0, 4, 7, 11],
    'minor-seventh': [0, 3, 7, 10],
    'diminished-seventh': [0, 3, 6, 9],
    'augmented-seventh': [0, 4, 8, 10],
    'half-diminished': [0, 3, 6, 10],
    'major-minor': [0, 3, 7, 11],
    'major-sixth': [0, 4, 7, 9],
    'minor-sixth': [0, 3, 7, 9],
    'dominant-ninth': [0, 4, 7, 10, 14],
    'major-ninth': [0, 4, 7, 11, 14],
    'minor-ninth': [0, 3, 7, 10, 14],
    'dominant-11th': [0, 4, 7, 10, 14, 17],
    'major-11th': [0, 4, 7, 11, 14, 17],
    'minor-11th': [0, 3, 7, 10, 14, 17],
    'dominant-13th': [0, 4, 7, 10, 14, 21],
    'major-13th': [0, 4, 7, 11, 14, 21],
    'minor-13th': [0, 3, 7, 10, 14, 21],
    'suspended-second': [0, 2, 7],
    'suspended-fourth': [0, 5, 7],
    power: [0, 7],
};

/** A `<degree-value>`'s semitones above the root, unaltered (7 is the dominant's seventh). */
const DEGREE_SEMITONES: Record<number, number> = { 1: 0, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9, 7: 10, 9: 14, 11: 17, 13: 21 };

/** The degree an interval of a chord stands for, for `<degree>`'s alter and subtract. */
const degreeOf = (semitones: number): number =>
    [1, 2, 2, 3, 3, 4, 5, 5, 5, 6, 7, 7][semitones % 12] + (semitones >= 12 ? 7 : 0);

const pitchClassOf = (element: Element | null, prefix: 'root' | 'bass'): number | null => {
    if (!element) return null;
    const step = childText(element, `${prefix}-step`).toUpperCase();
    if (!(step in STEP_TO_SEMITONE)) return null;
    const alter = Math.round(parseNumber(childText(element, `${prefix}-alter`), 0));
    return (((STEP_TO_SEMITONE[step] + alter) % 12) + 12) % 12;
};

/**
 * The keys a `<harmony>` sounds: its root's chord of `<kind>` with `<degree>`'s changes, over its
 * bass. Null is N.C. (`kind` none); undefined is one that names no root (a function, a numeral),
 * which is left out.
 */
function harmonyKeys(harmonyEl: Element): number[] | null | undefined {
    const kind = lower(childText(harmonyEl, 'kind'));
    if (kind === 'none') return null;
    const root = pitchClassOf(child(harmonyEl, 'root'), 'root');
    if (root === null) return undefined;
    let intervals = [...(KIND_INTERVALS[kind] ?? KIND_INTERVALS.major)];
    childElements(harmonyEl, 'degree').forEach(degreeEl => {
        const value = parseIntText(child(degreeEl, 'degree-value'), 0);
        const base = DEGREE_SEMITONES[value];
        if (base === undefined) return;
        const alter = Math.round(parseNumber(childText(degreeEl, 'degree-alter'), 0));
        const type = lower(childText(degreeEl, 'degree-type'));
        if (type === 'alter' || type === 'subtract') intervals = intervals.filter(interval => degreeOf(interval) !== value);
        if (type === 'add' || type === 'alter') intervals.push(base + alter);
    });
    const keys = [...new Set(intervals)].sort((a, b) => a - b).map(interval => CHORD_ROOT_BASE + root + interval);
    const bass = pitchClassOf(child(harmonyEl, 'bass'), 'bass') ?? root;
    return [CHORD_BASS_BASE + bass, ...keys];
}

/** The channel the chords play on: one no part takes, never the drums'. */
function freeChannel(parts: PartInfo[]): number {
    const taken = new Set(parts.flatMap(part => [part.channel, ...Object.values(part.instruments).map(instrument => instrument.channel)]));
    return [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15].find(channel => !taken.has(channel)) ?? 15;
}

/**
 * The chord symbols of all the parts as notes of the chords' track: each held from where it is
 * to the next (or the end of the score), struck again at each bar so a piano does not fade out.
 * A symbol two parts carry at one time is played once.
 */
function chordNotes(playbacks: PartPlayback[], partIndex: number, channel: number): NoteEvent[] {
    const byTick = new Map<number, ChordMark>();
    playbacks.flatMap(playback => playback.chords).sort((a, b) => a.tick - b.tick).forEach(mark => {
        if (!byTick.has(mark.tick)) byTick.set(mark.tick, mark);
    });
    const marks = [...byTick.values()];
    const end = Math.max(0, ...playbacks.map(playback => playback.end));
    const bars = [...new Set(playbacks.flatMap(playback => playback.measureStarts))].sort((a, b) => a - b);
    const notes: NoteEvent[] = [];
    marks.forEach((mark, index) => {
        const until = index + 1 < marks.length ? marks[index + 1].tick : end;
        if (!mark.keys || until <= mark.tick) return;
        const cuts = [mark.tick, ...bars.filter(bar => bar > mark.tick && bar < until), until];
        for (let at = 0; at + 1 < cuts.length; at++) {
            for (const midi of mark.keys) {
                notes.push({ tick: cuts[at], duration: cuts[at + 1] - cuts[at], midi, velocity: CHORDS_VELOCITY, partIndex, channel, program: CHORDS_PROGRAM });
            }
        }
    });
    return notes;
}

const SCORE_PART_TAG = 'score-part';
const MIDI_INSTRUMENT_TAG = 'midi-instrument';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const lower = (value: string | null | undefined) => (value || '').trim().toLowerCase();

const descendants = (root: Document | Element, tagName: string) => {
    const byName = Array.from(root.getElementsByTagName(tagName));
    const byNamespace = Array.from(root.getElementsByTagNameNS('*', tagName));
    return Array.from(new Set([...byName, ...byNamespace]));
};

const childElements = (element: Element, tagName?: string) =>
    Array.from(element.children).filter(child => !tagName || child.localName === tagName);

const child = (element: Element, tagName: string) =>
    childElements(element, tagName)[0] || null;

const childText = (element: Element, tagName: string) =>
    child(element, tagName)?.textContent?.trim() || '';

/**
 * A number, or `fallback` when the text is missing or blank: `Number('')` and
 * `Number(null)` are 0, which read a `<midi-instrument>` without `<volume>`
 * as volume 0 and played the server's ABC scores in silence.
 */
const parseNumber = (value: string | null | undefined, fallback = 0) => {
    if (value == null || value.trim() === '') return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

const parseIntText = (element: Element | null, fallback = 0) =>
    element ? Math.round(parseNumber(element.textContent, fallback)) : fallback;

const parseMidiProgram = (value: string | null | undefined, fallback = 0) =>
    clamp(Math.round(parseNumber(value, fallback + 1)) - 1, 0, 127);

const parseMidiChannel = (value: string | null | undefined) => {
    if (!value) return undefined;
    return clamp(Math.round(parseNumber(value, 1)) - 1, 0, 15);
};

const parseMidiValue = (value: string | null | undefined, fallback: number) => {
    if (!value) return fallback;
    return clamp(Math.round(parseNumber(value, fallback)), 0, 127);
};

const textIncludes = (haystack: string, needles: string[]) =>
    needles.some(needle => haystack.includes(needle));

function inferProgramFromName(name: string): number {
    const value = lower(name);
    if (textIncludes(value, ['piccolo'])) return 72;
    if (textIncludes(value, ['flute', 'flöte'])) return 73;
    if (textIncludes(value, ['recorder'])) return 74;
    if (textIncludes(value, ['oboe'])) return 68;
    if (textIncludes(value, ['english horn', 'cor anglais'])) return 69;
    if (textIncludes(value, ['bassoon', 'fagott'])) return 70;
    if (textIncludes(value, ['clarinet', 'klarinette'])) return 71;
    if (textIncludes(value, ['sax'])) return 65;
    if (textIncludes(value, ['trumpet', 'trompete'])) return 56;
    if (textIncludes(value, ['trombone'])) return 57;
    if (textIncludes(value, ['tuba'])) return 58;
    if (textIncludes(value, ['french horn', 'horn'])) return 60;
    if (textIncludes(value, ['violin', 'fiddle'])) return 40;
    if (textIncludes(value, ['viola'])) return 41;
    if (textIncludes(value, ['cello', 'violoncello'])) return 42;
    if (textIncludes(value, ['contrabass', 'double bass'])) return 43;
    if (textIncludes(value, ['pizzicato'])) return 45;
    if (textIncludes(value, ['strings', 'string ensemble'])) return 48;
    if (textIncludes(value, ['harp'])) return 46;
    if (textIncludes(value, ['choir', 'chorus', 'aahs'])) return 52;
    if (textIncludes(value, ['voice', 'vocal', 'soprano', 'alto', 'tenor', 'baritone', 'bass voice'])) return 53;
    if (textIncludes(value, ['organ'])) return 19;
    if (textIncludes(value, ['harpsichord'])) return 6;
    if (textIncludes(value, ['glockenspiel'])) return 9;
    if (textIncludes(value, ['vibraphone'])) return 11;
    if (textIncludes(value, ['marimba'])) return 12;
    if (textIncludes(value, ['xylophone'])) return 13;
    if (textIncludes(value, ['tubular bells'])) return 14;
    if (textIncludes(value, ['electric guitar'])) return 27;
    if (textIncludes(value, ['guitar'])) return 24;
    if (textIncludes(value, ['electric bass'])) return 33;
    if (textIncludes(value, ['bass'])) return 32;
    if (textIncludes(value, ['piano', 'keyboard'])) return 0;
    if (textIncludes(value, ['drum', 'percussion', 'perc.', 'timpani'])) return 0;
    return 0;
}

function isPercussionName(name: string): boolean {
    return textIncludes(lower(name), ['drum', 'percussion', 'perc.', 'timpani', 'cymbal', 'snare', 'kick', 'hi-hat']);
}

function allocateChannel(partIndex: number, preferred?: number, percussion = false): number {
    if (percussion) return 9;
    if (preferred !== undefined && preferred !== 9) return preferred;

    const melodicChannels = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
    return melodicChannels[partIndex % melodicChannels.length];
}

function parseScoreParts(doc: Document): PartInfo[] {
    const scoreParts = descendants(doc, SCORE_PART_TAG);

    return scoreParts.map((partEl, partIndex) => {
        const id = partEl.getAttribute('id') || `part-${partIndex + 1}`;
        const name = childText(partEl, 'part-name') ||
            childText(partEl, 'part-abbreviation') ||
            childText(partEl, 'instrument-name') ||
            `Part ${partIndex + 1}`;
        const instruments: Record<string, InstrumentInfo> = {};
        let preferredProgram: number | undefined;
        let preferredChannel: number | undefined;
        let preferredVolume = 100;
        let preferredPan: number | undefined;
        let hasUnpitched = false;

        childElements(partEl, MIDI_INSTRUMENT_TAG).forEach(midiInstrumentEl => {
            const instrumentId = midiInstrumentEl.getAttribute('id') || '';
            const program = parseMidiProgram(childText(midiInstrumentEl, 'midi-program') || null, inferProgramFromName(name));
            const channel = parseMidiChannel(childText(midiInstrumentEl, 'midi-channel') || null);
            const volume = parseNumber(childText(midiInstrumentEl, 'volume'), preferredVolume);
            const pan = child(midiInstrumentEl, 'pan') ? parseNumber(childText(midiInstrumentEl, 'pan'), 64) : undefined;
            const unpitched = child(midiInstrumentEl, 'midi-unpitched')
                ? parseMidiValue(childText(midiInstrumentEl, 'midi-unpitched'), 35)
                : undefined;

            const info: InstrumentInfo = { program, channel, volume, pan, unpitched };
            if (instrumentId) instruments[instrumentId] = info;
            if (preferredProgram === undefined) preferredProgram = program;
            if (preferredChannel === undefined && channel !== undefined) preferredChannel = channel;
            if (volume !== undefined) preferredVolume = volume;
            if (preferredPan === undefined && pan !== undefined) preferredPan = pan;
            if (unpitched !== undefined) hasUnpitched = true;
        });

        const isPercussion = hasUnpitched || preferredChannel === 9 || isPercussionName(name);
        const program = preferredProgram ?? inferProgramFromName(name);

        return {
            id,
            name,
            program,
            channel: allocateChannel(partIndex, preferredChannel, isPercussion),
            volume: clamp(preferredVolume / 100, 0, 1),
            pan: preferredPan,
            isPercussion,
            instruments,
        };
    });
}

function parseTempo(directionEl: Element): number | null {
    const sound = child(directionEl, 'sound');
    const soundTempo = parseNumber(sound?.getAttribute('tempo'), NaN);
    if (Number.isFinite(soundTempo) && soundTempo > 0) return soundTempo;

    const metronome = child(child(directionEl, 'direction-type') || directionEl, 'metronome');
    const perMinute = childText(metronome || directionEl, 'per-minute');
    const bpm = parseNumber(perMinute, NaN);
    return Number.isFinite(bpm) && bpm > 0 ? bpm : null;
}

function durationToTicks(durationEl: Element | null, divisions: number): number {
    if (!durationEl) return 0;
    const duration = parseNumber(durationEl.textContent, 0);
    if (duration <= 0 || divisions <= 0) return 0;
    return Math.min(MAX_VLQ, Math.round(duration / divisions * PPQ));
}

function pitchToMidi(noteEl: Element, transposeSemitones: number, fallbackUnpitched?: number): number | null {
    const pitch = child(noteEl, 'pitch');
    if (pitch) {
        const step = childText(pitch, 'step').toUpperCase();
        const octave = parseIntText(child(pitch, 'octave'), 4);
        if (!(step in STEP_TO_SEMITONE)) return null;

        const alterEl = child(pitch, 'alter');
        const accidental = lower(childText(noteEl, 'accidental'));
        const alter = alterEl
            ? Math.round(parseNumber(alterEl.textContent, 0))
            : (ACCIDENTAL_TO_ALTER[accidental] ?? 0);

        return clamp((octave + 1) * 12 + STEP_TO_SEMITONE[step] + alter + transposeSemitones, 0, 127);
    }

    if (child(noteEl, 'unpitched')) {
        return clamp(fallbackUnpitched ?? 35, 0, 127);
    }

    return null;
}

function addTempo(tempos: TempoEvent[], tick: number, bpm: number) {
    const rounded = Math.round(bpm * 100) / 100;
    const existing = tempos.find(event => event.tick === tick);
    if (existing) {
        existing.bpm = rounded;
        return;
    }
    tempos.push({ tick, bpm: rounded });
}

function addTimeSignature(timeSignatures: TimeSignatureEvent[], tick: number, numerator: number, denominator: number) {
    if (numerator <= 0 || denominator <= 0) return;
    const existing = timeSignatures.find(event => event.tick === tick);
    if (existing) {
        existing.numerator = numerator;
        existing.denominator = denominator;
        return;
    }
    timeSignatures.push({ tick, numerator, denominator });
}

function sortAbsoluteEvents(events: AbsoluteMidiEvent[]) {
    const priority = (event: AbsoluteMidiEvent) => {
        if (event.type === 'trackName') return 0;
        if (event.type === 'setTempo' || event.type === 'timeSignature' || event.type === 'programChange') return 1;
        if (event.type === 'controller') return 2;
        if (event.type === 'noteOff') return 3;
        if (event.type === 'noteOn') return 4;
        if (event.type === 'endOfTrack') return 9;
        return 5;
    };

    return [...events].sort((a, b) => a.absoluteTime - b.absoluteTime || priority(a) - priority(b));
}

function toDeltaEvents(events: AbsoluteMidiEvent[]): MidiEvent[] {
    let previous = 0;
    return sortAbsoluteEvents(events).map(event => {
        const { absoluteTime, ...rest } = event;
        // A gap longer than a VLQ holds (the sum of many capped durations)
        // is shortened: the file is broken there anyway.
        const deltaTime = Math.min(MAX_VLQ, Math.max(0, absoluteTime - previous));
        previous = absoluteTime;
        return { ...rest, deltaTime } as MidiEvent;
    });
}

function buildMidi(parts: PartInfo[], notes: NoteEvent[], tempos: TempoEvent[], timeSignatures: TimeSignatureEvent[]) {
    const maxTick = Math.max(0, arrayMax(notes, note => note.tick + note.duration));
    const metaEvents: AbsoluteMidiEvent[] = [
        { absoluteTime: 0, deltaTime: 0, meta: true, type: 'trackName', text: 'MusicXML Playback' },
    ];

    const normalizedTempos = [...tempos].sort((a, b) => a.tick - b.tick);
    if (!normalizedTempos.some(event => event.tick === 0)) {
        normalizedTempos.unshift({ tick: 0, bpm: DEFAULT_TEMPO });
    }
    normalizedTempos.forEach(event => {
        metaEvents.push({
            absoluteTime: event.tick,
            deltaTime: 0,
            meta: true,
            type: 'setTempo',
            microsecondsPerBeat: Math.round(60000000 / event.bpm),
        });
    });

    timeSignatures
        .sort((a, b) => a.tick - b.tick)
        .forEach(event => {
            metaEvents.push({
                absoluteTime: event.tick,
                deltaTime: 0,
                meta: true,
                type: 'timeSignature',
                numerator: event.numerator,
                denominator: event.denominator,
                metronome: 24,
                thirtyseconds: 8,
            });
        });
    metaEvents.push({ absoluteTime: maxTick, deltaTime: 0, meta: true, type: 'endOfTrack' });

    const tracks: MidiEvent[][] = [toDeltaEvents(metaEvents)];

    parts.forEach((part, partIndex) => {
        const trackNotes = notes.filter(note => note.partIndex === partIndex);
        if (trackNotes.length === 0) return;

        const endTick = arrayMax(trackNotes, note => note.tick + note.duration);
        const trackEvents: AbsoluteMidiEvent[] = [
            { absoluteTime: 0, deltaTime: 0, meta: true, type: 'trackName', text: part.name },
            { absoluteTime: 0, deltaTime: 0, type: 'programChange', channel: part.channel, programNumber: part.program },
            { absoluteTime: 0, deltaTime: 0, type: 'controller', channel: part.channel, controllerType: 7, value: Math.round(part.volume * 127) },
        ];

        if (part.pan !== undefined) {
            trackEvents.push({
                absoluteTime: 0,
                deltaTime: 0,
                type: 'controller',
                channel: part.channel,
                controllerType: 10,
                value: clamp(Math.round(part.pan), 0, 127),
            });
        }

        const currentProgramByChannel: Record<number, number> = { [part.channel]: part.program };
        [...trackNotes].sort((a, b) => a.tick - b.tick).forEach(note => {
            if (currentProgramByChannel[note.channel] !== note.program) {
                trackEvents.push({
                    absoluteTime: note.tick,
                    deltaTime: 0,
                    type: 'programChange',
                    channel: note.channel,
                    programNumber: note.program,
                });
                currentProgramByChannel[note.channel] = note.program;
            }

            const velocity = clamp(Math.round(note.velocity * 127), 1, 127);
            trackEvents.push({
                absoluteTime: note.tick,
                deltaTime: 0,
                type: 'noteOn',
                channel: note.channel,
                noteNumber: note.midi,
                velocity,
            });
            trackEvents.push({
                absoluteTime: note.tick + note.duration,
                deltaTime: 0,
                type: 'noteOff',
                channel: note.channel,
                noteNumber: note.midi,
                velocity: 64,
            });
        });

        trackEvents.push({ absoluteTime: endTick, deltaTime: 0, meta: true, type: 'endOfTrack' });
        tracks.push(toDeltaEvents(trackEvents));
    });

    const midiData: MidiData = {
        header: {
            format: 1,
            numTracks: tracks.length,
            ticksPerBeat: PPQ,
        },
        tracks,
    };

    const bytes = new Uint8Array(writeMidi(midiData));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function parsePart(
    partEl: Element,
    part: PartInfo,
    partIndex: number,
    tempos: TempoEvent[],
    timeSignatures: TimeSignatureEvent[],
): PartPlayback {
    const notes: NoteEvent[] = [];
    const chords: ChordMark[] = [];
    const measureStarts: number[] = [];
    const openTies = new Map<string, NoteEvent>();
    let divisions = 1;
    let currentTick = 0;
    let lastNoteStart = 0;
    let transposeSemitones = 0;

    childElements(partEl, 'measure').forEach(measureEl => {
        measureStarts.push(currentTick);
        childElements(measureEl).forEach(item => {
            if (item.tagName === 'attributes') {
                const divisionsEl = child(item, 'divisions');
                if (divisionsEl) divisions = Math.max(1, parseIntText(divisionsEl, divisions));

                const transposeEl = child(item, 'transpose');
                if (transposeEl) {
                    const chromatic = parseIntText(child(transposeEl, 'chromatic'), 0);
                    const octaveChange = parseIntText(child(transposeEl, 'octave-change'), 0);
                    transposeSemitones = chromatic + octaveChange * 12;
                }

                const timeEl = child(item, 'time');
                if (timeEl) {
                    const beats = parseIntText(child(timeEl, 'beats'), 4);
                    const beatType = parseIntText(child(timeEl, 'beat-type'), 4);
                    addTimeSignature(timeSignatures, currentTick, beats, beatType);
                }
                return;
            }

            if (item.tagName === 'direction') {
                const bpm = parseTempo(item);
                if (bpm) addTempo(tempos, currentTick, bpm);
                return;
            }

            if (item.tagName === 'harmony') {
                // A drum part's symbols are not its chords.
                if (part.isPercussion) return;
                const keys = harmonyKeys(item);
                if (keys === undefined) return;
                const offset = child(item, 'offset') ? durationToTicks(child(item, 'offset'), divisions) : 0;
                chords.push({ tick: Math.max(0, currentTick + offset), keys });
                return;
            }

            if (item.tagName === 'backup') {
                currentTick = Math.max(0, currentTick - durationToTicks(child(item, 'duration'), divisions));
                return;
            }

            if (item.tagName === 'forward') {
                currentTick += durationToTicks(child(item, 'duration'), divisions);
                return;
            }

            if (item.tagName !== 'note') return;

            const duration = durationToTicks(child(item, 'duration'), divisions);
            const isChord = Boolean(child(item, 'chord'));
            const isGrace = Boolean(child(item, 'grace'));
            const startTick = isChord ? lastNoteStart : currentTick;

            const instrumentId = child(item, 'instrument')?.getAttribute('id') || '';
            const instrument = instrumentId ? part.instruments[instrumentId] : undefined;
            const channel = instrument?.channel ?? part.channel;
            const program = instrument?.program ?? part.program;
            const velocity = part.volume;
            const midi = !child(item, 'rest')
                ? pitchToMidi(item, transposeSemitones, instrument?.unpitched)
                : null;

            if (!isGrace && midi !== null && duration > 0) {
                const voice = childText(item, 'voice') || '1';
                const tieKey = `${voice}:${channel}:${midi}`;
                const tieTypes = childElements(item, 'tie').map(tie => tie.getAttribute('type'));
                const hasTieStart = tieTypes.includes('start');
                const hasTieStop = tieTypes.includes('stop');
                const openTie = openTies.get(tieKey);

                if (hasTieStop && openTie) {
                    openTie.duration = Math.max(openTie.duration, startTick + duration - openTie.tick);
                    if (!hasTieStart) openTies.delete(tieKey);
                } else {
                    const note: NoteEvent = { tick: startTick, duration, midi, velocity, partIndex, channel, program };
                    notes.push(note);
                    if (hasTieStart) openTies.set(tieKey, note);
                }
            }

            if (!isChord && !isGrace) {
                lastNoteStart = startTick;
                currentTick += duration;
            }
        });
    });

    return { notes, chords, measureStarts, end: currentTick };
}

export class MusicXmlPlaybackService {
    static toMidiArrayBuffer(xmlContent: string): ArrayBuffer {
        const doc = new DOMParser().parseFromString(xmlContent, 'application/xml');
        const parserError = descendants(doc, 'parsererror')[0];
        if (parserError) {
            throw new Error(parserError.textContent?.trim() || 'Invalid MusicXML document.');
        }

        const parts = parseScoreParts(doc);
        if (parts.length === 0) {
            throw new Error('No MusicXML parts were found.');
        }

        const tempos: TempoEvent[] = [{ tick: 0, bpm: DEFAULT_TEMPO }];
        const timeSignatures: TimeSignatureEvent[] = [];
        const notes: NoteEvent[] = [];

        const playbacks: PartPlayback[] = [];
        parts.forEach((partInfo, partIndex) => {
            const partEl = descendants(doc, 'part')
                .find(candidate => candidate.getAttribute('id') === partInfo.id);
            if (!partEl) return;
            const playback = parsePart(partEl, partInfo, partIndex, tempos, timeSignatures);
            playbacks.push(playback);
            // A loop, not push(...): a part with more notes than fit as
            // arguments threw RangeError.
            for (const note of playback.notes) notes.push(note);
        });

        const chordsIndex = parts.length;
        const channel = freeChannel(parts);
        const chords = chordNotes(playbacks, chordsIndex, channel);
        if (chords.length > 0) {
            parts.push({ id: '', name: CHORDS_TRACK_NAME, program: CHORDS_PROGRAM, channel, volume: CHORDS_VOLUME, isPercussion: false, instruments: {} });
            for (const note of chords) notes.push(note);
        }

        if (notes.length === 0) {
            throw new Error('No playable MusicXML notes were found.');
        }

        return buildMidi(parts, notes, tempos, timeSignatures);
    }
}
