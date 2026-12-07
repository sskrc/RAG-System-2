import { parseAbw } from './abw';
import { parseDocBook } from './docbook';
import { parseEnex } from './enex';
import { parseHwpx } from './hwpx';
import { parseOrg } from './org';
import { looksLikeManPage, parseMan } from './roff';
import { parseRst } from './rst';
import { parseTexinfo } from './texinfo';
import { parseCreole, parseMediaWiki, parsePod, parseTextile } from './wiki';
import type { Doc } from './types';

// One entry for the text-markup and document formats the DocMarkupPreview
// shows: the file's extension picks the converter.

const TEXT_PARSERS: Record<string, (s: string) => Doc> = {
    rst: parseRst, rest: parseRst,
    org: parseOrg,
    wiki: parseMediaWiki, mediawiki: parseMediaWiki,
    creole: parseCreole,
    textile: parseTextile,
    pod: parsePod,
    man: parseMan,
    texi: parseTexinfo, texinfo: parseTexinfo,
    docbook: parseDocBook, dbk: parseDocBook,
    enex: parseEnex,
};
const BINARY_PARSERS: Record<string, (b: Uint8Array) => Doc> = {
    abw: parseAbw, zabw: parseAbw,
    hwpx: parseHwpx,
};

/** Bigger text is cut before it is parsed: a converter is a loop over lines on the main thread. */
const MAX_TEXT_CHARS = 8_000_000;

function decodeText(bytes: Uint8Array): string {
    const s = new TextDecoder('utf-8').decode(bytes);
    const clean = s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
    return clean.length > MAX_TEXT_CHARS ? clean.slice(0, MAX_TEXT_CHARS) : clean;
}

export interface ParsedDoc {
    doc: Doc;
    /** The source text, for the "as written" tab; null for a zip or gzip. */
    raw: string | null;
}

export function parseDocument(bytes: Uint8Array, filename: string): ParsedDoc {
    const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
    const binary = BINARY_PARSERS[ext];
    if (binary) return { doc: binary(bytes), raw: null };
    // `.1` to `.9` and `.mdoc` are man pages, but the extensions are shared: the head decides.
    const parse = TEXT_PARSERS[ext] ?? (/^(?:[1-9]|mdoc)$/.test(ext) && looksLikeManPage(bytes) ? parseMan : null);
    if (!parse) throw new Error('format');
    const raw = decodeText(bytes);
    if (!raw.trim()) throw new Error('empty');
    return { doc: parse(raw), raw };
}
