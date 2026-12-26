/**
 * Vector DBC: the messages of a CAN network, their signals (bit position,
 * length, byte order, scaling, range, unit), the nodes and the value tables.
 * A decoder turns a frame's bytes into signal values with it.
 */

import { latin1Text } from './format';
import { EmbeddedError } from './error';

export interface DbcSignal {
    name: string;
    start: number;
    length: number;
    /** Intel (little endian, `@1`) or Motorola (big endian, `@0`). */
    intel: boolean;
    signed: boolean;
    factor: number;
    offset: number;
    min: number;
    max: number;
    unit: string;
    receivers: string[];
    /** `M` (the multiplexer) or `m<n>` (present when the multiplexer is n). */
    mux?: string;
    comment?: string;
    values?: Map<number, string>;
}

export interface DbcMessage {
    id: number;
    ext: boolean;
    name: string;
    dlc: number;
    sender: string;
    signals: DbcSignal[];
    comment?: string;
}

export interface DbcDoc {
    version?: string;
    nodes: string[];
    messages: DbcMessage[];
    byKey: Map<number, DbcMessage>;
}

const EXT_FLAG = 0x80000000;

/** Key for a message id in `DbcDoc.byKey`: an extended id and a standard one never collide. */
export const dbcKey = (id: number, ext: boolean): number => (ext ? (id | EXT_FLAG) >>> 0 : id);

const MESSAGE = /^BO_\s+(\d+)\s+(\w+)\s*:\s*(\d+)\s+(\S+)/;
const SIGNAL = /^\s*SG_\s+(\S+)\s*(M|m\d+M?)?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(([^,]+),([^)]+)\)\s*\[([^|]*)\|([^\]]*)\]\s*"([^"]*)"\s*(.*)$/;

const unescape = (s: string): string => s.replace(/\\(.)/g, '$1');

export function parseDbc(bytes: Uint8Array): DbcDoc {
    const text = latin1Text(bytes);
    const nodes: string[] = [];
    const messages: DbcMessage[] = [];
    const byKey = new Map<number, DbcMessage>();
    let version: string | undefined;
    let cur: DbcMessage | null = null;
    for (const line of text.split(/\r\n|\r|\n/)) {
        const m = MESSAGE.exec(line);
        if (m) {
            const raw = Number(m[1]);
            const ext = raw >= EXT_FLAG;
            cur = { id: ext ? raw - EXT_FLAG : raw, ext, name: m[2], dlc: Number(m[3]), sender: m[4], signals: [] };
            messages.push(cur);
            byKey.set(dbcKey(cur.id, ext), cur);
            continue;
        }
        const s = cur ? SIGNAL.exec(line) : null;
        if (s && cur) {
            cur.signals.push({
                name: s[1], mux: s[2] || undefined, start: Number(s[3]), length: Number(s[4]), intel: s[5] === '1', signed: s[6] === '-',
                factor: Number(s[7]), offset: Number(s[8]), min: Number(s[9]), max: Number(s[10]), unit: s[11],
                receivers: s[12].split(/[\s,]+/).filter(Boolean),
            });
            continue;
        }
        if (/^\S/.test(line)) cur = line.startsWith('BO_ ') ? cur : null;
        const bu = /^BU_:\s*(.*)$/.exec(line);
        if (bu) nodes.push(...bu[1].split(/\s+/).filter(Boolean));
        const v = /^VERSION\s+"([^"]*)"/.exec(line);
        if (v) version = v[1];
    }
    if (!messages.length) throw new EmbeddedError('notDbc');
    const find = (idText: string) => {
        const raw = Number(idText);
        return byKey.get(dbcKey(raw >= EXT_FLAG ? raw - EXT_FLAG : raw, raw >= EXT_FLAG));
    };
    // Comments and value tables may run over several lines, so they are read from the whole text.
    for (const c of text.matchAll(/^CM_\s+SG_\s+(\d+)\s+(\w+)\s+"((?:[^"\\]|\\[\s\S])*)"\s*;/gm)) {
        const sig = find(c[1])?.signals.find(x => x.name === c[2]);
        if (sig) sig.comment = unescape(c[3]);
    }
    for (const c of text.matchAll(/^CM_\s+BO_\s+(\d+)\s+"((?:[^"\\]|\\[\s\S])*)"\s*;/gm)) {
        const msg = find(c[1]);
        if (msg) msg.comment = unescape(c[2]);
    }
    for (const c of text.matchAll(/^VAL_\s+(\d+)\s+(\w+)\s+((?:-?\d+\s+"[^"]*"\s*)+);/gm)) {
        const sig = find(c[1])?.signals.find(x => x.name === c[2]);
        if (!sig) continue;
        sig.values = new Map();
        for (const e of c[3].matchAll(/(-?\d+)\s+"([^"]*)"/g)) sig.values.set(Number(e[1]), e[2]);
    }
    return { version, nodes, messages, byKey };
}

/** The frame bit (byte * 8 + bit) each bit of the signal sits on, the signal's most significant bit first. */
export function signalBits(sig: DbcSignal): number[] {
    const out: number[] = [];
    if (sig.intel) {
        for (let i = sig.length - 1; i >= 0; i--) out.push(sig.start + i);
    } else {
        let pos = sig.start;
        for (let i = 0; i < sig.length; i++) {
            out.push(pos);
            pos = (pos & 7) === 0 ? pos + 15 : pos - 1;
        }
    }
    return out;
}

export interface DecodedSignal {
    name: string;
    value: number;
    unit: string;
    /** The value table's word for the raw value, when it has one. */
    text?: string;
}

function rawValue(sig: DbcSignal, data: Uint8Array): bigint {
    let raw = 0n;
    for (const pos of signalBits(sig)) {
        const byte = pos >> 3;
        const bit = byte < data.length ? (data[byte] >> (pos & 7)) & 1 : 0;
        raw = (raw << 1n) | BigInt(bit);
    }
    if (sig.signed && sig.length > 0 && (raw >> BigInt(sig.length - 1)) & 1n) raw -= 1n << BigInt(sig.length);
    return raw;
}

/** The signals of the message a frame belongs to; multiplexed ones only when their selector matches. */
export function decodeFrame(doc: DbcDoc, id: number, ext: boolean, data: Uint8Array): { message: DbcMessage; values: DecodedSignal[] } | null {
    const message = doc.byKey.get(dbcKey(id, ext));
    if (!message) return null;
    const selector = message.signals.find(s => s.mux === 'M' || (s.mux?.endsWith('M') ?? false));
    const muxValue = selector ? Number(rawValue(selector, data)) : null;
    const values: DecodedSignal[] = [];
    for (const sig of message.signals) {
        if (sig.mux && sig.mux !== 'M' && muxValue !== null) {
            const n = Number(/^m(\d+)/.exec(sig.mux)?.[1]);
            if (n !== muxValue) continue;
        }
        const raw = rawValue(sig, data);
        values.push({ name: sig.name, value: Number(raw) * sig.factor + sig.offset, unit: sig.unit, text: sig.values?.get(Number(raw)) });
    }
    return { message, values };
}
