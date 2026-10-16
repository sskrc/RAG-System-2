import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    PREVIEW_SNIFF_BYTES,
    PREVIEW_TEXT_MAX_BYTES,
    decodePreviewBytes,
    decodePreviewText,
    headLooksBinary,
    loadPreviewText,
    needsPreviewText,
    parseContentRangeTotal,
    planPreviewText,
} from '../previewText';
import { isLikelyBinary } from '../../../../utils/fileUtils';

const ascii = (text: string) => new TextEncoder().encode(text);

describe('parseContentRangeTotal', () => {
    it('reads the total of a 206 and of a 416', () => {
        expect(parseContentRangeTotal('bytes 0-65535/2147483648')).toBe(2147483648);
        expect(parseContentRangeTotal('bytes */0')).toBe(0);
    });

    it('has no total for anything else', () => {
        expect(parseContentRangeTotal(null)).toBeNull();
        expect(parseContentRangeTotal('bytes 0-10/*')).toBeNull();
        expect(parseContentRangeTotal('items 0-10/20')).toBeNull();
    });
});

describe('headLooksBinary — the same answer isLikelyBinary gave on the whole file', () => {
    const cases: Array<[string, Uint8Array]> = [
        ['zeros (an empty disk image)', new Uint8Array(PREVIEW_SNIFF_BYTES)],
        ['a vhdx signature, then zeros', ascii('vhdxfile' + '\0'.repeat(1000))],
        ['plain ASCII', ascii('hello\nworld\n'.repeat(500))],
        ['UTF-8 Japanese', ascii('日本語のログ\n'.repeat(500))],
        ['control characters over 10%', ascii('\x01\x02abcdefgh'.repeat(200))],
        ['text whose first NUL is past 1024 characters', ascii('a'.repeat(2000) + '\0')],
    ];

    it.each(cases)('%s', (_label, bytes) => {
        const wholeFile = new TextDecoder().decode(bytes);
        expect(headLooksBinary(bytes)).toBe(isLikelyBinary(wholeFile));
    });

    it('calls the disk image binary and the log text', () => {
        expect(headLooksBinary(new Uint8Array(PREVIEW_SNIFF_BYTES))).toBe(true);
        expect(headLooksBinary(ascii('2026-09-29 INFO started\n'.repeat(100)))).toBe(false);
    });
});

describe('planPreviewText', () => {
    it('stops at the head for a binary file, whatever its size', () => {
        expect(planPreviewText(new Uint8Array(1024), 2 ** 31)).toEqual({ kind: 'binary' });
    });

    it('is done when the head is the whole file', () => {
        expect(planPreviewText(ascii('short'), 5)).toEqual({ kind: 'done' });
        expect(planPreviewText(new Uint8Array(0), 0)).toEqual({ kind: 'done' });
    });

    it('reads on up to the cap, never past it', () => {
        const head = ascii('a'.repeat(PREVIEW_SNIFF_BYTES));
        expect(planPreviewText(head, 100_000)).toEqual({ kind: 'more', end: 100_000 });
        expect(planPreviewText(head, 3 * 2 ** 30)).toEqual({ kind: 'more', end: PREVIEW_TEXT_MAX_BYTES });
    });

    it('reads up to the cap when the size is unknown', () => {
        expect(planPreviewText(ascii('a'.repeat(100)), null, 1000)).toEqual({ kind: 'more', end: 1000 });
    });
});

describe('decodePreviewText', () => {
    it('drops a character the cut went through instead of writing U+FFFD', () => {
        const bytes = ascii('ab日');
        const cut = bytes.subarray(0, bytes.length - 1);
        expect(decodePreviewText(cut, true)).toBe('ab');
        expect(decodePreviewText(bytes, false)).toBe('ab日');
    });

    it('drops a UTF-8 BOM, as Response.text() did', () => {
        expect(decodePreviewText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), false)).toBe('a');
    });
});

