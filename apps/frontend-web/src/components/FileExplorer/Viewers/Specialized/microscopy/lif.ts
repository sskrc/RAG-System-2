import { CHANNEL_TINTS, GRAY_TINT } from './palette';
import { looksLikeLif } from './sniff';
import { MicroscopyError, checkPlane, samplesOf, u32, u64, type ByteSource, type InfoRows, type MicroChannel, type MicroFile, type MicroSeries } from './types';
import { childrenNamed, parseXml } from './xml';

// Leica .lif: `0x70` + size + `0x2A` + the length of an XML header in UTF-16
// characters + the XML, then memory blocks, each a small header
// (`0x70`, size, `0x2A`, data size, `0x2A`, name length, name) and the pixels.
// The header says, for every channel and axis, how many bytes to step to the
// next one (BytesInc), so a plane is addressed rather than assumed.

const LUT_COLORS: Record<string, number> = {
    red: 0xff0000, green: 0x00ff00, blue: 0x0000ff, cyan: 0x00ffff, magenta: 0xff00ff, yellow: 0xffff00, gray: GRAY_TINT, grey: GRAY_TINT,
};

const MAX_BLOCKS = 20000;

export async function openLif(src: ByteSource): Promise<MicroFile> {
    const head = await src.read(0, 13);
    if (!looksLikeLif(head)) throw new MicroscopyError('NOT_FORMAT', 'LIF');
    const blockSize = u32(head, 4);
    const chars = u32(head, 9);
    if (13 + chars * 2 > src.size || chars * 2 > 256 * 1024 * 1024) throw new MicroscopyError('TRUNCATED', 'LIF header');
    const xmlBytes = await src.read(13, chars * 2);
    const doc = parseXml(new TextDecoder('utf-16le').decode(xmlBytes));

    // Memory blocks by id: where their pixels start.
    const blocks = new Map<string, { start: number; size: number }>();
    for (let off = 8 + blockSize, n = 0; off + 22 <= src.size && n < MAX_BLOCKS; n++) {
        const h = await src.read(off, Math.min(64, src.size - off));
        if (h[0] !== 0x70) break;
        const size = u32(h, 4);
        if (h[8] !== 0x2a || h[17] !== 0x2a) break;
        const mem = u64(h, 9);
        const nameLen = u32(h, 18);
        const nameBytes = nameLen * 2 <= h.length - 22 ? h.subarray(22, 22 + nameLen * 2) : await src.read(off + 22, nameLen * 2);
        const name = new TextDecoder('utf-16le').decode(nameBytes);
        blocks.set(name, { start: off + 8 + size, size: mem });
        off += 8 + size + mem;
    }

    const series: MicroSeries[] = [];
    const walk = (el: Element, path: string) => {
        const name = el.getAttribute('Name') ?? '';
        const here = path ? `${path} / ${name}` : name;
        const image = el.querySelector(':scope > Data > Image');
        const memoryId = childrenNamed(el, 'Memory')[0]?.getAttribute('MemoryBlockID');
        const block = memoryId ? blocks.get(memoryId) : undefined;
        if (image && block && block.size > 0) {
            const s = lifSeries(image, here, block, src);
            if (s) series.push(s);
        }
        const kids = childrenNamed(el, 'Children')[0];
        if (kids) for (const child of childrenNamed(kids, 'Element')) walk(child, here);
    };
    const root = doc.documentElement;
    for (const el of childrenNamed(root, 'Element')) walk(el, '');
    if (series.length === 0) throw new MicroscopyError('UNSUPPORTED', 'no image with pixel data in this LIF');
    const info: InfoRows = [['Version', root.getAttribute('Version') ?? ''], ['Images', String(series.length)]];
    return { format: 'Leica LIF', info: info.filter(([, v]) => v), series };
}

function lifSeries(image: Element, name: string, block: { start: number; size: number }, src: ByteSource): MicroSeries | null {
    const desc = childrenNamed(image, 'ImageDescription')[0];
    if (!desc) return null;
    const chEls = childrenNamed(childrenNamed(desc, 'Channels')[0] ?? desc, 'ChannelDescription');
    const dimEls = childrenNamed(childrenNamed(desc, 'Dimensions')[0] ?? desc, 'DimensionDescription');
    if (chEls.length === 0 || dimEls.length === 0) return null;
    const dims = new Map<number, { n: number; inc: number; el: Element }>();
    for (const d of dimEls) dims.set(Number(d.getAttribute('DimID')), { n: Math.max(1, Number(d.getAttribute('NumberOfElements'))), inc: Number(d.getAttribute('BytesInc')), el: d });
    const dx = dims.get(1);
    if (!dx) return null;
    // An XZ scan has no Y: its depth axis is the image's height.
    const hasY = dims.has(2);
    const dy = hasY ? dims.get(2)! : dims.get(3) ?? { n: 1, inc: 0, el: dx.el };
    const dz = hasY ? dims.get(3) : undefined;
    const dt = dims.get(4);
    const resolution = Number(chEls[0].getAttribute('Resolution')) || 8;
    const bytesPer = Math.ceil(resolution / 8);
    const float = chEls[0].getAttribute('DataType') === '1';
    if (![1, 2, 4].includes(bytesPer) || (float && bytesPer !== 4)) return null;
    const width = dx.n, height = dy.n;
    const channels: MicroChannel[] = chEls.map((c, i) => ({
        name: `C${i + 1}`,
        color: LUT_COLORS[(c.getAttribute('LUTName') ?? '').toLowerCase()] ?? (chEls.length === 1 ? null : CHANNEL_TINTS[i % CHANNEL_TINTS.length]),
    }));
    const sizeZ = dz?.n ?? 1, sizeT = dt?.n ?? 1;
    const info: InfoRows = [];
    const unit = (d: { el: Element } | undefined, label: string) => {
        if (!d) return;
        const len = Number(d.el.getAttribute('Length'));
        const n = Number(d.el.getAttribute('NumberOfElements'));
        if (len > 0) info.push([label, `${n} elements over ${len.toPrecision(4)} ${d.el.getAttribute('Unit') ?? ''}`]);
    };
    unit(dx, 'X'); unit(hasY ? dy : undefined, 'Y'); unit(dz ?? (hasY ? undefined : dy), 'Z'); unit(dt, 'T');
    const extra = [...dims.keys()].filter((k) => k > 4 && (dims.get(k)?.n ?? 1) > 1);
    if (extra.length) info.push(['Not shown', `axes ${extra.join(', ')} (first position only)`]);

    return {
        name, width, height, sizeC: chEls.length, sizeZ, sizeT, channels, bits: resolution, zLabel: 'z', info,
        plane: async (c, z, t) => {
            checkPlane(width, height, bytesPer);
            const base = Number(chEls[c].getAttribute('BytesInc')) + z * (dz?.inc ?? 0) + t * (dt?.inc ?? 0);
            const extent = (height - 1) * dy.inc + (width - 1) * dx.inc + bytesPer;
            if (base < 0 || base + extent > block.size) throw new MicroscopyError('TRUNCATED', `plane ${c}/${z}/${t}`);
            const bytes = await src.read(block.start + base, extent);
            const out = new Uint8Array(width * height * bytesPer);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const from = y * dy.inc + x * dx.inc;
                    const to = (y * width + x) * bytesPer;
                    for (let k = 0; k < bytesPer; k++) out[to + k] = bytes[from + k];
                }
            }
            return { width, height, data: samplesOf(out, width * height, float ? 'f' : 'u', bytesPer) };
        },
    };
}
