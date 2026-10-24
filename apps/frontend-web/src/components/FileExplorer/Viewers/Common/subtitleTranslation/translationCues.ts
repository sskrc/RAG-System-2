/**
 * The pure part of translating a video's subtitles
 * (chat-features-2026-10-22.md I): the lines the server streams, what to ask
 * for next, and which translated cue is on screen. The hook that fetches is
 * `useSubtitleTranslation`.
 */

/**
 * One translated unit, as `POST files/:uuid/subtitle-translate` streams it:
 * a sentence, which joins the cues `index` to `last` and covers their time
 * (a cue alone is a fragment, and another language's fragments do not fall
 * where the source's do). Named a cue for the numbers it is told by.
 */
export interface TranslatedCue {
    /** The number of its first cue. */
    index: number;
    /** The number of its last cue (`index` for a unit of one). */
    last: number;
    start: number;
    end: number;
    text: string;
    /** The server could not translate this unit: this is the source text. */
    fallback: boolean;
    /** A dub's cue: the seconds it has to be spoken in. */
    room?: number;
}

/** A line of the stream. */
export type StreamLine =
    | { kind: 'cues'; total: number; cues: TranslatedCue[] }
    | { kind: 'done'; total: number }
    | { kind: 'error' };

/** What to ask for: by cue number, or by playback time. */
export type TranslationRequest = { from: number; count: number } | { at: number; count: number };

/** Cues asked for in one request (the server answers in batches of six units). */
export const REQUEST_CUES = 20;
/** Cues asked for in one request while the whole transcript is being filled (the server's most). */
export const FILL_REQUEST_CUES = 100;
/** How many cues past the one on screen are kept translated. */
export const LOOKAHEAD_CUES = 30;
/** A known cue this far (seconds) behind the playhead no longer says where it is. */
export const STALE_SECONDS = 10;
/** The longest line taken from the stream, in characters. */
export const MAX_LINE_CHARS = 1_000_000;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const asCue = (value: unknown): TranslatedCue | null => {
    if (!value || typeof value !== 'object') return null;
    const cue = value as Record<string, unknown>;
    if (!finite(cue.index) || !finite(cue.start) || !finite(cue.end) || typeof cue.text !== 'string') return null;
    return {
        index: cue.index,
        last: finite(cue.last) && cue.last >= cue.index ? cue.last : cue.index,
        start: cue.start,
        end: cue.end,
        text: cue.text,
        fallback: cue.fallback === true,
        ...(finite(cue.room) && cue.room > 0 ? { room: cue.room } : {}),
    };
};

