// What the previews of voice-synthesis project files share
// (chat-features-2026-10-22.md F). Each format's parser is a pure function
// from the file's text to `VoiceProject`: the sentences it holds and who is
// to say them. The preview reads the sentences aloud with the app's own
// speech engine; nothing of the project's voice, tuning or accent is
// reproduced, and nothing the file names outside itself (a dictionary, a
// preset, an audio file) is followed.

/** The program a project file comes from. */
export type VoiceProjectApp = 'aivoice' | 'aivoice2' | 'cevio' | 'voicevox' | 'aivisspeech';

export interface VoiceLine {
    /** The character or cast the file names, when it names one. */
    speaker?: string;
    text: string;
}

export interface VoiceProject {
    app: VoiceProjectApp;
    lines: VoiceLine[];
    /** The file held more than the limits let through. */
    truncated: boolean;
}

/** The ceilings a file's own numbers and sizes are held to. */
export const VOICE_PROJECT_LIMITS = {
    /** Bytes of the file read at all. */
    maxBytes: 4 * 1024 * 1024,
    /** Sentences kept. */
    maxLines: 5000,
    /** Characters of one sentence kept. */
    maxLineChars: 5000,
    /** Characters of a speaker's name kept. */
    maxSpeakerChars: 200,
    /** How deep an XML document may nest. */
    maxXmlDepth: 32,
} as const;

/** Why a file could not be read as a project. */
export type VoiceProjectErrorCode = 'tooLarge' | 'tooDeep' | 'notJson' | 'notXml' | 'unexpectedShape';

export class VoiceProjectError extends Error {
    constructor(readonly code: VoiceProjectErrorCode) {
        super(code);
        this.name = 'VoiceProjectError';
    }
}

/** A string cut to `max` characters, trimmed; undefined when it is empty or not a string. */
export const cleanText = (value: unknown, max: number): string | undefined => {
    if (typeof value !== 'string') return undefined;
    const text = value.replace(/\r\n?/g, '\n').trim();
    return text ? text.slice(0, max) : undefined;
};

/** Collects lines up to the ceiling, remembering that it was reached. */
export class LineCollector {
    readonly lines: VoiceLine[] = [];
    truncated = false;

    /** Adds the sentence; false once the ceiling is reached. */
    add(text: unknown, speaker?: unknown): boolean {
        const clean = cleanText(text, VOICE_PROJECT_LIMITS.maxLineChars);
        if (!clean) return true;
        if (this.lines.length >= VOICE_PROJECT_LIMITS.maxLines) {
            this.truncated = true;
            return false;
        }
        const name = cleanText(speaker, VOICE_PROJECT_LIMITS.maxSpeakerChars);
        this.lines.push(name ? { speaker: name, text: clean } : { text: clean });
        return true;
    }
}

/** The JSON of a project, or the reason it is not one. */
export const readJson = (text: string): unknown => {
    if (text.length > VOICE_PROJECT_LIMITS.maxBytes) throw new VoiceProjectError('tooLarge');
    try {
        return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
        throw new VoiceProjectError('notJson');
    }
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
