import { unzipSync } from 'fflate';
import { hex, table, utf8, type Doc, type Section, type Val, FormatError } from './doc';

// KeePass databases (.kdbx .kdb): the unencrypted header only (version,
// cipher, key-derivation and its cost). Nothing is decrypted. A 1Password
// export (.1pux) is a zip of JSON whose contents are secrets, so only the
// vault names and the number of items in each are read out.

const CIPHERS: Record<string, string> = {
    '31c1f2e6bf714350be5805216afc5aff': 'AES-256',
    'd6038a2b8b6f4cb5a524339a31dbb59a': 'ChaCha20',
    'ad68f29f576f4bb9a36ad47af965346c': 'Twofish',
};
const KDFS: Record<string, string> = {
    'c9d9f39a628a4460bf740d08c18a4fea': 'AES-KDF',
    'ef636ddf8c29444b91f7a9a403e30a0c': 'Argon2d',
    '9e298b1956db4773b23dfc3ec6f0a1e6': 'Argon2id',
};

/** The VariantDictionary of KDBX 4 (RFC-less, from the KeePass source): name to number or bytes. */
const readVariants = (b: Uint8Array): Map<string, bigint | Uint8Array> => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const out = new Map<string, bigint | Uint8Array>();
    let p = 2;
    while (p < b.length) {
        const type = b[p++];
        if (type === 0) break;
        const nameLen = v.getUint32(p, true); p += 4;
        const name = utf8(b.subarray(p, p + nameLen)); p += nameLen;
        const len = v.getUint32(p, true); p += 4;
        const data = b.subarray(p, p + len); p += len;
        if (type === 0x04) out.set(name, BigInt(v.getUint32(data.byteOffset - b.byteOffset, true)));
        else if (type === 0x05) out.set(name, v.getBigUint64(data.byteOffset - b.byteOffset, true));
        else out.set(name, data);
    }
    return out;
};

const parseKdbx = (b: Uint8Array): Doc => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 12) throw new FormatError('kdbx');
    const major = v.getUint16(10, true);
    const minor = v.getUint16(8, true);
    const kv: [string, Val][] = [['format', 'KeePass KDBX'], ['version', `${major}.${minor}`]];
    let p = 12;
    while (p + 3 <= b.length) {
        const id = b[p++];
        const size = major >= 4 ? v.getUint32(p, true) : v.getUint16(p, true);
        p += major >= 4 ? 4 : 2;
        if (p + size > b.length) break;
        const data = b.subarray(p, p + size);
        p += size;
        if (id === 0) break;
        if (id === 2) kv.push(['cipher', CIPHERS[hex(data)] ?? hex(data)]);
        else if (id === 3 && size === 4) kv.push(['compression', new DataView(data.buffer, data.byteOffset, 4).getUint32(0, true) === 1 ? 'gzip' : { i18n: 'none' }]);
        else if (id === 6 && size === 8) kv.push(['kdf', `AES-KDF, ${new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0, true)} rounds`]);
        else if (id === 11) {
            const dict = readVariants(data);
            const uuid = dict.get('$UUID');
            const name = uuid instanceof Uint8Array ? (KDFS[hex(uuid)] ?? hex(uuid)) : '?';
            const parts: string[] = [name];
            const num = (k: string): string => String(dict.get(k) ?? '?');
            if (name === 'AES-KDF') parts.push(`${num('R')} rounds`);
            else {
                const mem = dict.get('M');
                parts.push(`memory ${typeof mem === 'bigint' ? Number(mem / 1048576n) : '?'} MiB`, `iterations ${num('I')}`, `parallelism ${num('P')}`);
            }
            kv.push(['kdf', parts.join(', ')]);
        }
    }
    return { title: 'KeePass', notes: [{ i18n: 'keepassNotDecrypted' }], sections: [{ heading: 'overview', kv }] };
};

const parseKdb = (b: Uint8Array): Doc => {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 124) throw new FormatError('kdb');
    const flags = v.getUint32(8, true);
    return {
        title: 'KeePass 1.x',
        notes: [{ i18n: 'keepassNotDecrypted' }],
        sections: [{
            heading: 'overview',
            kv: [
                ['format', 'KeePass KDB'],
                ['cipher', flags & 2 ? 'AES (Rijndael)' : flags & 8 ? 'Twofish' : '?'],
                ['groups', String(v.getUint32(48, true))],
                ['entries', String(v.getUint32(52, true))],
                ['kdf', `AES-KDF, ${v.getUint32(120, true)} rounds`],
            ],
        }],
    };
};

const parse1pux = (b: Uint8Array): Doc => {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(b, { filter: (f) => f.name === 'export.data' && f.originalSize < 200_000_000 });
    } catch {
        throw new FormatError('1pux');
    }
    const data = files['export.data'];
    if (!data) throw new FormatError('1pux');
    const json = JSON.parse(utf8(data)) as { accounts?: { vaults?: { attrs?: { name?: string }; items?: unknown[] }[] }[] };
    const rows: string[][] = [];
    for (const account of json.accounts ?? []) {
        for (const vault of account.vaults ?? []) rows.push([vault.attrs?.name ?? '', String(vault.items?.length ?? 0)]);
    }
    const sections: Section[] = [{ heading: 'vaults', table: table(['vault', 'items'], rows) }];
    return { title: '1Password export', notes: [{ i18n: 'itemsHidden' }], sections };
};

export const parseKeepass = (bytes: Uint8Array, filename: string): Doc => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.1pux')) return parse1pux(bytes);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12 || v.getUint32(0, true) !== 0x9aa2d903) throw new FormatError('kdbx');
    const sig2 = v.getUint32(4, true);
    if (sig2 === 0xb54bfb67) return parseKdbx(bytes);
    if (sig2 === 0xb54bfb65) return parseKdb(bytes);
    throw new FormatError('kdbx');
};
