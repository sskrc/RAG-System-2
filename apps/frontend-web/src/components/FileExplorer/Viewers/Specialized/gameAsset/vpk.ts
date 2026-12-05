// Valve VPK (the `_dir.vpk` file of a pack, or a single-file pack): the
// directory tree. Versions 1 and 2.
// https://developer.valvesoftware.com/wiki/VPK_(file_format)

import { fail, view, type Io } from './binary';
import { looksLikeVpk } from './sniff';

export interface VpkEntry { path: string; size: number; preload: number; archive: number; crc: number }

const MAX_ENTRIES = 300_000;

export async function parseVpk(io: Io): Promise<{ version: number; entries: VpkEntry[] }> {
    const head = await io.read(0, 28);
    if (!looksLikeVpk(head)) fail('not a VPK (no 0x55AA1234 signature)');
    const hv = view(head);
    const version = hv.getUint32(4, true);
    if (version !== 1 && version !== 2) fail(`unsupported VPK version ${version}`);
    const treeSize = hv.getUint32(8, true);
    const headerSize = version === 1 ? 12 : 28;
    if (treeSize > 128 * 1024 * 1024 || headerSize + treeSize > io.size) fail('the tree lies beyond the file');
    const tree = await io.read(headerSize, headerSize + treeSize);
    const tv = view(tree);
    let p = 0;
    const dec = new TextDecoder('utf-8');
    const word = (): string => {
        let e = p;
        while (e < tree.length && tree[e] !== 0) e++;
        const w = dec.decode(tree.subarray(p, e));
        p = e + 1;
        return w;
    };
    const entries: VpkEntry[] = [];
    scan: while (p < tree.length) {
        const ext = word();
        if (!ext) break;
        for (;;) {
            const dir = word();
            if (!dir) break;
            for (;;) {
                const name = word();
                if (!name) break;
                if (p + 18 > tree.length) break scan;
                const preload = tv.getUint16(p + 4, true);
                const entry: VpkEntry = {
                    path: `${dir === ' ' ? '' : dir + '/'}${name === ' ' ? '' : name}${ext === ' ' ? '' : '.' + ext}`,
                    crc: tv.getUint32(p, true), preload, archive: tv.getUint16(p + 6, true),
                    size: tv.getUint32(p + 12, true) + preload,
                };
                entries.push(entry);
                p += 18 + preload;
                if (entries.length >= MAX_ENTRIES) break scan;
            }
        }
    }
    return { version, entries };
}
