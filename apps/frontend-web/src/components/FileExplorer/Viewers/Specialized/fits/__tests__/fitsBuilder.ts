// Builds small, format-correct FITS files in memory for the tests.

export type CardSpec = [key: string, value?: string | number | boolean | null, comment?: string];

/** One 80-char card. Strings are quoted with '' escaping; numbers right-justified to column 30. */
export function card(key: string, value?: string | number | boolean | null, comment?: string): string {
    let s: string;
    if (value === undefined || value === null) {
        s = key.padEnd(8) + (comment ?? '');
    } else {
        let v: string;
        if (typeof value === 'string') v = `'${value.replace(/'/g, "''").padEnd(8)}'`;
        else if (typeof value === 'boolean') v = (value ? 'T' : 'F').padStart(20);
        else v = String(value).padStart(20);
        s = `${key.padEnd(8)}= ${v}${comment ? ` / ${comment}` : ''}`;
    }
    if (s.length > 80) throw new Error(`card too long: ${s}`);
    return s.padEnd(80);
}

export function header(cards: (CardSpec | string)[]): Uint8Array {
    const lines = cards.map(c => (typeof c === 'string' ? c.padEnd(80) : card(...c)));
    lines.push('END'.padEnd(80));
    const text = lines.join('');
    const len = Math.ceil(text.length / 2880) * 2880;
    const out = new Uint8Array(len).fill(32);
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
    return out;
}

export function padData(data: Uint8Array): Uint8Array {
    const out = new Uint8Array(Math.ceil(data.length / 2880) * 2880);
    out.set(data);
    return out;
}

export function concat(parts: Uint8Array[]): ArrayBuffer {
    const len = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out.buffer;
}

/** Big-endian pixel bytes for a BITPIX. */
export function pixels(bitpix: number, values: number[]): Uint8Array {
    const size = Math.abs(bitpix) / 8;
    const buf = new Uint8Array(values.length * size);
    const dv = new DataView(buf.buffer);
    values.forEach((v, i) => {
        const o = i * size;
        switch (bitpix) {
            case 8: dv.setUint8(o, v); break;
            case 16: dv.setInt16(o, v, false); break;
            case 32: dv.setInt32(o, v, false); break;
            case 64: dv.setBigInt64(o, BigInt(v), false); break;
            case -32: dv.setFloat32(o, v, false); break;
            case -64: dv.setFloat64(o, v, false); break;
        }
    });
    return buf;
}

/** Primary image HDU (header + padded data). */
export function imageHdu(bitpix: number, dims: number[], values: number[], extra: CardSpec[] = [], ext = false): Uint8Array[] {
    const cards: CardSpec[] = [
        ext ? ['XTENSION', 'IMAGE'] : ['SIMPLE', true],
        ['BITPIX', bitpix],
        ['NAXIS', dims.length],
        ...dims.map((d, i) => [`NAXIS${i + 1}`, d] as CardSpec),
        ...(ext ? [['PCOUNT', 0], ['GCOUNT', 1]] as CardSpec[] : []),
        ...extra,
    ];
    return [header(cards), padData(pixels(bitpix, values))];
}
