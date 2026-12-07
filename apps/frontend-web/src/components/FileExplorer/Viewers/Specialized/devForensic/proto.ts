/**
 * Walk the fields of a protobuf message in `b[start, end)`. `fn` gets the field
 * number, the wire type, the value of a varint field, and for a length-delimited
 * field (2) or a fixed-size one (1: 8 bytes, 5: 4 bytes) the range of its bytes.
 * A varint is a double: exact below 2^53, which is every size and count; a 64-bit
 * id keeps only its leading bits, which still tells two ids apart.
 */
export function pbFields(b: Uint8Array, start: number, end: number, fn: (field: number, wire: number, value: number, s: number, e: number) => void): void {
    let p = start;
    const varint = (): number => {
        let r = 0;
        let shift = 0;
        while (p < end) {
            const c = b[p++];
            r += (c & 0x7f) * 2 ** shift;
            if (!(c & 0x80)) break;
            shift += 7;
        }
        return r;
    };
    while (p < end) {
        const key = varint();
        const field = Math.floor(key / 8);
        const wire = key & 7;
        if (wire === 0) fn(field, wire, varint(), 0, 0);
        else if (wire === 2) {
            const n = varint();
            if (p + n > end) return;
            fn(field, wire, 0, p, p + n);
            p += n;
        } else if (wire === 1) { if (p + 8 > end) return; fn(field, wire, 0, p, p + 8); p += 8; }
        else if (wire === 5) { if (p + 4 > end) return; fn(field, wire, 0, p, p + 4); p += 4; }
        else return;
    }
}
