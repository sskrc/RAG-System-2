// Studio One song (.song): a zip. Song/song.xml holds the arrangement,
// Devices/audiomixer.xml the channels, Media/ the audio the song points at.
// The element names are PreSonus's own and not documented; what is read is the
// part that does not depend on them: the zip's list, the document's attributes
// and the channels and tracks (an element whose name ends in Track or Channel
// and has a `name`), and the media addresses (`url` attributes). Positions on
// the timeline are not read, because their unit is not stated anywhere.

import { unzipSync } from 'fflate';
import { cap, decodeText, fileSizeLabel, ProjectFormatError, type AudioProjectInfo, type Section } from './model';

const MAX_XML_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 20000;

export const STUDIO_ONE_MARKS = ['Song/song.xml', 'Devices/audiomixer.xml', 'metainfo.xml'];

interface ZipEntry { name: string; size: number }

function walk(el: Element, visit: (e: Element, depth: number) => void, depth = 0, budget = { n: 200000 }): void {
    if (budget.n-- <= 0) return;
    visit(el, depth);
    for (const child of Array.from(el.children)) walk(child, visit, depth + 1, budget);
}

export function parseStudioOneSong(bytes: Uint8Array): AudioProjectInfo {
    const entries: ZipEntry[] = [];
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, {
            filter: (f) => {
                if (entries.length < MAX_ENTRIES) entries.push({ name: f.name, size: f.originalSize });
                return /\.xml$/i.test(f.name) && f.originalSize <= MAX_XML_BYTES;
            },
        });
    } catch {
        throw new ProjectFormatError('Not a Studio One song (the zip cannot be read).');
    }
    if (!entries.some((e) => /^song\/song\.xml$/i.test(e.name))) throw new ProjectFormatError('Not a Studio One song (no Song/song.xml).');

    const sections: Section[] = [];
    const notes: string[] = ['Positions on the timeline are not shown: the file does not state their unit.'];
    const xmlNames = Object.keys(files).sort();

    const kv: [string, string][] = [];
    const meta = files['metainfo.xml'] ?? files['Metainfo.xml'];
    if (meta) {
        const doc = new DOMParser().parseFromString(decodeText(meta), 'application/xml');
        if (!doc.querySelector('parsererror') && doc.documentElement) {
            walk(doc.documentElement, (e) => {
                const id = e.getAttribute('id') ?? e.getAttribute('x:id');
                const value = e.getAttribute('value') ?? e.getAttribute('text');
                if (id && value) kv.push([id, value]);
            });
        }
    }
    kv.push(['Files', String(entries.length)]);
    sections.push({ kind: 'kv', title: 'Song', rows: kv.slice(0, 60) });

    const channelRows: string[][] = [];
    const media = new Set<string>();
    for (const name of xmlNames) {
        if (!/^(song|devices)\//i.test(name)) continue;
        const doc = new DOMParser().parseFromString(decodeText(files[name]), 'application/xml');
        if (doc.querySelector('parsererror') || !doc.documentElement) { notes.push(`${name}: not readable as XML.`); continue; }
        walk(doc.documentElement, (e) => {
            const tag = e.localName;
            const label = e.getAttribute('name') ?? e.getAttribute('label') ?? '';
            if (label && /(Track|Channel)$/.test(tag) && channelRows.length < 5000) {
                const type = e.getAttribute('mediaType') ?? e.getAttribute('type') ?? '';
                channelRows.push([tag, label, type, name.split('/').pop() ?? name]);
            }
            const url = e.getAttribute('url');
            if (url && media.size < 5000) media.add(decodeURIComponent(url.replace(/^file:\/\/\/?/, '')));
        });
    }
    if (channelRows.length > 0) sections.push({ kind: 'table', title: 'Tracks and channels', columns: ['Element', 'Name', 'Type', 'Document'], rows: cap(channelRows) });
    if (media.size > 0) sections.push({ kind: 'table', title: 'Media', columns: ['Address'], rows: cap([...media].map((m) => [m])) });
    sections.push({ kind: 'table', title: 'Contents', columns: ['Name', 'Size'], rows: cap(entries.map((e) => [e.name, fileSizeLabel(e.size)])) });
    const songXml = files['Song/song.xml'] ?? files[xmlNames.find((n) => /^song\/song\.xml$/i.test(n)) ?? ''];
    if (songXml) sections.push({ kind: 'text', title: 'Song/song.xml', text: decodeText(songXml.subarray(0, 400_000)) });
    return { format: 'Studio One song', sections, notes };
}
