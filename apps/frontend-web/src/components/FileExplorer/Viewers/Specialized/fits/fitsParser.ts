// FITS (Flexible Image Transport System) container parser.
//
// A FITS file is a sequence of HDUs (header + data units), each padded to
// 2880-byte blocks. A header is a run of 80-character ASCII cards ending in
// an END card; the size of the data that follows is fully determined by the
// header (BITPIX, NAXISn, PCOUNT, GCOUNT), which is what lets us walk from one
// HDU to the next without reading the data at all.
//
// Only the headers are parsed up front. Pixel and row data are read lazily,
// straight from the ArrayBuffer, by `fitsImage.ts` and `fitsTable.ts`.

export const BLOCK = 2880;
export const CARD = 80;
/** Stop walking after this many HDUs: a corrupt size field could otherwise loop for a long time. */
export const MAX_HDUS = 1000;
/**
 * Largest NAXISn taken as an image axis (what a 32-bit FITS reader accepts).
 * A larger one is a damaged header, not a picture: the HDU is kept for its
 * header but not decoded (PA-205).
 */
export const MAX_AXIS = 2 ** 31 - 1;

export type CardValue = string | number | boolean | null;

export interface FitsCard {
    key: string;
    /** `null` for commentary cards (COMMENT, HISTORY, blank) and cards without a value. */
    value: CardValue;
    comment: string;
    /** The raw value text (for complex numbers and anything we did not interpret). */
    raw: string;
    /** For string values, so the header table can show quotes. */
    isString: boolean;
}

export type HduKind = 'image' | 'bintable' | 'table' | 'empty' | 'unknown';

export interface FitsHdu {
    index: number;
    cards: FitsCard[];
    /** Last value for each keyword (first wins for duplicates is not what readers do; FITS says keywords are unique). */
    values: Map<string, CardValue>;
    kind: HduKind;
    /** XTENSION value, or 'PRIMARY'. */
    xtension: string;
    name: string;
    headerStart: number;
    dataStart: number;
    /** Unpadded byte length of the data (incl. heap for tables). */
    dataBytes: number;
    bitpix: number;
    naxis: number[];
    pcount: number;
    gcount: number;
    /** Data extends past the end of the file. */
    truncated: boolean;
    /** Tile-compressed image stored as a BINTABLE (ZIMAGE = T). */
    compressedImage: boolean;
    randomGroups: boolean;
}

export interface FitsFile {
    hdus: FitsHdu[];
    /** Bytes after the last complete HDU that were not a valid header (often zero padding). */
    trailingBytes: number;
    /** The walk stopped early: a later HDU was damaged or MAX_HDUS was hit. */
    stoppedEarly: boolean;
}

export class FitsError extends Error {
    constructor(public code: 'NOT_FITS' | 'BAD_HEADER' | 'TRUNCATED', message?: string) {
        super(message ?? code);
    }
}

const decoder = new TextDecoder('latin1');

/** Quick sniff: does the buffer start like a FITS primary header? */
export function looksLikeFits(buf: ArrayBuffer): boolean {
    if (buf.byteLength < CARD) return false;
    const head = decoder.decode(new Uint8Array(buf, 0, 30));
    return /^SIMPLE {2}=\s+T/.test(head);
}