// PA-34: a file that is not UTF-8 is shown decoded, and flagged so the overlay
// opens it read-only.
describe('decodePreviewBytes', () => {
    // 日本語 in Shift_JIS and in EUC-JP.
    const shiftJis = new Uint8Array([0x31, 0x2c, 0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x0d, 0x0a]);
    const eucJp = new Uint8Array([0xc6, 0xfc, 0xcb, 0xdc, 0xb8, 0xec]);

    it('leaves UTF-8 unflagged, including a character the cut went through', () => {
        expect(decodePreviewBytes(ascii('1,日本語\r\n'), false)).toEqual({ text: '1,日本語\r\n' });
        const cut = ascii('日本語').subarray(0, 7);
        expect(decodePreviewBytes(cut, true)).toEqual({ text: '日本' });
    });

    it('reads Shift_JIS as Shift_JIS and says so', () => {
        expect(decodePreviewBytes(shiftJis, false)).toEqual({ text: '1,日本語\r\n', notUtf8: { shownAs: 'shift_jis' } });
    });

    it('flags EUC-JP too, whatever it is shown as', () => {
        expect(decodePreviewBytes(eucJp, false).notUtf8).toBeDefined();
    });

    it('falls back to UTF-8 with replacement characters when nothing fits', () => {
        const result = decodePreviewBytes(new Uint8Array([0x61, 0xff, 0x62]), false);
        expect(result).toEqual({ text: 'a\ufffdb', notUtf8: { shownAs: 'utf-8' } });
    });
});

describe('needsPreviewText — the condition FullPreviewOverlay had', () => {
    it('reads files no viewer claims', () => {
        expect(needsPreviewText('disk.vhdx', false)).toBe(true);
        expect(needsPreviewText('Makefile', false)).toBe(true);
    });

    it('reads text files no viewer claims', () => {
        expect(needsPreviewText('notes.txt', false)).toBe(true);
        expect(needsPreviewText('page.md', false)).toBe(true);
    });

    it('leaves a text extension to its viewer unless the viewer checks the text (AR-80)', () => {
        // Collabora and MhtmlPreview read the file themselves.
        expect(needsPreviewText('table.csv', true)).toBe(false);
        expect(needsPreviewText('saved.mhtml', true)).toBe(false);
        // A score has to be told from any other `.xml`; a `.musicxml` is one.
        expect(needsPreviewText('pom.xml', true, true)).toBe(true);
        expect(needsPreviewText('score.musicxml', true, true)).toBe(false);
    });

    it('leaves binaries to BinaryPreview, but looks at a .dat', () => {
        expect(needsPreviewText('firmware.bin', false)).toBe(false);
        expect(needsPreviewText('setup.exe', false)).toBe(false);
        expect(needsPreviewText('records.dat', false)).toBe(true);
    });

    it('leaves viewers, archives and media to themselves', () => {
        expect(needsPreviewText('win98.vhd', true)).toBe(false);
        expect(needsPreviewText('model.onnx', true)).toBe(false);
        expect(needsPreviewText('bundle.zip', false)).toBe(false);
        expect(needsPreviewText('photo.jpg', false)).toBe(false);
        expect(needsPreviewText('clip.mp4', false)).toBe(false);
    });
});

// ---- loadPreviewText against a fake server --------------------------------

interface FakeFile {
    size: number;
    byteAt: (offset: number) => number;
    /** Answer every request with a 200 and the whole body, like a server without Range. */
    ignoreRange?: boolean;
}

const CHUNK = 16 * 1024;

/** Serves `file` lazily and counts what it actually handed out. */
const serve = (file: FakeFile) => {
    const log: Array<{ range: string | null; status: number; served: number }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        const range = new Headers(init?.headers).get('range');
        const match = range?.match(/^bytes=(\d+)-(\d+)$/);
        let start = 0;
        let end = file.size;
        let status = 200;
        const headers = new Headers({ 'Content-Type': 'application/octet-stream' });
        if (match && !file.ignoreRange) {
            start = Number(match[1]);
            if (start >= file.size) {
                log.push({ range, status: 416, served: 0 });
                return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
            }
            end = Math.min(Number(match[2]) + 1, file.size);
            status = 206;
            headers.set('Content-Range', `bytes ${start}-${end - 1}/${file.size}`);
        }
        const entry = { range, status, served: 0 };
        log.push(entry);
        let offset = start;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (offset >= end) {
                    controller.close();
                    return;
                }
                const size = Math.min(CHUNK, end - offset);
                const chunk = new Uint8Array(size);
                for (let i = 0; i < size; i++) chunk[i] = file.byteAt(offset + i);
                offset += size;
                entry.served += size;
                controller.enqueue(chunk);
            },
        }, { highWaterMark: 0 });
        return new Response(body, { status, headers });
    });
    vi.stubGlobal('fetch', fetchMock);
    return log;
};

