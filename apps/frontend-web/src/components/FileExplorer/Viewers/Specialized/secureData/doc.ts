// The one shape every format of SecureDataPreview is turned into: titled
// sections of key/value pairs, tables and text. The parsers know nothing of
// React; the view only draws this. Labels are i18n keys under
// `preview.secureData.l.*` and fall back to the string itself, so a name the
// file chose (an OpenVPN directive, a DNS type) is shown as written.

/** A value: plain text, or a phrase the view translates. */
export type Val = string | { i18n: string; params?: Record<string, string | number> };

export interface Table {
    columns: string[];
    rows: string[][];
    /** The rows the file has; `rows` may hold fewer (see ROW_CAP). */
    total: number;
}

export interface Section {
    heading: string;
    kv?: [string, Val][];
    table?: Table;
    text?: string;
    note?: Val;
}

export interface Doc {
    title: string;
    sections: Section[];
    notes: Val[];
    /** The password input is offered (an encrypted PKCS#12). */
    needsPassword?: boolean;
    /** The file as text, when it is text and a raw tab makes sense. */
    raw?: string;
}

const ROW_CAP = 1000;

export const hex = (bytes: ArrayLike<number>, sep = ''): string => {
    const out: string[] = [];
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i].toString(16).padStart(2, '0'));
    return out.join(sep);
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** UTC, to the second: the same text on every machine. */
export const fmtDate = (ms: number): string => {
    if (!Number.isFinite(ms)) return '-';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '-';
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} UTC`;
};

export const table = (columns: string[], all: string[][]): Table => ({
    columns,
    rows: all.length > ROW_CAP ? all.slice(0, ROW_CAP) : all,
    total: all.length,
});

export const utf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: false }).decode(bytes);

export const b64decode = (text: string): Uint8Array => {
    const bin = atob(text.replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
};

export const b64encode = (bytes: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
};

/** Bit length of a big-endian unsigned integer. */
export const bitLength = (bytes: Uint8Array): number => {
    let i = 0;
    while (i < bytes.length && bytes[i] === 0) i++;
    if (i === bytes.length) return 0;
    return (bytes.length - i) * 8 - Math.clz32(bytes[i]) + 24;
};

/** Thrown for a file that is not the format its name says. */
export class FormatError extends Error {}

const PEM_RE = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;

/** The PEM blocks of a text: their label and decoded body. */
export const pemBlocks = (text: string): { label: string; der: Uint8Array }[] => {
    const out: { label: string; der: Uint8Array }[] = [];
    for (const m of text.matchAll(PEM_RE)) {
        try {
            out.push({ label: m[1], der: b64decode(m[2].replace(/^[A-Za-z-]+:.*$/gm, '')) });
        } catch { /* a block that is not base64 is skipped */ }
    }
    return out;
};
