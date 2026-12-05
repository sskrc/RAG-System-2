// SPSS system file (.sav; .zsav has its data in zlib blocks). The dictionary
// (variables, labels, value labels, long names, encoding) comes first, then the
// cases, either raw 8-byte slots or "bytecode" compressed.

import { unzlibSync } from 'fflate';
import { type DataCell, type DataTable, DataFormatError, type ParseOptions, MAX_COLUMNS, decodeText, emptyTable, viewOf } from './model';
import { looksLikeSpssSav, spssColumn, spssNumber, type SpssVariable } from './spssCommon';

interface Variable extends SpssVariable {
    nameBytes: Uint8Array;
    labelBytes?: Uint8Array;
    slot: number;
    /** The variables that carry the further 252-byte pieces of a very long string. */
    pieces: Variable[];
    /** The whole length of a very long string. */
    longLength: number;
}

function encodingLabel(name: string): string {
    const n = name.trim().toLowerCase().replace(/_/g, '-');
    if (/^utf-?8$/.test(n)) return 'utf-8';
    if (n === 'cp932' || n === 'shift-jis' || n === 'sjis' || n === 'ms932') return 'shift_jis';
    if (n === 'euc-jp') return 'euc-jp';
    if (n === 'cp936' || n === 'gbk') return 'gbk';
    if (n === 'cp949' || n === 'euc-kr') return 'euc-kr';
    if (n === 'cp950' || n === 'big5') return 'big5';
    const win = /^(?:cp|windows-?)?(125[0-8])$/.exec(n);
    if (win) return `windows-${win[1]}`;
    if (n === 'iso-8859-1' || n === 'latin1') return 'iso-8859-1';
    if (/^iso-8859-\d+$/.test(n)) return n;
    return 'windows-1252';
}

const codePageLabel = (cp: number): string | null =>
    cp === 65001 ? 'utf-8' : cp === 932 || cp === 943 ? 'shift_jis' : cp === 936 ? 'gbk' : cp === 949 ? 'euc-kr' : cp === 950 ? 'big5'
        : cp >= 1250 && cp <= 1258 ? `windows-${cp}` : cp === 28591 ? 'iso-8859-1' : null;

/** The 8-byte slots of the cases, however they are stored. */
class SlotReader {
    private pos = 0;
    private cmds = new Uint8Array(8);
    private cmdIndex = 8;
    constructor(private data: Uint8Array, private le: boolean, private compressed: boolean, private bias: number, private sysmis: number) { }

    next(out: Uint8Array): boolean {
        if (!this.compressed) {
            if (this.pos + 8 > this.data.length) return false;
            out.set(this.data.subarray(this.pos, this.pos + 8));
            this.pos += 8;
            return true;
        }
        for (;;) {
            if (this.cmdIndex >= 8) {
                if (this.pos + 8 > this.data.length) return false;
                this.cmds.set(this.data.subarray(this.pos, this.pos + 8));
                this.pos += 8;
                this.cmdIndex = 0;
            }
            const code = this.cmds[this.cmdIndex++];
            if (code === 0) continue;
            if (code === 252) return false;
            if (code === 253) {
                if (this.pos + 8 > this.data.length) return false;
                out.set(this.data.subarray(this.pos, this.pos + 8));
                this.pos += 8;
            } else if (code === 254) {
                out.fill(0x20);
            } else {
                viewOf(out).setFloat64(0, code === 255 ? this.sysmis : code - this.bias, this.le);
            }
            return true;
        }
    }
}

