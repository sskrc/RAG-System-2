/**
 * ChordPro (`.chordpro` `.cho` `.crd`): lyrics with `[Am]` chords in line, and `{directive: value}` lines.
 *
 * The directives read: title (t), subtitle (st), artist, composer, lyricist, album, year, key, capo,
 * tempo, time, duration, copyright, comment (c), comment_italic (ci), comment_box (cb),
 * start_of_chorus / verse / bridge / tab / grid (soc sov sob sot sog) and their end_of_*, chorus.
 * Everything else, including `{define}` and `{new_page}`, is skipped.
 * https://www.chordpro.org/chordpro/chordpro-directives/
 */

export interface Segment {
    /** Null for lyrics before the first chord. */
    chord: string | null;
    text: string;
}

export type ChordProLine =
    | { kind: 'lyrics'; segments: Segment[] }
    | { kind: 'comment'; style: 'normal' | 'italic' | 'box'; text: string }
    | { kind: 'raw'; text: string }
    | { kind: 'empty' };

export interface ChordProBlock {
    type: 'plain' | 'chorus' | 'verse' | 'bridge' | 'tab' | 'grid';
    label: string;
    lines: ChordProLine[];
}

export interface ChordProSong {
    meta: [string, string][];
    title: string;
    subtitle: string;
    artist: string;
    key: string;
    blocks: ChordProBlock[];
    chordCount: number;
    /** The song writes its accidentals as flats. */
    prefersFlats: boolean;
}

const ALIASES: Record<string, string> = {
    t: 'title', st: 'subtitle', su: 'subtitle', c: 'comment', ci: 'comment_italic', cb: 'comment_box',
    soc: 'start_of_chorus', eoc: 'end_of_chorus', sov: 'start_of_verse', eov: 'end_of_verse',
    sob: 'start_of_bridge', eob: 'end_of_bridge', sot: 'start_of_tab', eot: 'end_of_tab',
    sog: 'start_of_grid', eog: 'end_of_grid',
};

const BLOCK_TYPES: Record<string, ChordProBlock['type']> = {
    chorus: 'chorus', verse: 'verse', bridge: 'bridge', tab: 'tab', grid: 'grid',
};

const META_KEYS = ['title', 'subtitle', 'artist', 'composer', 'lyricist', 'album', 'year', 'key', 'capo', 'tempo', 'time', 'duration', 'copyright'];

function labelOf(value: string): string {
    const m = /label\s*=\s*"([^"]*)"/.exec(value) ?? /label\s*=\s*(\S+)/.exec(value);
    if (m) return m[1];
    return /=/.test(value) ? '' : value.trim();
}

function lyricsLine(line: string): ChordProLine {
    const segments: Segment[] = [];
    const re = /\[([^\]]*)\]/g;
    let last = 0;
    let chord: string | null = null;
    for (let m = re.exec(line); m; m = re.exec(line)) {
        const before = line.slice(last, m.index);
        if (before || chord !== null) segments.push({ chord, text: before });
        chord = m[1];
        last = m.index + m[0].length;
    }
    const tail = line.slice(last);
    if (tail || chord !== null || segments.length === 0) segments.push({ chord, text: tail });
    return { kind: 'lyrics', segments };
}

export function parseChordPro(text: string): ChordProSong {
    const meta = new Map<string, string>();
    const blocks: ChordProBlock[] = [{ type: 'plain', label: '', lines: [] }];
    let chordCount = 0;
    let flats = false;
    const open = (type: ChordProBlock['type'], label: string) => blocks.push({ type, label, lines: [] });
    const close = () => blocks.push({ type: 'plain', label: '', lines: [] });
    const add = (line: ChordProLine) => blocks[blocks.length - 1].lines.push(line);

    for (const raw of text.split(/\r\n|\r|\n/)) {
        const line = raw.replace(/\s+$/, '');
        if (line.startsWith('#')) continue;
        const d = /^\s*\{\s*([A-Za-z_]+)\s*[:\s]?\s*(.*?)\s*\}\s*$/.exec(line);
        if (d) {
            const name = ALIASES[d[1].toLowerCase()] ?? d[1].toLowerCase();
            const value = d[2];
            const start = /^start_of_(\w+)$/.exec(name);
            if (META_KEYS.includes(name)) {
                // `{subtitle}` may repeat; the others keep the first.
                meta.set(name, name === 'subtitle' && meta.has(name) ? `${meta.get(name)} / ${value}` : (meta.get(name) ?? value));
            } else if (name === 'comment' || name === 'comment_italic' || name === 'comment_box') {
                add({ kind: 'comment', style: name === 'comment' ? 'normal' : name === 'comment_italic' ? 'italic' : 'box', text: value });
            } else if (start) open(BLOCK_TYPES[start[1]] ?? 'plain', labelOf(value));
            else if (/^end_of_/.test(name)) close();
            else if (name === 'chorus') add({ kind: 'comment', style: 'italic', text: value || 'Chorus' });
            else if (name === 'meta') {
                const kv = /^(\w+)\s+(.*)$/.exec(value);
                if (kv && META_KEYS.includes(kv[1]) && !meta.has(kv[1])) meta.set(kv[1], kv[2]);
            }
            continue;
        }
        const type = blocks[blocks.length - 1].type;
        if (type === 'tab' || type === 'grid') { add({ kind: 'raw', text: line }); continue; }
        if (line.trim() === '') { add({ kind: 'empty' }); continue; }
        const parsed = lyricsLine(line);
        if (parsed.kind === 'lyrics') {
            for (const s of parsed.segments) {
                if (s.chord && !s.chord.startsWith('*')) {
                    chordCount++;
                    if (/^[A-G]b/.test(s.chord)) flats = true;
                }
            }
        }
        add(parsed);
    }
    const key = meta.get('key') ?? '';
    return {
        meta: META_KEYS.filter(k => meta.has(k)).map(k => [k, meta.get(k) as string] as [string, string]),
        title: meta.get('title') ?? '',
        subtitle: meta.get('subtitle') ?? '',
        artist: meta.get('artist') ?? '',
        key,
        blocks: blocks.filter(b => b.lines.length > 0),
        chordCount,
        prefersFlats: flats || /^[A-G]b|^F($|[^#])/.test(key),
    };
}

// ───────────────────────── transposition ─────────────────────────

const SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const BASE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function shiftNote(note: string, semitones: number, flats: boolean): string | null {
    const m = /^([A-G])([#b]?)$/.exec(note);
    if (!m) return null;
    const index = (((BASE[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + semitones) % 12) + 12) % 12;
    return (flats ? FLATS : SHARPS)[index];
}

/** `Am7/G` moved by `semitones`; anything that is not a chord (`N.C.`, `*Fine`) comes back unchanged. */
export function transposeChord(chord: string, semitones: number, flats: boolean): string {
    if (chord.startsWith('*')) return chord;
    const m = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(chord);
    if (!m) return chord;
    const root = shiftNote(m[1], semitones, flats);
    if (root === null) return chord;
    const bass = m[3] ? shiftNote(m[3], semitones, flats) : null;
    return `${root}${m[2]}${bass ? `/${bass}` : ''}`;
}
