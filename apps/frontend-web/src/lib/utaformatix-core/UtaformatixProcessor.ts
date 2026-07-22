export interface UfDataDocument {
    formatVersion: number;
    project: UfProject;
}

export interface UfProject {
    name: string;
    tracks: UfTrack[];
    timeSignatures: UfTimeSignature[];
    tempos: UfTempo[];
    measurePrefix: number;
}

export interface UfTrack {
    name: string;
    notes: UfNote[];
    pitch?: UfPitch | null;
}

export interface UfNote {
    key: number;
    lyric: string;
    tickOn: number;
    tickOff: number;
    phoneme?: string | null;
}

export interface UfPitch {
    ticks: number[];
    values: number[];
    isAbsolute: boolean;
}

export interface UfTimeSignature {
    measurePosition: number;
    numerator: number;
    denominator: number;
}

export interface UfTempo {
    tickPosition: number;
    bpm: number;
}

import { analyseJapaneseLyricsTypeForProject, convertJapaneseLyrics, JapaneseLyricsType } from './JapaneseLyrics';

export { JapaneseLyricsType };


// Type definitions matching UtaFormatix internal structure (simplified)
export interface ReplacementRule {
    filterType: 'None' | 'Exact' | 'Containing' | 'Prefix' | 'Suffix' | 'Regex';
    filter: string;
    matchType: 'All' | 'Exact' | 'Regex';
    from: string;
    to: string;
}


export class UtaformatixProcessor {

    static analyseJapaneseLyricsType(document: UfDataDocument): JapaneseLyricsType {
        return analyseJapaneseLyricsTypeForProject(document.project);
    }

    static convertJapanese(document: UfDataDocument, targetType: JapaneseLyricsType): UfDataDocument {
        const newProject = convertJapaneseLyrics(document.project, targetType);
        return { ...document, project: newProject };
    }