export function parseSav(bytes: Uint8Array, opts: ParseOptions): DataTable {
    if (!looksLikeSpssSav(bytes) || bytes.length < 176) throw new DataFormatError('notSav');
    const zsav = bytes[3] === 0x33;
    const v = viewOf(bytes);
    let le = true;
    const layout = v.getInt32(64, true);
    if (layout !== 2 && layout !== 3) {
        const be = v.getInt32(64, false);
        if (be === 2 || be === 3) le = false;
        else throw new DataFormatError('notSav');
    }
    const i32 = (at: number) => v.getInt32(at, le);
    const nominalCaseSize = i32(68);
    const compression = i32(72);
    const ncasesHeader = i32(80);
    const bias = v.getFloat64(84, le);
    const latin = (a: number, n: number) => decodeText(bytes.subarray(a, a + n), 'windows-1252').replace(/[\0 ]+$/, '');

    let sysmis = -Number.MAX_VALUE;
    let encoding = 'windows-1252';
    let encodingNamed = false;
    const vars: Variable[] = [];
    const slotVar: Array<Variable | null> = [];
    const longNames = new Map<string, string>();
    const veryLong = new Map<string, number>();
    const labelSets: Array<{ entries: Array<[Uint8Array, Uint8Array]>; idx: number[] }> = [];
    let pending: Array<[Uint8Array, Uint8Array]> | null = null;

    let p = 176;
    for (let guard = 0; ; guard++) {
        if (p + 4 > bytes.length || guard > 3_000_000) throw new DataFormatError('truncated');
        const rec = i32(p);
        p += 4;
        if (rec === 2) {
            if (p + 28 > bytes.length) throw new DataFormatError('truncated');
            const typ = i32(p);
            const hasLabel = i32(p + 4);
            const nMissing = i32(p + 8);
            const print = i32(p + 12);
            const nameBytes = bytes.subarray(p + 20, p + 28);
            p += 28;
            let labelBytes: Uint8Array | undefined;
            if (hasLabel) {
                const len = i32(p);
                if (len < 0 || len > 65536 || p + 4 + len > bytes.length) throw new DataFormatError('truncated');
                labelBytes = bytes.subarray(p + 4, p + 4 + len);
                p += 4 + Math.ceil(len / 4) * 4;
            }
            p += Math.abs(nMissing) * 8;
            if (slotVar.length > MAX_COLUMNS * 40) throw new DataFormatError('tooManyColumns');
            if (typ === -1) { slotVar.push(null); continue; }
            const variable: Variable = {
                name: '', nameBytes, labelBytes, width: typ, slot: slotVar.length, pieces: [], longLength: 0,
                fmtType: (print >> 16) & 0xff, fmtWidth: (print >> 8) & 0xff, fmtDec: print & 0xff,
            };
            vars.push(variable);
            slotVar.push(variable);
        } else if (rec === 3) {
            const n = i32(p);
            p += 4;
            if (n < 0 || n > 1_000_000) throw new DataFormatError('truncated');
            const entries: Array<[Uint8Array, Uint8Array]> = [];
            for (let i = 0; i < n; i++) {
                if (p + 9 > bytes.length) throw new DataFormatError('truncated');
                const len = bytes[p + 8];
                entries.push([bytes.subarray(p, p + 8), bytes.subarray(p + 9, p + 9 + len)]);
                p += 8 + Math.ceil((len + 1) / 8) * 8;
            }
            pending = entries;
        } else if (rec === 4) {
            const n = i32(p);
            p += 4;
            if (n < 0 || n > 1_000_000 || p + n * 4 > bytes.length) throw new DataFormatError('truncated');
            const idx: number[] = [];
            for (let i = 0; i < n; i++) idx.push(i32(p + i * 4) - 1);
            p += n * 4;
            if (pending) labelSets.push({ entries: pending, idx });
            pending = null;
        } else if (rec === 6) {
            p += 4 + Math.max(0, i32(p)) * 80;
        } else if (rec === 7) {
            const sub = i32(p);
            const size = i32(p + 4);
            const count = i32(p + 8);
            const start = p + 12;
            if (size < 0 || count < 0 || start + size * count > bytes.length) throw new DataFormatError('truncated');
            const len = size * count;
            if (sub === 3 && size === 4 && count >= 8) {
                const cp = codePageLabel(i32(start + 28));
                if (cp && !encodingNamed) encoding = cp;
            } else if (sub === 4 && size === 8 && count >= 1) {
                sysmis = v.getFloat64(start, le);
            } else if (sub === 20) {
                encoding = encodingLabel(latin(start, len));
                encodingNamed = true;
            } else if (sub === 13 || sub === 14) {
                const raw = decodeText(bytes.subarray(start, start + len), 'windows-1252');
                for (const pair of raw.split(sub === 13 ? '\t' : '\0')) {
                    const eq = pair.indexOf('=');
                    if (eq <= 0) continue;
                    const key = pair.slice(0, eq).trim().toUpperCase();
                    const val = pair.slice(eq + 1).replace(/\0+$/, '');
                    if (sub === 13) longNames.set(key, val); else veryLong.set(key, Number(val));
                }
            }
            p = start + len;
        } else if (rec === 999) {
            p += 4;
            break;
        } else {
            throw new DataFormatError('badRecord', String(rec));
        }
    }

    // Everything that is text, now that the encoding is settled.
    for (const variable of vars) {
        const short = decodeText(variable.nameBytes, encoding).replace(/[\0 ]+$/, '');
        variable.name = longNames.get(short.toUpperCase()) ?? short;
        if (variable.labelBytes) variable.label = decodeText(variable.labelBytes, encoding);
        const L = veryLong.get(short.toUpperCase());
        if (L && L > 255) variable.longLength = L;
    }
    // Fold the 252-byte pieces of a very long string into its first variable.
    const visible: Variable[] = [];
    for (let i = 0; i < vars.length; i++) {
        const variable = vars[i];
        visible.push(variable);
        if (variable.longLength) {
            const pieces = Math.ceil(variable.longLength / 252);
            variable.pieces = vars.slice(i + 1, i + pieces);
            i += pieces - 1;
        }
    }
    for (const set of labelSets) {
        for (const index of set.idx) {
            const variable = slotVar[index];
            if (!variable) continue;
            const map = variable.valueLabels ?? new Map<number | string, string>();
            for (const [key, label] of set.entries) {
                const text = decodeText(label, encoding);
                if (variable.width === 0) map.set(viewOf(key).getFloat64(0, le), text);
                else map.set(decodeText(key.subarray(0, Math.min(8, variable.width)), encoding).replace(/[\0 ]+$/, ''), text);
            }
            variable.valueLabels = map;
        }
    }
    if (visible.length > MAX_COLUMNS) throw new DataFormatError('tooManyColumns');

    let data: Uint8Array;
    let compressedData = compression === 1;
    if (compression === 2 || zsav) {
        if (p + 24 > bytes.length) throw new DataFormatError('truncated');
        const trailerOfs = Number(v.getBigInt64(p + 8, le));
        const trailerLen = Number(v.getBigInt64(p + 16, le));
        if (trailerOfs < 0 || trailerLen < 24 || trailerOfs + trailerLen > bytes.length) throw new DataFormatError('truncated');
        const nBlocks = i32(trailerOfs + 20);
        if (nBlocks < 0 || 24 + nBlocks * 24 > trailerLen) throw new DataFormatError('truncated');
        const parts: Uint8Array[] = [];
        let total = 0;
        for (let i = 0; i < nBlocks; i++) {
            const e = trailerOfs + 24 + i * 24;
            const cOfs = Number(v.getBigInt64(e + 8, le));
            const cSize = i32(e + 20);
            if (cOfs < 0 || cSize < 0 || cOfs + cSize > bytes.length) throw new DataFormatError('truncated');
            const block = unzlibSync(bytes.subarray(cOfs, cOfs + cSize));
            parts.push(block);
            total += block.length;
            if (total > 512 * 1024 * 1024) throw new DataFormatError('tooLarge');
        }
        data = new Uint8Array(total);
        let o = 0;
        for (const part of parts) { data.set(part, o); o += part.length; }
        compressedData = true;
    } else {
        data = bytes.subarray(p);
    }

    const table = emptyTable('sav');
    table.columns = visible.map(spssColumn);
    const caseSlots = nominalCaseSize > 0 ? nominalCaseSize : slotVar.length;
    const reader = new SlotReader(data, le, compressedData, bias, sysmis);
    const slotBuf = new Uint8Array(8);
    const caseBuf = new Uint8Array(caseSlots * 8);
    const caseView = viewOf(caseBuf);
    const stringOf = (variable: Variable): string => {
        const first = variable.longLength ? 252 : variable.width;
        let out = decodeText(caseBuf.subarray(variable.slot * 8, variable.slot * 8 + Math.min(first, variable.longLength || first)), encoding);
        let left = variable.longLength - 252;
        for (const piece of variable.pieces) {
            if (left <= 0) break;
            out += decodeText(caseBuf.subarray(piece.slot * 8, piece.slot * 8 + Math.min(252, left)), encoding);
            left -= 252;
        }
        return out.replace(/[\0 ]+$/, '');
    };
    let total = 0;
    outer: for (;;) {
        for (let s = 0; s < caseSlots; s++) {
            if (!reader.next(slotBuf)) break outer;
            caseBuf.set(slotBuf, s * 8);
        }
        total++;
        if (table.rows.length >= opts.maxRows) {
            if (ncasesHeader >= 0) break;
            continue;
        }
        const row: DataCell[] = [];
        for (const variable of visible) {
            if (variable.width === 0) {
                const num = caseView.getFloat64(variable.slot * 8, le);
                row.push(Number.isNaN(num) || num === sysmis ? null : spssNumber(variable, num));
            } else {
                row.push(stringOf(variable));
            }
        }
        table.rows.push(row);
    }
    table.totalRows = ncasesHeader >= 0 ? ncasesHeader : total;
    table.truncated = table.rows.length < table.totalRows;
    table.meta.push(['product', latin(4, 60)], ['created', `${latin(92, 9)} ${latin(101, 8)}`.trim()]);
    const fileLabel = latin(109, 64);
    if (fileLabel) table.meta.push(['fileLabel', fileLabel]);
    table.meta.push(['compression', zsav || compression === 2 ? 'zlib' : compression === 1 ? 'bytecode' : 'none'], ['encoding', encoding]);
    return table;
}