function parseNumber(s: string): number | null {
    const t = s.trim().replace(/[dD]/, 'E');
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

/**
 * Parse one 80-char card. HIERARCH (ESO convention) keywords are supported.
 * Returns the parsed card; CONTINUE joining is done by the header reader.
 */
export function parseCard(text: string): FitsCard {
    const line = text.padEnd(CARD, ' ').slice(0, CARD);
    let key = line.slice(0, 8).trim();
    let rest: string | null = null;

    if (key === 'HIERARCH') {
        const eq = line.indexOf('=', 9);
        if (eq > 0) {
            key = line.slice(9, eq).trim();
            rest = line.slice(eq + 1);
        }
    } else if (line.slice(8, 10) === '= ') {
        rest = line.slice(10);
    } else if (key === 'CONTINUE') {
        rest = line.slice(8);
    }

    if (rest === null) {
        // Commentary (COMMENT / HISTORY / blank) or a card without a value indicator.
        return { key, value: null, comment: line.slice(8).trimEnd(), raw: '', isString: false };
    }

    const body = rest.replace(/^\s+/, '');
    if (body.startsWith("'")) {
        let i = 1;
        let str = '';
        while (i < body.length) {
            const c = body[i];
            if (c === "'") {
                if (body[i + 1] === "'") { str += "'"; i += 2; continue; }
                break;
            }
            str += c;
            i++;
        }
        const after = body.slice(i + 1);
        const slash = after.indexOf('/');
        const comment = slash >= 0 ? after.slice(slash + 1).trim() : '';
        // Trailing spaces in a string value are not significant; leading ones are.
        return { key, value: str.replace(/\s+$/, ''), comment, raw: body.slice(0, i + 1), isString: true };
    }

    const slash = body.indexOf('/');
    const raw = (slash >= 0 ? body.slice(0, slash) : body).trim();
    const comment = slash >= 0 ? body.slice(slash + 1).trim() : '';
    let value: CardValue = null;
    if (raw === 'T') value = true;
    else if (raw === 'F') value = false;
    else if (raw !== '') {
        const n = parseNumber(raw);
        value = n !== null ? n : raw;
    }
    return { key, value, comment, raw, isString: false };
}

function readHeader(bytes: Uint8Array, start: number): { cards: FitsCard[]; end: number } | null {
    const cards: FitsCard[] = [];
    let pos = start;
    for (;;) {
        // A header cut off mid-block still counts if its END card made it.
        if (pos + CARD > bytes.length) return null;
        const block = decoder.decode(bytes.subarray(pos, Math.min(pos + BLOCK, bytes.length)));
        pos += BLOCK;
        for (let c = 0; c + CARD <= block.length; c += CARD) {
            const text = block.slice(c, c + CARD);
            if (/^END\s*$/.test(text)) {
                return { cards: joinContinue(cards), end: pos };
            }
            cards.push(parseCard(text));
        }
        // A header longer than ~30 MB of cards is not a header.
        if (pos - start > BLOCK * 10000) return null;
    }
}

/** Long-string convention: a string ending in '&' continues on the following CONTINUE cards. */
function joinContinue(cards: FitsCard[]): FitsCard[] {
    const out: FitsCard[] = [];
    for (const card of cards) {
        const prev = out[out.length - 1];
        if (card.key === 'CONTINUE' && prev && prev.isString && typeof prev.value === 'string' && prev.value.endsWith('&')) {
            const part = typeof card.value === 'string' ? card.value : '';
            prev.value = prev.value.slice(0, -1) + part;
            if (card.comment) prev.comment = prev.comment ? `${prev.comment} ${card.comment}` : card.comment;
            continue;
        }
        out.push(card);
    }
    return out;
}

const num = (m: Map<string, CardValue>, k: string, dflt: number): number => {
    const v = m.get(k);
    return typeof v === 'number' ? v : dflt;
};

const str = (m: Map<string, CardValue>, k: string): string => {
    const v = m.get(k);
    return typeof v === 'string' ? v.trim() : '';
};

export function hduNumber(h: FitsHdu, key: string, dflt: number): number {
    return num(h.values, key, dflt);
}

export function hduString(h: FitsHdu, key: string): string {
    return str(h.values, key);
}

export function parseFits(buf: ArrayBuffer): FitsFile {
    if (!looksLikeFits(buf)) throw new FitsError('NOT_FITS');
    const bytes = new Uint8Array(buf);
    const hdus: FitsHdu[] = [];
    let pos = 0;
    let stoppedEarly = false;

    while (pos < bytes.length) {
        if (hdus.length >= MAX_HDUS) { stoppedEarly = true; break; }
        // Zero padding / garbage after the last HDU: only a header that starts
        // with the expected keyword counts.
        const first = decoder.decode(bytes.subarray(pos, Math.min(pos + 10, bytes.length)));
        const primary = hdus.length === 0;
        if (primary ? !first.startsWith('SIMPLE  =') : !first.startsWith('XTENSION=')) {
            if (primary) throw new FitsError('NOT_FITS');
            // Anything other than zero fill here means a damaged extension.
            if (!bytes.subarray(pos, Math.min(pos + BLOCK, bytes.length)).every(b => b === 0 || b === 32)) stoppedEarly = true;
            break;
        }
        const header = readHeader(bytes, pos);
        if (!header) {
            if (primary) throw new FitsError('BAD_HEADER');
            stoppedEarly = true;
            break;
        }
        const values = new Map<string, CardValue>();
        for (const c of header.cards) if (c.value !== null && c.key) values.set(c.key, c.value);

        const bitpix = num(values, 'BITPIX', 8);
        const nax = Math.max(0, Math.min(999, num(values, 'NAXIS', 0)));
        const naxis: number[] = [];
        for (let i = 1; i <= nax; i++) naxis.push(Math.max(0, Math.floor(num(values, `NAXIS${i}`, 0))));
        const pcount = Math.max(0, num(values, 'PCOUNT', 0));
        const gcount = Math.max(1, num(values, 'GCOUNT', 1));
        const xtension = primary ? 'PRIMARY' : str(values, 'XTENSION').toUpperCase();
        const randomGroups = primary && values.get('GROUPS') === true && naxis[0] === 0;

        let dataBytes = 0;
        if (naxis.length > 0) {
            const dims = randomGroups ? naxis.slice(1) : naxis;
            const n = dims.reduce((a, b) => a * b, 1);
            dataBytes = (Math.abs(bitpix) / 8) * gcount * (pcount + n);
        }
        if (!Number.isFinite(dataBytes) || dataBytes < 0) {
            if (primary) throw new FitsError('BAD_HEADER');
            stoppedEarly = true;
            break;
        }

        let kind: HduKind = 'unknown';
        const oversized = naxis.some(n => n > MAX_AXIS) || !Number.isSafeInteger(dataBytes);
        if (xtension === 'PRIMARY' || xtension === 'IMAGE' || xtension === 'IUEIMAGE') {
            kind = randomGroups || oversized ? 'unknown' : (dataBytes > 0 ? 'image' : 'empty');
        } else if (xtension === 'BINTABLE' || xtension === 'A3DTABLE') kind = 'bintable';
        else if (xtension === 'TABLE') kind = 'table';

        const dataStart = header.end;
        const truncated = dataStart + dataBytes > bytes.length;
        const extname = str(values, 'EXTNAME');
        hdus.push({
            index: hdus.length,
            cards: header.cards,
            values,
            kind,
            xtension,
            name: extname || (primary ? 'PRIMARY' : ''),
            headerStart: pos,
            dataStart,
            dataBytes,
            bitpix,
            naxis,
            pcount,
            gcount,
            truncated,
            compressedImage: kind === 'bintable' && values.get('ZIMAGE') === true,
            randomGroups,
        });
        // The HDU is kept (its readable part still decodes); nothing can follow it.
        if (truncated) { pos = bytes.length; break; }
        pos = dataStart + Math.ceil(dataBytes / BLOCK) * BLOCK;
    }

    return { hdus, trailingBytes: Math.max(0, bytes.length - pos), stoppedEarly };
}

/** Image geometry of an HDU: width, height and number of planes (NAXIS3 * NAXIS4 * ...). */
export function imageShape(h: FitsHdu): { width: number; height: number; planes: number } {
    const [w = 0, hgt = 1, ...rest] = h.naxis;
    return { width: w, height: h.naxis.length >= 2 ? hgt : 1, planes: rest.reduce((a, b) => a * b, 1) };
}

/** The HDU a viewer should open on: the first image with pixels, else the first table, else the primary. */
export function defaultHdu(file: FitsFile): number {
    const img = file.hdus.find(h => h.kind === 'image' && !h.truncated);
    if (img) return img.index;
    const anyImg = file.hdus.find(h => h.kind === 'image');
    if (anyImg) return anyImg.index;
    const tab = file.hdus.find(h => h.kind === 'bintable' || h.kind === 'table');
    return tab ? tab.index : 0;
}
