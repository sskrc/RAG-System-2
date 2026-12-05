import { unzlibSync } from 'fflate';
import { BLUE_TINT, CHANNEL_TINTS, GREEN_TINT, RED_TINT } from './palette';
import { MicroscopyError, checkPlane, samplesOf, u32, type ByteSource, type InfoRows, type MicroChannel, type MicroFile, type MicroSeries } from './types';
import { childrenNamed, parseXml } from './xml';

// PixInsight .xisf: `XISF0100`, the length of an XML header, the header, then
// the data blocks it points to (`attachment:position:size`, or inline base64).
// A block may be zlib compressed, with its bytes shuffled by item first.
// LZ4 and Zstd blocks are named in the error.

const looksLikeXisf = (head: Uint8Array): boolean => head.length >= 8 && new TextDecoder().decode(head.subarray(0, 8)) === 'XISF0100';

const FORMATS: Record<string, { bytes: number; kind: 'u' | 'f' }> = {
    UInt8: { bytes: 1, kind: 'u' }, UInt16: { bytes: 2, kind: 'u' }, UInt32: { bytes: 4, kind: 'u' },
    Float32: { bytes: 4, kind: 'f' }, Float64: { bytes: 8, kind: 'f' },
};

const MAX_BLOCK_BYTES = 1024 * 1024 * 1024;

/** Undoes the byte shuffle ("+sh"): the first bytes of every item come first, then the second bytes, ... */
function unshuffle(data: Uint8Array, itemSize: number): Uint8Array {
    if (itemSize < 2) return data;
    const items = Math.floor(data.length / itemSize);
    const out = new Uint8Array(data.length);
    for (let b = 0; b < itemSize; b++) for (let i = 0; i < items; i++) out[i * itemSize + b] = data[b * items + i];
    out.set(data.subarray(items * itemSize), items * itemSize);
    return out;
}

export async function openXisf(src: ByteSource): Promise<MicroFile> {
    const head = await src.read(0, 16);
    if (!looksLikeXisf(head)) throw new MicroscopyError('NOT_FORMAT', 'XISF');
    const headerLen = u32(head, 8);
    if (16 + headerLen > src.size || headerLen > 64 * 1024 * 1024) throw new MicroscopyError('TRUNCATED', 'XISF header');
    const doc = parseXml(new TextDecoder().decode(await src.read(16, headerLen)));
    const images = childrenNamed(doc.documentElement, 'Image');
    if (images.length === 0) throw new MicroscopyError('UNSUPPORTED', 'no image in this XISF');

    const series: MicroSeries[] = images.map((el, index) => {
        const [w, h, n] = (el.getAttribute('geometry') ?? '').split(':').map(Number);
        const channelsN = n || 1;
        const format = FORMATS[el.getAttribute('sampleFormat') ?? ''];
        if (!(w > 0 && h > 0) || !format) throw new MicroscopyError('UNSUPPORTED', `sample format ${el.getAttribute('sampleFormat')}`);
        const littleEndian = (el.getAttribute('byteOrder') ?? 'little') !== 'big';
        const planar = (el.getAttribute('pixelStorage') ?? 'Planar') !== 'Normal';
        const planeBytes = w * h * format.bytes;
        const compression = el.getAttribute('compression') ?? '';
        const [codec = '', sizeText = '', itemText = ''] = compression.split(':');
        const location = (el.getAttribute('location') ?? '').split(':');
        const colorSpace = el.getAttribute('colorSpace') ?? 'Gray';
        const channels: MicroChannel[] = Array.from({ length: channelsN }, (_, c) =>
            colorSpace === 'RGB' && channelsN === 3
                ? { name: ['Red', 'Green', 'Blue'][c], color: [RED_TINT, GREEN_TINT, BLUE_TINT][c] }
                : { name: `C${c + 1}`, color: channelsN === 1 ? null : CHANNEL_TINTS[c % CHANNEL_TINTS.length] });

        const info: InfoRows = [['Color space', colorSpace], ['Sample format', el.getAttribute('sampleFormat') ?? ''], ['Storage', planar ? 'planar' : 'interleaved']];
        if (compression) info.push(['Compression', compression]);
        const bounds = el.getAttribute('bounds');
        if (bounds) info.push(['Bounds', bounds.replace(':', ' to ')]);
        let keywords = 0;
        for (const k of childrenNamed(el, 'FITSKeyword')) {
            const key = k.getAttribute('name') ?? '';
            if (!key || key === 'COMMENT' || key === 'HISTORY' || keywords >= 60) continue;
            keywords++;
            info.push([key, (k.getAttribute('value') ?? '').replace(/^'(.*?)\s*'$/, '$1')]);
        }

        let whole: Promise<Uint8Array> | null = null;
        const block = (): Promise<Uint8Array> => {
            whole ??= (async () => {
                let stored: Uint8Array;
                if (location[0] === 'attachment') {
                    stored = await src.read(Number(location[1]), Number(location[2]));
                } else if (location[0] === 'inline' && location[1] === 'base64') {
                    stored = Uint8Array.from(atob(location.slice(2).join(':') || el.textContent?.trim() || ''), (ch) => ch.charCodeAt(0));
                } else if (location[0] === 'embedded') {
                    stored = Uint8Array.from(atob(el.querySelector('Data')?.textContent?.trim() ?? ''), (ch) => ch.charCodeAt(0));
                } else throw new MicroscopyError('UNSUPPORTED', `data location ${location[0]}`);
                if (!codec) return stored;
                if (Number(sizeText) > MAX_BLOCK_BYTES) throw new MicroscopyError('TOO_LARGE', `${sizeText} bytes`);
                if (codec === 'zlib' || codec === 'zlib+sh') {
                    const raw = unzlibSync(stored, { out: new Uint8Array(Number(sizeText)) });
                    return codec === 'zlib+sh' ? unshuffle(raw, Number(itemText)) : raw;
                }
                throw new MicroscopyError('UNSUPPORTED', `${codec} compressed data`);
            })();
            return whole;
        };

        return {
            name: images.length > 1 ? `Image ${index + 1}` : 'XISF',
            width: w, height: h, sizeC: channelsN, sizeZ: 1, sizeT: 1, channels, bits: format.bytes * 8, zLabel: 'z' as const,
            info: index === 0 ? [['Images', String(images.length)], ...info] : info,
            plane: async (c) => {
                checkPlane(w, h, format.bytes);
                let bytes: Uint8Array;
                if (!codec && planar && location[0] === 'attachment') {
                    bytes = await src.read(Number(location[1]) + c * planeBytes, planeBytes);
                } else {
                    const data = await block();
                    if (data.length < planeBytes * channelsN) throw new MicroscopyError('TRUNCATED', 'XISF data block');
                    if (planar) bytes = data.subarray(c * planeBytes, (c + 1) * planeBytes);
                    else {
                        bytes = new Uint8Array(planeBytes);
                        for (let i = 0; i < w * h; i++) for (let k = 0; k < format.bytes; k++) bytes[i * format.bytes + k] = data[(i * channelsN + c) * format.bytes + k];
                    }
                }
                return { width: w, height: h, data: samplesOf(bytes, w * h, format.kind, format.bytes, littleEndian) };
            },
        };
    });
    return { format: 'PixInsight XISF', info: [], series };
}