const zeros = () => 0;
const letters = (offset: number) => 0x61 + (offset % 26);

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('loadPreviewText', () => {
    it('reads 64 KiB of a 2 GiB disk image and calls it binary', async () => {
        const log = serve({ size: 2 * 2 ** 30, byteAt: zeros });
        expect(await loadPreviewText('/api/fs/files/x')).toEqual({ kind: 'binary' });
        expect(log).toEqual([{ range: `bytes=0-${PREVIEW_SNIFF_BYTES - 1}`, status: 206, served: PREVIEW_SNIFF_BYTES }]);
    });

    it('reads a small text file in one request', async () => {
        const log = serve({ size: 100, byteAt: letters });
        const result = await loadPreviewText('/api/fs/files/x');
        expect(result).toMatchObject({ kind: 'text', truncated: false, loadedBytes: 100, totalBytes: 100 });
        expect(result.kind === 'text' && result.text.slice(0, 3)).toBe('abc');
        expect(log).toHaveLength(1);
    });

    it('reads a large text file up to the cap and says it is cut', async () => {
        const size = 3 * 2 ** 30;
        const maxBytes = 256 * 1024;
        const log = serve({ size, byteAt: letters });
        const result = await loadPreviewText('/api/fs/files/x', { maxBytes });
        expect(result).toMatchObject({ kind: 'text', truncated: true, loadedBytes: maxBytes, totalBytes: size });
        expect(result.kind === 'text' && result.text.length).toBe(maxBytes);
        expect(log.map((r) => r.range)).toEqual([
            `bytes=0-${PREVIEW_SNIFF_BYTES - 1}`,
            `bytes=${PREVIEW_SNIFF_BYTES}-${maxBytes - 1}`,
        ]);
        expect(log.reduce((sum, r) => sum + r.served, 0)).toBe(maxBytes);
    });

    it('reads a text file between the head and the cap to its end', async () => {
        const size = PREVIEW_SNIFF_BYTES + 10;
        serve({ size, byteAt: letters });
        const result = await loadPreviewText('/api/fs/files/x');
        expect(result).toMatchObject({ kind: 'text', truncated: false, loadedBytes: size, totalBytes: size });
    });

    it('shows an empty file as empty text (the server answers 416)', async () => {
        serve({ size: 0, byteAt: zeros });
        expect(await loadPreviewText('/api/fs/files/x')).toEqual({
            kind: 'text', text: '', truncated: false, loadedBytes: 0, totalBytes: 0,
        });
    });

    it('stops reading a server that ignores Range', async () => {
        const log = serve({ size: 2 * 2 ** 30, byteAt: zeros, ignoreRange: true });
        expect(await loadPreviewText('/api/fs/files/x')).toEqual({ kind: 'binary' });
        expect(log).toHaveLength(1);
        expect(log[0].status).toBe(200);
        // A few chunks past the head at most, never the file.
        expect(log[0].served).toBeLessThanOrEqual(PREVIEW_SNIFF_BYTES + 4 * CHUNK);
    });

    it('caps text from a server that ignores Range, size unknown', async () => {
        const maxBytes = 200 * 1024;
        const log = serve({ size: 50 * 2 ** 20, byteAt: letters, ignoreRange: true });
        const result = await loadPreviewText('/api/fs/files/x', { maxBytes });
        expect(result).toMatchObject({ kind: 'text', truncated: true, loadedBytes: maxBytes, totalBytes: null });
        expect(log.every((r) => r.served <= maxBytes + 4 * CHUNK)).toBe(true);
    });
});
