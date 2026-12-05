// Readable runs inside a binary: the fallback when a format's own layout is
// not decoded (Ichitaro, OneNote, WinHelp topics). Only text that looks like
// prose is kept: a run of letters, kana, ideographs and spaces.

const MAX_RUNS = 4000;

const isLetterCode = (c: number): boolean =>
    (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xc0 && c <= 0x24f);

const isKana = (c: number): boolean => c >= 0x3040 && c <= 0x30ff;
const isCjk = (c: number): boolean => c >= 0x4e00 && c <= 0x9fff;

/** The alphabets a document's text uses: ASCII, Latin-1, Japanese punctuation, kana, ideographs, full-width forms. */
const isTextCode = (c: number): boolean =>
    c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || (c > 0x20 && c < 0x7f) || (c >= 0xc0 && c <= 0xff && c !== 0xd7 && c !== 0xf7) || (c >= 0x3000 && c <= 0x30ff) || (c >= 0x4e00 && c <= 0x9fff) || (c >= 0xff01 && c <= 0xff9f);

/**
 * Whether a run of characters reads as text and not as binary that happens to
 * decode: mostly ASCII with some letters, or Japanese with kana in it. A run of
 * ideographs alone has to be long, since random bytes land there a third of
 * the time.
 */
function looksLikeText(run: string, minChars: number): boolean {
    let ascii = 0;
    let letters = 0;
    let kana = 0;
    let cjk = 0;
    for (let i = 0; i < run.length; i++) {
        const c = run.charCodeAt(i);
        if (c >= 0x20 && c < 0x7f) ascii++;
        if (isLetterCode(c) && c < 0x3000) letters++;
        if (isKana(c)) kana++;
        if (isCjk(c)) cjk++;
    }
    if (run.length < minChars) return false;
    if (letters >= Math.min(3, minChars) && ascii * 10 >= run.length * 6) return true;
    if (kana >= 2 && run.length >= 5) return true;
    return cjk >= 10;
}

/** Runs of UTF-16LE text that read as text, at least `minChars` long. */
export function utf16Runs(b: Uint8Array, minChars = 4): string[] {
    const out: string[] = [];
    for (const phase of [0, 1]) {
        if (phase === 1 && out.length > 0) break;
        let run = '';
        const flush = () => {
            if (looksLikeText(run, minChars)) out.push(run.replace(/[\r\n\t]+/g, ' ').trim());
            run = '';
        };
        for (let i = phase; i + 1 < b.length && out.length < MAX_RUNS; i += 2) {
            const c = b[i] | (b[i + 1] << 8);
            if (isTextCode(c)) run += String.fromCharCode(c);
            else flush();
        }
        flush();
    }
    return dedupe(out);
}

/** Runs of Shift_JIS or ASCII text. */
export function sjisRuns(b: Uint8Array, minBytes = 8): string[] {
    const out: string[] = [];
    let start = -1;
    let letters = 0;
    const flush = (end: number) => {
        if (start >= 0 && end - start >= minBytes && letters >= 4) {
            try {
                out.push(new TextDecoder('shift_jis').decode(b.subarray(start, end)).replace(/[\r\n\t]+/g, ' ').trim());
            } catch {
                /* the run is skipped */
            }
        }
        start = -1;
        letters = 0;
    };
    let i = 0;
    while (i < b.length && out.length < MAX_RUNS) {
        const c = b[i];
        const lead = (c >= 0x81 && c <= 0x9f) || (c >= 0xe0 && c <= 0xfc);
        if (c >= 0x20 && c < 0x7f) {
            if (start < 0) start = i;
            if (isLetterCode(c)) letters++;
            i++;
        } else if (lead && i + 1 < b.length && ((b[i + 1] >= 0x40 && b[i + 1] <= 0x7e) || (b[i + 1] >= 0x80 && b[i + 1] <= 0xfc))) {
            if (start < 0) start = i;
            letters++;
            i += 2;
        } else if (c >= 0xa1 && c <= 0xdf) {
            if (start < 0) start = i;
            letters++;
            i++;
        } else {
            flush(i);
            i++;
        }
    }
    flush(i);
    return dedupe(out);
}

function dedupe(runs: string[]): string[] {
    const out: string[] = [];
    for (const r of runs) if (r && r !== out[out.length - 1]) out.push(r);
    return out;
}
