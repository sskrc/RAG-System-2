/**
 * What `.mat` means in this viewer. `.mat` is also a Unity material (YAML) and
 * a text file, so the head decides: a Level 5 header ("MATLAB 5.0 MAT-file",
 * read by `matFile/matV5.ts`), a v7.3 header (HDF5 inside, named but not read),
 * or a Level 4 file (a run of 20-byte matrix headers, read here into the same
 * `MatFile` shape).
 */

import type { MatFile, MatNumArray, MatValue } from '../matFile/matV5';
import { isMatV5 } from '../matFile/matV5';

export type MatFlavor = 'v5' | 'v73' | 'v4' | null;

const latin1 = new TextDecoder('latin1');

function v4Header(head: Uint8Array): { le: boolean; type: number; rows: number; cols: number; imag: number; nameLen: number } | null {
    if (head.length < 20) return null;
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    for (const le of [true, false]) {
        const type = dv.getInt32(0, le);
        const rows = dv.getInt32(4, le);
        const cols = dv.getInt32(8, le);
        const imag = dv.getInt32(12, le);
        const nameLen = dv.getInt32(16, le);
        const m = Math.floor(type / 1000);
        const o = Math.floor(type / 100) % 10;
        const p = Math.floor(type / 10) % 10;
        const t = type % 10;
        if (type < 0 || m > 4 || o !== 0 || p > 5 || t > 2 || rows < 0 || cols < 0 || (imag !== 0 && imag !== 1) || nameLen < 1 || nameLen > 255) continue;
        if (le !== (m === 0)) continue;
        if (head.length >= 20 + nameLen) {
            const name = head.subarray(20, 20 + nameLen);
            if (name[nameLen - 1] !== 0 || name.subarray(0, nameLen - 1).some(c => c < 0x21 || c > 0x7e)) continue;
        }
        return { le, type, rows, cols, imag, nameLen };
    }
    return null;
}

export function matFlavor(head: Uint8Array): MatFlavor {
    if (isMatV5(head)) return 'v5';
    const text = latin1.decode(head.subarray(0, 19));
    // v7.3 is HDF5 behind a 512-byte user block of text.
    if (text === 'MATLAB 7.3 MAT-file' || (text.startsWith('MATLAB') && head[512] === 0x89 && head[513] === 0x48 && head[514] === 0x44 && head[515] === 0x46)) return 'v73';
    return v4Header(head) ? 'v4' : null;
}

/** For `sniff`: a `.mat` that is a MATLAB file of any level. */
export function looksLikeMat(head: Uint8Array): boolean {
    return matFlavor(head) !== null;
}

export function matV73Description(head: Uint8Array): string {
    return latin1.decode(head.subarray(0, 116)).replace(/[\0\s]+$/, '');
}

const SIZES = [8, 4, 4, 2, 2, 1];

/** Level 4: header (type, rows, cols, imagf, namlen), name, then the real part and the imaginary part in column order. */
export function readMatV4(bytes: Uint8Array): MatFile {
    const variables: MatFile['variables'] = [];
    const skipped: string[] = [];
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = 0;
    while (p + 20 <= bytes.length) {
        const h = v4Header(bytes.subarray(p, Math.min(bytes.length, p + 20 + 255)));
        if (!h) { skipped.push('(unreadable)'); break; }
        const prec = Math.floor(h.type / 10) % 10;
        const kind = h.type % 10;
        const name = latin1.decode(bytes.subarray(p + 20, p + 20 + h.nameLen - 1));
        let at = p + 20 + h.nameLen;
        const n = h.rows * h.cols;
        const part = n * SIZES[prec];
        const parts = kind === 2 ? 1 : 1 + h.imag;
        if (!Number.isFinite(part) || at + part * parts > bytes.length) { skipped.push(`${name} (cut short)`); break; }
        const read = (): MatNumArray => {
            const out = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const q = at + i * SIZES[prec];
                out[i] = prec === 0 ? dv.getFloat64(q, h.le) : prec === 1 ? dv.getFloat32(q, h.le) : prec === 2 ? dv.getInt32(q, h.le)
                    : prec === 3 ? dv.getInt16(q, h.le) : prec === 4 ? dv.getUint16(q, h.le) : dv.getUint8(q);
            }
            at += part;
            return out;
        };
        let value: MatValue;
        if (kind === 2) {
            value = { kind: 'opaque', cls: 'sparse', dims: [h.rows, h.cols] };
            at += part;
        } else if (kind === 1) {
            const codes = read();
            const rows: string[] = [];
            for (let r = 0; r < h.rows; r++) {
                let s = '';
                for (let c = 0; c < h.cols; c++) s += String.fromCharCode(codes[c * h.rows + r]);
                rows.push(s.replace(/\0+$/, ''));
            }
            value = { kind: 'char', dims: [h.rows, h.cols], rows };
        } else {
            const re = read();
            const im = h.imag ? read() : undefined;
            value = { kind: 'numeric', cls: prec === 0 ? 'double' : prec === 1 ? 'single' : prec === 2 ? 'int32' : prec === 3 ? 'int16' : prec === 4 ? 'uint16' : 'uint8', dims: [h.rows, h.cols], re, im };
        }
        variables.push({ name, value });
        p = at;
    }
    if (variables.length === 0) throw new Error('format');
    return { description: 'MATLAB Level 4 MAT-file', variables, skipped };
}
