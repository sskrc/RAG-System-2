import { unzipSync } from 'fflate';
import { FormatError } from '../secureData/doc';
import { decodeBody, mimeOf, splitHttp, type Capture, type CaptureEntry } from './model';

// Fiddler session archive (.saz): a zip with raw/N_c.txt (the client's
// request), raw/N_s.txt (the server's response) and raw/N_m.xml (timers).

const timerMs = (xml: string, attr: string): number | null => {
    const m = new RegExp(`${attr}="([^"]+)"`).exec(xml);
    if (!m) return null;
    const t = Date.parse(m[1].replace(/(\.\d{3})\d+/, '$1'));
    return Number.isNaN(t) ? null : t;
};

export const parseSaz = (bytes: Uint8Array): Capture => {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(bytes, { filter: (f) => /^raw\/\d+_[csm]\.(txt|xml)$/i.test(f.name) && f.originalSize < 64 * 1024 * 1024 });
    } catch {
        throw new FormatError('saz');
    }
    const ids = [...new Set(Object.keys(files).map((n) => /^raw\/(\d+)_/i.exec(n)?.[1]).filter((x): x is string => Boolean(x)))]
        .sort((a, b) => Number(a) - Number(b));
    if (ids.length === 0) throw new FormatError('saz');
    const dec = new TextDecoder();
    const entries: CaptureEntry[] = ids.map((id) => {
        const find = (suffix: string): Uint8Array | undefined =>
            files[Object.keys(files).find((n) => n.toLowerCase() === `raw/${id}_${suffix}`) ?? ''];
        const req = splitHttp(find('c.txt') ?? new Uint8Array(0));
        const res = splitHttp(find('s.txt') ?? new Uint8Array(0));
        const meta = dec.decode(find('m.xml') ?? new Uint8Array(0));
        const [method = '', target = ''] = req.line.split(' ');
        const host = req.headers.find(([k]) => k.toLowerCase() === 'host')?.[1] ?? '';
        const url = /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[^/]+:\d+$/.test(target) ? target : method === 'CONNECT' ? target : `${host}${target}`;
        const start = timerMs(meta, 'ClientBeginRequest');
        const end = timerMs(meta, 'ServerDoneResponse');
        const status = Number(/^HTTP\/[\d.]+\s+(\d+)/.exec(res.line)?.[1] ?? 0);
        return {
            kind: 'exchange', method, url, status, mime: mimeOf(res.headers), started: start,
            durationMs: start !== null && end !== null ? end - start : null,
            size: res.body.length, reqHeaders: req.headers, resHeaders: res.headers, meta: [], reqLine: req.line, resLine: res.line,
            reqBody: () => (req.body.length ? decodeBody(req.headers, req.body) : null),
            resBody: () => (res.body.length ? decodeBody(res.headers, res.body) : null),
        };
    });
    return { format: 'Fiddler SAZ', entries, notes: [] };
};
