import { inflateSync, unzlibSync } from 'fflate';
import { CfbError, isCfb, parseCfb, type CfbEntry } from '../cfb/cfbReader';
import { cap, decodeText, sizeLabel, u16, u32, type DocInfo, type Section } from './model';
import { sjisRuns, utf16Runs } from './strings';

// Ichitaro (JustSystems) documents. Ichitaro 8 and later keep the document in
// an OLE compound file; the layout of the text stream is JustSystems' own and
// is not published, so the text is read the way a text extractor does: the
// streams are listed, the summary properties are read, and the readable runs
// of the body streams are shown. Older Ichitaro files (a flat file in
// Shift_JIS) get the same run search.

const MAX_STREAM = 32 * 1024 * 1024;

const SUMMARY_NAMES: Record<number, string> = {
    2: 'k.title', 3: 'k.subject', 4: 'k.author', 5: 'k.keywords', 6: 'k.comments', 8: 'k.lastAuthor', 18: 'k.application',
};

const fileTime = (b: Uint8Array, o: number): string => {
    const t = (u32(b, o + 4) * 4294967296 + u32(b, o)) / 10000 - 11644473600000;
    return Number.isFinite(t) && t > 0 && t < 4e12 ? new Date(t).toISOString().slice(0, 19).replace('T', ' ') : '';
};

/** The summary properties (`\u0005SummaryInformation`): text and times by id. */
function summaryRows(b: Uint8Array): [string, string][] {
    const rows: [string, string][] = [];
    try {
        if (b.length < 48) return rows;
        const sectionAt = u32(b, 44);
        const count = u32(b, sectionAt + 4);
        let codepage = 932;
        const props: { id: number; at: number }[] = [];
        for (let i = 0; i < Math.min(count, 64); i++) props.push({ id: u32(b, sectionAt + 8 + i * 8), at: sectionAt + u32(b, sectionAt + 12 + i * 8) });
        for (const p of props) if (p.id === 1 && u16(b, p.at) === 2) codepage = u16(b, p.at + 4);
        for (const { id, at } of props) {
            const type = u16(b, at);
            const key = SUMMARY_NAMES[id];
            if (type === 30 && key) {
                const n = u32(b, at + 4);
                const raw = b.subarray(at + 8, at + 8 + Math.min(n, 4096));
                const z = raw.indexOf(0);
                const enc = codepage === 65001 ? 'utf-8' : codepage === 1252 ? 'windows-1252' : 'shift_jis';
                const text = decodeText(z < 0 ? raw : raw.subarray(0, z), enc).trim();
                if (text) rows.push([key, text]);
            } else if (type === 31 && key) {
                const n = u32(b, at + 4);
                const text = decodeText(b.subarray(at + 8, at + 8 + Math.min(n * 2, 8192)), 'utf-16le').replace(/\0.*$/s, '').trim();
                if (text) rows.push([key, text]);
            } else if (type === 64 && (id === 12 || id === 13)) {
                const s = fileTime(b, at + 4);
                if (s) rows.push([id === 12 ? 'k.created' : 'k.modified', s]);
            }
        }
    } catch {
        /* a damaged property set yields what was read */
    }
    return rows;
}

const looksBody = (e: CfbEntry): boolean => /text|document|content|body|section|jtd|honbun/i.test(e.name);

function readBody(cfb: ReturnType<typeof parseCfb>, entries: CfbEntry[]): string[] {
    const lines: string[] = [];
    const ordered = [...entries.filter(looksBody), ...entries.filter((e) => !looksBody(e))];
    for (const e of ordered) {
        if (e.name.startsWith('\u0005') || e.size < 16 || e.size > MAX_STREAM) continue;
        let data: Uint8Array;
        try {
            data = cfb.read(e, MAX_STREAM);
        } catch {
            continue;
        }
        let runs = utf16Runs(data, 3);
        if (runs.join('').length < 8) runs = sjisRuns(data, 8);
        if (runs.length && (looksBody(e) || runs.join('').length > 40)) lines.push(...runs);
        if (lines.join('').length > 400000) break;
    }
    return lines;
}

export function openIchitaro(bytes: Uint8Array, filename: string): DocInfo {
    const sections: Section[] = [];
    const notes: string[] = ['n.jtdBestEffort'];
    let lines: string[] = [];
    if (isCfb(bytes)) {
        let cfb;
        try {
            cfb = parseCfb(bytes);
        } catch (e) {
            if (e instanceof CfbError) throw e;
            throw new CfbError(String(e));
        }
        const streams = cfb.entries.filter((e) => e.kind === 'stream');
        const summary = cfb.entries.find((e) => e.kind === 'stream' && /summaryinformation$/i.test(e.name) && !/document/i.test(e.name));
        const rows: [string, string][] = [['k.size', sizeLabel(bytes.length)], ['k.streams', String(streams.length)]];
        if (summary) {
            try {
                rows.push(...summaryRows(cfb.read(summary, 1 << 20)));
            } catch {
                /* no summary */
            }
        }
        sections.push({ kind: 'kv', title: 's.document', rows });
        lines = readBody(cfb, streams);
        sections.push({
            kind: 'table',
            title: 's.streams',
            columns: ['c.name', 'c.size'],
            rows: cap(streams.map((e) => [e.path.replace(/\p{Cc}/gu, '·'), String(e.size)])),
        });
    } else {
        // A flat Ichitaro file, or a compressed one (.jtdc): look for a deflate body, then the plain runs.
        let body: Uint8Array = bytes;
        for (const off of [0, 4, 8, 16, 32, 64, 128]) {
            if (off + 3 >= bytes.length) break;
            try {
                body = (bytes[off] & 0x0f) === 8 && ((bytes[off] << 8) | bytes[off + 1]) % 31 === 0 ? unzlibSync(bytes.subarray(off)) : inflateSync(bytes.subarray(off));
                if (body.length > 64) {
                    notes.push('n.jtdInflated');
                    break;
                }
            } catch {
                body = bytes;
            }
        }
        sections.push({ kind: 'kv', title: 's.document', rows: [['k.size', sizeLabel(bytes.length)], ['k.signature', Array.from(bytes.subarray(0, 8), (c) => c.toString(16).padStart(2, '0')).join(' ')]] });
        lines = utf16Runs(body, 4);
        if (lines.join('').length < 40) lines = sjisRuns(body, 8);
    }
    if (lines.length) sections.push({ kind: 'text', title: 's.text', text: lines.join('\n') });
    else notes.push('n.noText');
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    return { format: ext === 'jtt' ? 'Ichitaro template (JTT)' : ext === 'jtdc' ? 'Ichitaro (JTDC)' : 'Ichitaro (JTD)', sections, notes };
}
