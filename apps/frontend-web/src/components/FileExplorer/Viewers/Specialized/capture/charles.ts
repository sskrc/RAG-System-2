import { FormatError, b64decode, utf8 } from '../secureData/doc';
import { decodeBody, headerValue, type Body, type Capture, type CaptureEntry, type Header } from './model';

// Charles sessions exported as JSON (.chlsj) or XML (.chls saved as XML). The
// native binary .chls is not read: Charles itself can export it as JSON.

const MAX_ENTRIES = 50000;

const origin = (scheme: string, host: string, port: number | null, path: string, query: string | null): string => {
    const dflt = scheme === 'https' ? 443 : 80;
    const portPart = port && port !== dflt ? `:${port}` : '';
    return `${scheme}://${host}${portPart}${path}${query ? `?${query}` : ''}`;
};

const bodyOf = (text: string | null | undefined, encoded: string | null | undefined, alreadyDecoded: boolean, headers: Header[]): Body | null => {
    if (encoded) {
        const raw = b64decode(encoded);
        return alreadyDecoded ? { bytes: raw } : decodeBody(headers, raw);
    }
    if (text) return { bytes: new TextEncoder().encode(text) };
    return null;
};

interface JsonSide {
    sizes?: { body?: number };
    mimeType?: string | null;
    status?: number;
    header?: { firstLine?: string; headers?: { name: string; value: string }[] };
    body?: { text?: string; encoded?: string; decoded?: boolean };
}

interface JsonTx {
    method?: string; scheme?: string; host?: string; actualPort?: number; port?: number; path?: string; query?: string | null;
    times?: { start?: string; end?: string }; durations?: { total?: number | null };
    request?: JsonSide; response?: JsonSide;
}

const fromJson = (list: JsonTx[]): CaptureEntry[] => list.slice(0, MAX_ENTRIES).map((tx) => {
    const reqHeaders: Header[] = (tx.request?.header?.headers ?? []).map((h) => [h.name, h.value]);
    const resHeaders: Header[] = (tx.response?.header?.headers ?? []).map((h) => [h.name, h.value]);
    const start = tx.times?.start ? Date.parse(tx.times.start) : NaN;
    const res = tx.response;
    const req = tx.request;
    return {
        kind: 'exchange',
        method: tx.method ?? '',
        url: origin(tx.scheme ?? 'http', tx.host ?? '', tx.actualPort ?? tx.port ?? null, tx.path ?? '', tx.query ?? null),
        status: res?.status ?? 0,
        mime: (res?.mimeType ?? headerValue(resHeaders, 'content-type').split(';')[0]).toLowerCase(),
        started: Number.isNaN(start) ? null : start,
        durationMs: tx.durations?.total ?? null,
        size: res?.sizes?.body ?? 0,
        reqHeaders, resHeaders, meta: [],
        reqLine: req?.header?.firstLine ?? '', resLine: res?.header?.firstLine ?? '',
        reqBody: () => bodyOf(req?.body?.text, req?.body?.encoded, req?.body?.decoded === true, reqHeaders),
        resBody: () => bodyOf(res?.body?.text, res?.body?.encoded, res?.body?.decoded === true, resHeaders),
    };
});

const xmlHeaders = (side: Element | null): { headers: Header[]; line: string } => {
    const box = side?.querySelector(':scope > headers');
    const headers: Header[] = [];
    box?.querySelectorAll(':scope > header').forEach((h) => {
        headers.push([h.querySelector('name')?.textContent ?? '', h.querySelector('value')?.textContent ?? '']);
    });
    return { headers, line: box?.querySelector(':scope > first-line')?.textContent ?? '' };
};

const xmlBody = (side: Element | null, headers: Header[]): Body | null => {
    const el = side?.querySelector(':scope > body');
    const text = el?.textContent ?? '';
    if (!el || !text) return null;
    if ((el.getAttribute('encoding') ?? '').toLowerCase() === 'base64') {
        const raw = b64decode(text);
        return el.getAttribute('decoded') === 'true' ? { bytes: raw } : decodeBody(headers, raw);
    }
    return { bytes: new TextEncoder().encode(text) };
};

const fromXml = (text: string): CaptureEntry[] => {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const root = doc.documentElement;
    if (!root || root.nodeName !== 'charles-session') throw new FormatError('chls');
    const out: CaptureEntry[] = [];
    root.querySelectorAll(':scope > transaction').forEach((tx) => {
        if (out.length >= MAX_ENTRIES) return;
        const req = tx.querySelector(':scope > request');
        const res = tx.querySelector(':scope > response');
        const rq = xmlHeaders(req);
        const rs = xmlHeaders(res);
        const startMs = Number(tx.getAttribute('startTimeMillis'));
        const endMs = Number(tx.getAttribute('endTimeMillis'));
        const body = xmlBody(res, rs.headers);
        out.push({
            kind: 'exchange',
            method: tx.getAttribute('method') ?? '',
            url: origin(tx.getAttribute('protocol') ?? 'http', tx.getAttribute('host') ?? '', Number(tx.getAttribute('actualPort')) || Number(tx.getAttribute('port')) || null, tx.getAttribute('path') ?? '', tx.getAttribute('query')),
            status: Number(res?.getAttribute('status')) || 0,
            mime: (res?.getAttribute('mime-type') ?? headerValue(rs.headers, 'content-type').split(';')[0]).toLowerCase(),
            started: startMs > 0 ? startMs : null,
            durationMs: startMs > 0 && endMs >= startMs ? endMs - startMs : null,
            size: body?.bytes.length ?? 0,
            reqHeaders: rq.headers, resHeaders: rs.headers, meta: [], reqLine: rq.line, resLine: rs.line,
            reqBody: () => xmlBody(req, rq.headers),
            resBody: () => xmlBody(res, rs.headers),
        });
    });
    return out;
};

export const parseCharles = (bytes: Uint8Array): Capture => {
    const text = utf8(bytes);
    const head = text.trimStart()[0];
    let entries: CaptureEntry[];
    if (head === '[' || head === '{') {
        let json: unknown;
        try { json = JSON.parse(text); } catch { throw new FormatError('chls'); }
        entries = fromJson(Array.isArray(json) ? json as JsonTx[] : [json as JsonTx]);
    } else if (head === '<') {
        entries = fromXml(text);
    } else {
        throw new FormatError('chlsNative');
    }
    if (entries.length === 0) throw new FormatError('chls');
    return { format: 'Charles', entries, notes: [] };
};
