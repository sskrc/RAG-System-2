import { kanaToRomaji, kanas, romajis } from './JapaneseData';
import type { UfDataDocument, UfTrack, UfNote } from './UtaformatixProcessor';

export enum JapaneseLyricsType {
    Unknown = "Unknown",
    RomajiCv = "RomajiCv",
    RomajiVcv = "RomajiVcv",
    KanaCv = "KanaCv",
    KanaVcv = "KanaVcv"
}

// Words.kt helpers
export function isKana(text: string): boolean {
    return kanas.includes(text);
}

export function isRomaji(text: string): boolean {
    return romajis.includes(text);
}

export function toRomaji(text: string): string {
    const entry = kanaToRomaji.find(item => item[0] === text);
    return entry ? entry[1] : text;
}

export function toKana(text: string): string {
    const entry = kanaToRomaji.find(item => item[1] === text);
    return entry ? entry[0] : text;
}
const romajiTails = ['a', 'i', 'u', 'e', 'o', 'n', '-'];
function isRomajiTail(char: string): boolean {
    return romajiTails.includes(char);
}

// Analysis.kt
export function analyseJapaneseLyricsTypeForProject(project: UfDataDocument['project']): JapaneseLyricsType {
    if (project.tracks.length === 0) return JapaneseLyricsType.Unknown;

    const maxNoteCount = Math.max(...project.tracks.map(t => t.notes.length));
    const minNoteCount = maxNoteCount * 0.1;

    const availableResults = project.tracks
        .filter(t => t.notes.length >= minNoteCount)
        .map(t => analyseLyricsTypeForTrack(t))
        .filter((t, i, self) => self.indexOf(t) === i) // distinct
        .filter(t => t !== JapaneseLyricsType.Unknown);

    if (availableResults.length > 1) {
        return JapaneseLyricsType.Unknown;
    } else {
        return availableResults[0] || JapaneseLyricsType.Unknown;
    }
}

function analyseLyricsTypeForTrack(track: UfTrack): JapaneseLyricsType {
    const total = track.notes.length;
    if (total === 0) return JapaneseLyricsType.Unknown;

    const types = track.notes.map(n => checkNoteType(n));
    const typeCounts: Record<string, number> = {};

    Object.values(JapaneseLyricsType).forEach(type => {
        typeCounts[type] = types.filter(t => t === type).length;
    });

    const MIN_RELIABLE_PERCENTAGE = 0.7;

    for (const type of Object.values(JapaneseLyricsType)) {
        if (typeCounts[type] / total > MIN_RELIABLE_PERCENTAGE) {
            return type as JapaneseLyricsType;
        }
    }

    return JapaneseLyricsType.Unknown;
}

function checkNoteType(note: UfNote): JapaneseLyricsType {
    let lyric = note.lyric;
    if (lyric.includes("_")) {
        lyric = lyric.substring(0, lyric.indexOf("_"));
    }
    if (lyric.includes(" ")) {
        const mainLyric = lyric.substring(lyric.indexOf(" ") + 1);
        if (isKana(mainLyric)) return JapaneseLyricsType.KanaVcv;
        if (isRomaji(mainLyric)) return JapaneseLyricsType.RomajiVcv;
    } else {
        if (isKana(lyric)) return JapaneseLyricsType.KanaCv;
        if (isRomaji(lyric)) return JapaneseLyricsType.RomajiCv;
    }
    return JapaneseLyricsType.Unknown;
}

// Cleanup.kt
function cleanupJapaneseLyrics(tracks: UfTrack[], type: JapaneseLyricsType): UfTrack[] {
    switch (type) {
        case JapaneseLyricsType.Unknown: return tracks;
        case JapaneseLyricsType.RomajiCv: return cleanupTracks(tracks, cleanupAsRomajiCV);
        case JapaneseLyricsType.RomajiVcv: return cleanupTracks(tracks, cleanupAsRomajiVCV);
        case JapaneseLyricsType.KanaCv: return cleanupTracks(tracks, cleanupAsKanaCV);
        case JapaneseLyricsType.KanaVcv: return cleanupTracks(tracks, cleanupAsKanaVCV);
        default: return tracks;
    }
}

function cleanupTracks(tracks: UfTrack[], cleaner: (s: string) => string): UfTrack[] {
    return tracks.map(track => ({
        ...track,
        notes: track.notes.map(note => ({
            ...note,
            lyric: cleaner(note.lyric)
        }))
    }));
}

function cleanupAsRomajiCV(text: string): string {
    if (!text) return text;
    let result = text.toLowerCase().trim();
    while (result.startsWith('?')) result = result.substring(1);

    const maxLength = Math.max(...romajis.map(r => r.length));
    for (let len = maxLength; len >= 1; len--) {
        const sub = result.substring(0, len);
        if (isRomaji(sub)) {
            result = sub;
            break;
        }
    }
    return result;
}

function cleanupAsRomajiVCV(text: string): string {
    if (!text) return text;
    let result = text.toLowerCase().trim();
    if (!result.includes(" ")) return cleanupAsRomajiCV(result);

    const blankPos = result.indexOf(" ");
    let body = "";
    const maxLength = Math.max(...romajis.map(r => r.length));

    for (let len = 1; len <= maxLength; len++) {
        const startPos = blankPos + 1;
        const endPos = startPos + len;
        if (result.length < endPos) break;
        const sub = result.substring(startPos, endPos);
        if (isRomaji(sub)) {
            body = sub;
            break;
        }
    }

    const prefixChar = result[blankPos - 1];
    if (body.length > 0 && isRomajiTail(prefixChar)) {
        result = `${prefixChar} ${body}`;
    }
    return result;
}