    /**
     * Fills gaps between notes if the gap is smaller than minRestLength.
     */
    static fillData(document: UfDataDocument, minRestLength: number): UfDataDocument {
        const newTracks = document.project.tracks.map(track => {
            if (track.notes.length < 2) return track;

            const newNotes = [...track.notes];
            // Sort notes just in case
            newNotes.sort((a, b) => a.tickOn - b.tickOn);

            for (let i = 0; i < newNotes.length - 1; i++) {
                const currentNote = newNotes[i];
                const nextNote = newNotes[i + 1];
                const gap = nextNote.tickOn - currentNote.tickOff;

                if (gap > 0 && gap < minRestLength) {
                    // Extend current note to fill gap
                    newNotes[i] = {
                        ...currentNote,
                        tickOff: nextNote.tickOn
                    };
                }
            }
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }

    /**
     * Replaces lyrics based on a set of rules.
     */
    static replaceLyrics(document: UfDataDocument, rules: ReplacementRule[]): UfDataDocument {
        const newTracks = document.project.tracks.map(track => {
            const newNotes = track.notes.map(note => {
                let lyric = note.lyric;

                for (const rule of rules) {
                    let match = false;
                    try {
                        switch (rule.filterType) {
                            case 'None': match = true; break;
                            case 'Exact': match = lyric === rule.filter; break;
                            case 'Containing': match = lyric.includes(rule.filter); break;
                            case 'Prefix': match = lyric.startsWith(rule.filter); break;
                            case 'Suffix': match = lyric.endsWith(rule.filter); break;
                            case 'Regex': match = new RegExp(rule.filter).test(lyric); break;
                        }
                    } catch (e) {
                        console.warn("Invalid filter regex", rule.filter);
                    }

                    if (match) {
                        try {
                            switch (rule.matchType) {
                                case 'All': lyric = rule.to; break;
                                case 'Exact': lyric = lyric.replace(rule.from, rule.to); break;
                                case 'Regex': lyric = lyric.replace(new RegExp(rule.from, 'g'), rule.to); break;
                            }
                        } catch (e) {
                            console.warn("Invalid replace regex", rule.from);
                        }
                    }
                }

                return { ...note, lyric };
            });
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }

    /**
     * Converts lyrics to Pinyin using a provided dictionary.
     */
    static convertToPinyin(document: UfDataDocument, dictionary: Record<string, string>): UfDataDocument {
        const newTracks = document.project.tracks.map(track => {
            const newNotes = track.notes.map(note => {
                const pinyin = dictionary[note.lyric];
                return pinyin ? { ...note, lyric: pinyin } : note;
            });
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }

    /**
     * Maps lyrics using a simple key-value map.
     */
    static mapLyrics(document: UfDataDocument, map: Record<string, string>): UfDataDocument {
        const newTracks = document.project.tracks.map(track => {
            const newNotes = track.notes.map(note => {
                // Handle placeholders like {from}-{to} logic?
                // The simple version maps exact matches
                // For complex mapping like "a - ga" -> "a ka", we need partial match
                // Reference uses "start - end" mapping usually for VCV

                // Simple implementation for now: exact match
                // If the user provided a map like "あ=a", we replace.

                // Advanced implementation would iterate keys and replace.
                let lyric = note.lyric;
                if (map[lyric]) {
                    lyric = map[lyric];
                }
                return { ...note, lyric };
            });
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }

    /**
     * Maps phonemes using a provided map.
     * Logic ported from PhonemesMapping.kt
     */
    static mapPhonemes(document: UfDataDocument, mapText: string): UfDataDocument {
        if (!mapText || mapText.trim().length === 0) return document;

        const mapLines = mapText.split('\n')
            .filter(line => line.includes('='))
            .map(line => {
                const parts = line.split('=');
                return { from: parts[0].trim(), to: parts[1].trim() };
            })
            .sort((a, b) => {
                const countA = a.from.split(' ').length;
                const countB = b.from.split(' ').length;
                if (countA !== countB) return countB - countA; // descending order of phonemes count
                return b.from.length - a.from.length; // descending order of length
            });

        const newTracks = document.project.tracks.map(track => {
            const newNotes = track.notes.map(note => {
                if (!note.phoneme) return note;

                const rawInput = note.phoneme.split(' ');
                const input = rawInput.map(p => ({ val: p, processed: false }));
                let output: { val: string, index: number }[] = [];

                for (const rule of mapLines) {
                    const keySplit = rule.from.split(' ');
                    for (let i = 0; i <= input.length - keySplit.length; i++) {
                        const subList = input.slice(i, i + keySplit.length);
                        // Check if match and not processed
                        const match = subList.every((p, idx) => p.val === keySplit[idx] && !p.processed); // Logic check: original uses "not converted yet"

                        // Original logic:
                        // if (subList.map { it.first } == keySplit && subList.map { it.second }.all { it })

                        if (match) {
                            output.push({ val: rule.to, index: i });
                            // Mark as processed
                            for (let j = 0; j < subList.length; j++) {
                                input[i + j].processed = true;
                            }
                        }
                    }
                }

                // Add remaining unprocessed
                input.forEach((p, index) => {
                    if (!p.processed) {
                        output.push({ val: p.val, index: index });
                    }
                });

                // Sort and join
                output = output.filter(o => o.val.trim() !== "").sort((a, b) => a.index - b.index);
                const newPhoneme = output.map(o => o.val).join(" ");

                return { ...note, phoneme: newPhoneme };
            });
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }

    /**
     * Helper to load dictionary from text content.
     */
    static parseDictionary(text: string, separator: string = ','): Record<string, string> {
        const dict: Record<string, string> = {};
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
            const [key, value] = line.split(separator).map(s => s.trim());
            if (key && value) {
                dict[key] = value;
            }
        }
        return dict;
    }

    /**
     * Helper to load simple map from text content (key=value format).
     */
    static parseMap(text: string): Record<string, string> {
        const dict: Record<string, string> = {};
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
            const [key, value] = line.split('=').map(s => s.trim());
            if (key && value) {
                dict[key] = value;
            }
        }
        return dict;
    }
    /**
     * Clears all phonemes from the document.
     * This is useful when converting between formats with incompatible phoneme systems,
     * forcing the target engine to regenerate phonemes from lyrics.
     */
    static clearPhonemes(document: UfDataDocument): UfDataDocument {
        const newTracks = document.project.tracks.map(track => {
            const newNotes = track.notes.map(note => ({ ...note, phoneme: null }));
            return { ...track, notes: newNotes };
        });

        return {
            ...document,
            project: {
                ...document.project,
                tracks: newTracks
            }
        };
    }
}
