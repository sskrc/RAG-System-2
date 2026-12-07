import { PREVIEW_SNIFF_BYTES } from '../../../utils/previewText';

/**
 * Which `.json` is a Lottie animation, and which `.gpx` is a Guitar Pro 6 score rather than a GPS track.
 * Both look only at the head of the file (`PREVIEW_SNIFF_BYTES`).
 */

/** The names the file's top-level object holds, as far as the head reaches. Strings are skipped whole, so a long embedded image costs one pass. */
function topLevelKeys(text: string): Set<string> {
    const keys = new Set<string>();
    let depth = 0;
    let i = 0;
    const n = text.length;
    while (i < n) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            if (depth === 1) {
                let k = j + 1;
                while (k < n && (text[k] === ' ' || text[k] === '\n' || text[k] === '\r' || text[k] === '\t')) k++;
                if (text[k] === ':' && j < n) keys.add(text.slice(i + 1, j));
            }
            i = j + 1;
            continue;
        }
        if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') depth--;
        i++;
    }
    return keys;
}

const LOTTIE_KEYS = new Set(['v', 'fr', 'ip', 'op', 'w', 'h', 'nm', 'ddd', 'assets', 'layers', 'fonts', 'chars', 'markers', 'meta', 'mn', 'props', 'tgs']);

/**
 * A Lottie file is an object with `v` (the version), `fr` (frame rate) and either `layers` or, when the
 * head ends before it, the in/out points and size (`ip`, `op`, `w`, `h`) that sit just before the layers.
 * Any other JSON (a package.json, a GeoJSON, a Vega spec) lacks `fr`.
 */
export function looksLikeLottieJson(head: Uint8Array): boolean {
    let start = 0;
    if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
    while (start < head.length && (head[start] === 0x20 || head[start] === 0x0a || head[start] === 0x0d || head[start] === 0x09)) start++;
    if (head[start] !== 0x7b) return false;
    if (head.subarray(0, 2048).includes(0)) return false;
    const keys = topLevelKeys(new TextDecoder('utf-8').decode(head.subarray(start)));
    if (keys.has('v') && keys.has('fr')) {
        return keys.has('layers') || (keys.has('ip') && keys.has('op') && keys.has('w') && keys.has('h'));
    }
    // Older exports write the (large) `assets` first and put `fr` after the layers, so the head ends before it.
    // Then every key seen has to be a Lottie one, and the layers' own fields (`ks` transform, `ty` type, `ind`) must be there.
    if (head.length < PREVIEW_SNIFF_BYTES || keys.size === 0 || ![...keys].every((k) => LOTTIE_KEYS.has(k))) return false;
    if (!keys.has('layers') && !keys.has('assets')) return false;
    const text = new TextDecoder('utf-8').decode(head.subarray(start));
    return /"ks"\s*:\s*\{/.test(text) && /"ty"\s*:\s*\d/.test(text) && /"ind"\s*:/.test(text);
}

/** Guitar Pro 6 packs its score in a BCFZ (compressed) or BCFS (plain) container; GPS Exchange is XML. */
export function looksLikeGuitarProGpx(head: Uint8Array): boolean {
    if (head.length < 4) return false;
    const tag = String.fromCharCode(head[0], head[1], head[2], head[3]);
    return tag === 'BCFZ' || tag === 'BCFS';
}