function cleanupAsKanaCV(text: string): string {
    if (!text) return text;
    let result = text.trim();

    let sub: string;
    for (let i = 0; i < result.length; i++) {
        if (i + 2 <= result.length) {
            sub = result.substring(i, i + 2);
            if (!isKana(sub)) {
                sub = result.substring(i, i + 1);
            }
        } else {
            sub = result.substring(i, i + 1);
        }
        if (isKana(sub)) {
            result = sub;
            break;
        }
    }
    return result;
}

function cleanupAsKanaVCV(text: string): string {
    if (!text) return text;
    let result = text.trim();
    if (!result.includes(" ")) return cleanupAsKanaCV(result);

    const blankPos = result.indexOf(" ");
    const startPos = blankPos + 1;
    let body = "";

    if (startPos + 2 <= result.length) {
        body = result.substring(startPos, startPos + 2);
        if (!isKana(body)) {
            body = result.substring(startPos, startPos + 1);
        }
    } else {
        body = result.substring(startPos, startPos + 1);
    }

    const prefixChar = result[blankPos - 1];
    if (isKana(body) && isRomajiTail(prefixChar)) {
        result = `${prefixChar} ${body}`;
    }
    return result;
}

// Conversion.kt
export function convertJapaneseLyrics(project: UfDataDocument['project'], targetType: JapaneseLyricsType): UfDataDocument['project'] {
    const sourceType = analyseJapaneseLyricsTypeForProject(project);
    // If source type is unknown, try to determine based on the assumption of what is currently present
    // But for now, let's trust the analysis or maybe we receive sourceType as argument (TODO: check if we should pass sourceType explicitly)
    // The reference implementation uses project.japaneseLyricsType which is likely populated by analysis.

    let tracks = cleanupJapaneseLyrics(project.tracks, sourceType);

    const sourceIsRomaji = [JapaneseLyricsType.RomajiCv, JapaneseLyricsType.RomajiVcv].includes(sourceType);
    const targetIsRomaji = [JapaneseLyricsType.RomajiCv, JapaneseLyricsType.RomajiVcv].includes(targetType);
    const sourceIsCv = [JapaneseLyricsType.RomajiCv, JapaneseLyricsType.KanaCv].includes(sourceType);
    const targetIsCv = [JapaneseLyricsType.RomajiCv, JapaneseLyricsType.KanaCv].includes(targetType);

    if (sourceIsRomaji && !targetIsRomaji) {
        tracks = convertRomajiToKana(tracks);
    } else if (!sourceIsRomaji && targetIsRomaji) {
        tracks = convertKanaToRomaji(tracks);
    }

    if (sourceIsCv && !targetIsCv) {
        tracks = convertCVToVCV(tracks);
    } else if (!sourceIsCv && targetIsCv) {
        tracks = convertVCVToCV(tracks);
    }

    // Note: Vowel connections logic from Conversion.kt is skipped for now as it relies on format specifics (Ust)
    // but we can add it if needed. The reference implementation says "if (targetFormat == Format.Ust)".
    // We can assume we might want to run it if target is VCV? No, check reference:
    // "if (targetFormat == Format.Ust) tracks = convertVowelConnections(tracks, targetType)"
    // Since we are not passing format here, we skip it for now.

    return {
        ...project,
        tracks: tracks
    };
}

function convertRomajiToKana(tracks: UfTrack[]): UfTrack[] {
    return convertBetweenRomajiAndKana(tracks, toKana);
}

function convertKanaToRomaji(tracks: UfTrack[]): UfTrack[] {
    return convertBetweenRomajiAndKana(tracks, toRomaji);
}

function convertBetweenRomajiAndKana(tracks: UfTrack[], converter: (s: string) => string): UfTrack[] {
    return tracks.map(track => ({
        ...track,
        notes: track.notes.map(note => {
            const lyric = note.lyric;
            if (lyric.includes(" ")) {
                const blankPos = lyric.indexOf(" ");
                const head = lyric.substring(0, blankPos);
                const body = lyric.substring(blankPos + 1);
                return { ...note, lyric: `${head} ${converter(body)}` };
            } else {
                return { ...note, lyric: converter(lyric) };
            }
        })
    }));
}

function convertCVToVCV(tracks: UfTrack[]): UfTrack[] {
    return tracks.map(track => {
        const newNotes = [...track.notes];
        let lastTail = "-";

        for (let i = 0; i < newNotes.length; i++) {
            let tail = lastTail;
            if (i > 0 && newNotes[i].tickOn > newNotes[i - 1].tickOff) {
                tail = "-";
            }

            const currentLyric = newNotes[i].lyric;
            if (isKana(currentLyric)) {
                const romaji = toRomaji(currentLyric);
                lastTail = romaji.slice(-1);
                newNotes[i] = { ...newNotes[i], lyric: `${tail} ${currentLyric}` };
            } else if (isRomaji(currentLyric)) {
                lastTail = currentLyric.slice(-1);
                newNotes[i] = { ...newNotes[i], lyric: `${tail} ${currentLyric}` };
            } else {
                lastTail = "-";
            }
        }
        return { ...track, notes: newNotes };
    });
}

function convertVCVToCV(tracks: UfTrack[]): UfTrack[] {
    return tracks.map(track => ({
        ...track,
        notes: track.notes.map(note => {
            const lyric = note.lyric;
            if (!lyric.includes(" ")) return note;

            const blankPos = lyric.indexOf(" ");
            const body = lyric.substring(blankPos + 1);
            if (isKana(body) || isRomaji(body)) {
                return { ...note, lyric: body };
            }
            return note;
        })
    }));
}
