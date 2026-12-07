/**
 * Which file with a shared extension is this family's. Each looks only at the head (`PREVIEW_SNIFF_BYTES`).
 */

/** Jet (Access 97 to 2003) and ACE (2007 on) both write "Standard Jet DB" / "Standard ACE DB" at byte 4. `.mdb` is also Mono's debug-symbol file. */
export function looksLikeJetDatabase(head: Uint8Array): boolean {
    if (head.length < 20 || head[0] !== 0x00 || head[1] !== 0x01 || head[2] !== 0x00 || head[3] !== 0x00) return false;
    const text = new TextDecoder('latin1').decode(head.subarray(4, 19));
    return text === 'Standard Jet DB' || text === 'Standard ACE DB';
}

/** A DuckDB database file: an 8-byte checksum, then the magic `DUCK` (`.ddb` is also other tools' data files). */
export function looksLikeDuckDb(head: Uint8Array): boolean {
    return head.length >= 16 && head[8] === 0x44 && head[9] === 0x55 && head[10] === 0x43 && head[11] === 0x4b;
}

/**
 * An Arrow IPC file (and Feather v2) starts and ends with `ARROW1`; an IPC stream (`.ipc` / `.arrows`) starts with the
 * 0xFFFFFFFF continuation marker and the metadata length, which is padded to 8 bytes.
 */
export function looksLikeArrowIpc(head: Uint8Array): boolean {
    if (head.length < 8) return false;
    if (head[0] === 0x41 && head[1] === 0x52 && head[2] === 0x52 && head[3] === 0x4f && head[4] === 0x57 && head[5] === 0x31) return true;
    if (head[0] !== 0xff || head[1] !== 0xff || head[2] !== 0xff || head[3] !== 0xff) return false;
    const length = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true);
    return length >= 8 && length <= 1 << 20 && length % 8 === 0;
}

/** A ROOT file begins with the four bytes `root`. */
export function looksLikeRootFile(head: Uint8Array): boolean {
    return head.length >= 4 && head[0] === 0x72 && head[1] === 0x6f && head[2] === 0x6f && head[3] === 0x74;
}

const VEGA_SCHEMA = /^https?:\/\/vega\.github\.io\/schema\/vega(?:-lite)?\//;

/** The string value of the top-level `$schema`, when the head reaches it. Strings are skipped whole. */
function topLevelSchema(text: string): string | null {
    let depth = 0;
    let i = 0;
    const n = text.length;
    while (i < n) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            if (depth === 1 && text.slice(i + 1, j) === '$schema') {
                let k = j + 1;
                while (k < n && /\s/.test(text[k])) k++;
                if (text[k] !== ':') return null;
                k++;
                while (k < n && /\s/.test(text[k])) k++;
                if (text[k] !== '"') return null;
                let e = k + 1;
                while (e < n && text[e] !== '"') e += text[e] === '\\' ? 2 : 1;
                return text.slice(k + 1, e);
            }
            i = j + 1;
            continue;
        }
        if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') depth--;
        i++;
    }
    return null;
}

/** A `.json` is a Vega or Vega-Lite spec when its top-level `$schema` points at vega.github.io. */
export function looksLikeVegaJson(head: Uint8Array): boolean {
    let start = 0;
    if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
    while (start < head.length && (head[start] === 0x20 || head[start] === 0x0a || head[start] === 0x0d || head[start] === 0x09)) start++;
    if (head[start] !== 0x7b || head.subarray(0, 2048).includes(0)) return false;
    const schema = topLevelSchema(new TextDecoder('utf-8').decode(head.subarray(start)));
    return schema !== null && VEGA_SCHEMA.test(schema);
}
