import { Gunzip } from 'fflate';
import { FormatError } from '../secureData/doc';
import { decodeBody, mimeOf, splitHttp, type Body, type Capture, type CaptureEntry, type Header } from './model';

// WARC (.warc, .warc.gz): the records are walked by their Content-Length, so
// no record is parsed until it is selected. A .gz is a run of gzip members and
// is expanded whole (up to MAX_EXPANDED).

const MAX_EXPANDED = 192 * 1024 * 1024;
const MAX_RECORDS = 50000;

const gunzipAll = (b: Uint8Array): { bytes: Uint8Array; cut: boolean } => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let cut = false;
    const g = new Gunzip((c) => {
        if (cut) return;
        if (total + c.length > MAX_EXPANDED) { cut = true; return; }
        chunks.push(c);
        total += c.length;
    });
    try {
        g.push(b, true);
    } catch {
        if (chunks.length === 0) throw new FormatError('warc');
        cut = true;
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return { bytes: out, cut };
};

export const parseWarc = (input: Uint8Array, gz: boolean): Capture => {
    const notes: string[] = [];
    let b = input;
    if (gz || (b[0] === 0x1f && b[1] === 0x8b)) {
        const r = gunzipAll(b);
        b = r.bytes;
        if (r.cut) notes.push('truncatedFile');
    }
    const entries: CaptureEntry[] = [];
    let p = 0;
    const dec = new TextDecoder();
    while (p < b.length && entries.length < MAX_RECORDS) {
        while (p < b.length && (b[p] === 13 || b[p] === 10)) p++;
        if (p >= b.length) break;
        if (b[p] !== 0x57) { if (entries.length === 0) throw new FormatError('warc'); break; }
        let end = p;
        for (; end + 3 < b.length; end++) {
            if (b[end] === 13 && b[end + 1] === 10 && b[end + 2] === 13 && b[end + 3] === 10) break;
        }
        if (end + 3 >= b.length) break;
        const head = dec.decode(b.subarray(p, end)).split(/\r\n/);
        if (!/^WARC\/\d/.test(head[0])) { if (entries.length === 0) throw new FormatError('warc'); break; }
        const f = new Map<string, string>();
        for (const l of head.slice(1)) {
            const c = l.indexOf(':');
            if (c > 0) f.set(l.slice(0, c).trim().toLowerCase(), l.slice(c + 1).trim());
        }
        const length = Math.max(0, Number(f.get('content-length')) || 0);
        const bodyStart = end + 4;
        const body = b.subarray(bodyStart, Math.min(b.length, bodyStart + length));
        p = bodyStart + length;
        const type = f.get('warc-type') ?? '';
        const contentType = f.get('content-type') ?? '';
        const isHttp = /application\/http/i.test(contentType);
        const date = Date.parse(f.get('warc-date') ?? '');
        let http: ReturnType<typeof splitHttp> | null = null;
        const getHttp = (): ReturnType<typeof splitHttp> => (http ??= splitHttp(body));
        let mime = contentType.split(';')[0].trim().toLowerCase();
        let status = 0;
        let method = '';
        let resHeaders: Header[] = [];
        let reqHeaders: Header[] = [];
        let line = '';
        if (isHttp && body.length) {
            const h = getHttp();
            line = h.line;
            if (type === 'response') {
                status = Number(/^HTTP\/[\d.]+\s+(\d+)/.exec(h.line)?.[1] ?? 0);
                resHeaders = h.headers;
                mime = mimeOf(h.headers) || mime;
            } else if (type === 'request') {
                method = h.line.split(' ')[0] ?? '';
                reqHeaders = h.headers;
            }
        }
        const payload = (): Body | null => {
            if (!body.length) return null;
            if (!isHttp) return { bytes: body };
            const h = getHttp();
            return h.body.length ? decodeBody(h.headers, h.body) : null;
        };
        entries.push({
            kind: type, method, url: (f.get('warc-target-uri') ?? '').replace(/^<|>$/g, ''), status, mime,
            started: Number.isNaN(date) ? null : date, durationMs: null,
            size: isHttp ? getHttp().body.length : body.length,
            reqHeaders, resHeaders, meta: [...f.entries()],
            reqLine: type === 'request' ? line : '',
            resLine: type === 'response' ? line : '',
            reqBody: () => (type === 'request' ? payload() : null),
            resBody: () => (type === 'request' ? null : payload()),
        });
    }
    if (entries.length === 0) throw new FormatError('warc');
    return { format: 'WARC', entries, notes };
};