/** One line of the stream; `null` for a line that is not one of the three. */
export const parseStreamLine = (line: string): StreamLine | null => {
    let value: unknown;
    try {
        value = JSON.parse(line);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (typeof record.error === 'string') return { kind: 'error' };
    if (record.done === true) return { kind: 'done', total: finite(record.total) ? record.total : 0 };
    if (Array.isArray(record.cues) && finite(record.total)) {
        return { kind: 'cues', total: record.total, cues: record.cues.map(asCue).filter((cue): cue is TranslatedCue => cue !== null) };
    }
    return null;
};

/**
 * The lines of a stream as it arrives in pieces: feed each decoded chunk to
 * `push`, which returns the lines it completed. A line longer than
 * [`MAX_LINE_CHARS`] is dropped with what follows it up to the next newline.
 */
export const lineSplitter = () => {
    let rest = '';
    let skipping = false;
    return {
        push(chunk: string): string[] {
            const lines: string[] = [];
            rest += chunk;
            for (let newline = rest.indexOf('\n'); newline >= 0; newline = rest.indexOf('\n')) {
                const line = rest.slice(0, newline).trim();
                rest = rest.slice(newline + 1);
                if (skipping) skipping = false;
                else if (line) lines.push(line);
            }
            if (rest.length > MAX_LINE_CHARS) {
                rest = '';
                skipping = true;
            }
            return lines;
        },
    };
};

/** The position of the last cue that began by `time`, or -1. */
const lastStartedAt = (cues: readonly TranslatedCue[], time: number): number => {
    let low = 0;
    let high = cues.length - 1;
    let found = -1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        if (cues[middle].start <= time) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return found;
};

/**
 * What to ask for next while the video is at `time`, or `null` when what is
 * wanted is translated. `cues` are sorted by index. By default what is wanted
 * is the lookahead past the one on screen; with `whole` (the transcript list
 * is open, and it shows all of it) it is every cue, from the playhead on and
 * then the ones before it.
 */
export const planRequest = (cues: readonly TranslatedCue[], total: number | null, time: number, whole = false): TranslationRequest | null => {
    const count = whole ? FILL_REQUEST_CUES : REQUEST_CUES;
    const current = cues[lastStartedAt(cues, time)];
    if (!current || time - current.end > STALE_SECONDS) return { at: Math.max(0, time), count };
    const known = new Set<number>();
    for (const cue of cues) for (let index = cue.index; index <= cue.last; index += 1) known.add(index);
    const end = total === null ? current.index + LOOKAHEAD_CUES : Math.min(total, whole ? total : current.index + LOOKAHEAD_CUES);
    for (let index = current.index; index < end; index += 1) {
        if (!known.has(index)) return { from: index, count };
    }
    if (whole && total !== null) {
        for (let index = 0; index < current.index; index += 1) {
            if (!known.has(index)) return { from: index, count };
        }
    }
    return null;
};

/** Units join the known ones by the number of their first cue (a later answer replaces an earlier), sorted. */
export const mergeCues = (known: readonly TranslatedCue[], more: readonly TranslatedCue[]): TranslatedCue[] => {
    const byIndex = new Map(known.map((cue) => [cue.index, cue]));
    for (const cue of more) byIndex.set(cue.index, cue);
    return [...byIndex.values()].sort((a, b) => a.index - b.index);
};

/** How long before a cue's start and after its end it stays on screen (as the transcript's own captions do). */
const LEAD_SECONDS = 0.15;
const TAIL_SECONDS = 0.6;

/** The translated cue on screen at `time`, or `null` between lines. `cues` are sorted by index (and so by start). */
export const captionAt = (cues: readonly TranslatedCue[], time: number): TranslatedCue | null => {
    if (!Number.isFinite(time)) return null;
    const at = lastStartedAt(cues, time + LEAD_SECONDS);
    if (at < 0) return null;
    const started = cues[at];
    const next = cues[at + 1];
    // A neighbour only bounds the tail when it is the very next unit.
    const limit = next && next.index === started.last + 1 ? Math.min(started.end + TAIL_SECONDS, next.start) : started.end + TAIL_SECONDS;
    return time <= Math.max(limit, started.start) ? started : null;
};

/** A line of the transcript list: a sentence translated, or a line of the original not yet. */
export interface TranscriptRow {
    id: string;
    start: number;
    end: number;
    text: string;
    /** What the row says in the original (the lines it stands for, joined). */
    source: string;
    /** The original is shown, the translation not being there (yet). */
    pending: boolean;
}

/** Times this close (seconds) are the same time: a line begins where a cue does. */
const SAME_TIME = 0.05;
/** A line that begins this long (seconds) after a unit ended is not in it. */
const ROW_TAIL = 0.3;

/**
 * The transcript list in the language chosen: each translated unit stands
 * for the lines of the original that begin while it is the latest unit
 * begun (a unit is a sentence, a line of the list is about one), once; a
 * line no unit covers (not translated yet, or the unit fell back to its
 * source) stays as it was, flagged `pending`. `lines` and `units` are in time
 * order.
 */
export const translatedRows = (
    lines: readonly { id: string; start: number; end: number; text: string }[],
    units: readonly TranslatedCue[],
): TranscriptRow[] => {
    const rows: TranscriptRow[] = [];
    const rowOfUnit = new Map<number, TranscriptRow>();
    let at = -1;
    for (const line of lines) {
        while (at + 1 < units.length && units[at + 1].start <= line.start + SAME_TIME) at += 1;
        const unit = at >= 0 ? units[at] : undefined;
        if (unit && !unit.fallback && line.start <= unit.end + ROW_TAIL) {
            const row = rowOfUnit.get(unit.index);
            if (row) row.source = `${row.source} ${line.text}`;
            else {
                const made = { id: `unit-${unit.index}`, start: unit.start, end: unit.end, text: unit.text, source: line.text, pending: false };
                rowOfUnit.set(unit.index, made);
                rows.push(made);
            }
        } else {
            rows.push({ id: line.id, start: line.start, end: line.end, text: line.text, source: line.text, pending: true });
        }
    }
    return rows;
};
