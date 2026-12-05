import { unzlibSync, inflateSync } from 'fflate';
import { fmtDate, hex, table, utf8, type Doc, type Section, type Val, FormatError } from './doc';
import { sha1, sha256 } from './hash';
import { PREVIEW_SNIFF_BYTES } from '../../../utils/previewText';

// OpenPGP (.gpg .pgp .asc) and GnuPG keyboxes (.kbx): the packets are decoded
// and listed (keys, user IDs, signatures, recipients of an encrypted message).
// Nothing is decrypted or verified, and a secret key packet is listed as its
// public half only.

const PUB_ALGOS: Record<number, string> = {
    1: 'RSA', 2: 'RSA (encrypt only)', 3: 'RSA (sign only)', 16: 'Elgamal', 17: 'DSA', 18: 'ECDH',
    19: 'ECDSA', 22: 'EdDSA', 25: 'X25519', 26: 'X448', 27: 'Ed25519', 28: 'Ed448',
};
const HASHES: Record<number, string> = {
    1: 'MD5', 2: 'SHA-1', 3: 'RIPEMD-160', 8: 'SHA-256', 9: 'SHA-384', 10: 'SHA-512', 11: 'SHA-224',
    12: 'SHA3-256', 14: 'SHA3-512',
};
const SYM_ALGOS: Record<number, string> = {
    0: 'plaintext', 1: 'IDEA', 2: '3DES', 3: 'CAST5', 4: 'Blowfish', 7: 'AES-128', 8: 'AES-192', 9: 'AES-256',
    10: 'Twofish', 11: 'Camellia-128', 12: 'Camellia-192', 13: 'Camellia-256',
};
const SIG_TYPES: Record<number, string> = {
    0x00: 'binary document', 0x01: 'text document', 0x02: 'standalone', 0x10: 'certification', 0x11: 'persona certification',
    0x12: 'casual certification', 0x13: 'positive certification', 0x18: 'subkey binding', 0x19: 'primary key binding',
    0x1f: 'direct key', 0x20: 'key revocation', 0x28: 'subkey revocation', 0x30: 'certification revocation',
    0x40: 'timestamp', 0x50: 'third-party confirmation',
};
const CURVES: Record<string, string> = {
    '2a8648ce3d030107': 'NIST P-256', '2b81040022': 'NIST P-384', '2b81040023': 'NIST P-521',
    '2b8104000a': 'secp256k1', '2b06010401da470f01': 'Ed25519', '2b060104019755010501': 'Curve25519',
    '2b2403030208010107': 'brainpoolP256r1', '2b240303020801010b': 'brainpoolP384r1', '2b240303020801010d': 'brainpoolP512r1',
};
const TAG_NAMES: Record<number, string> = {
    1: 'PKESK', 2: 'Signature', 3: 'SKESK', 4: 'One-pass signature', 5: 'Secret key', 6: 'Public key',
    7: 'Secret subkey', 8: 'Compressed data', 9: 'Encrypted data', 10: 'Marker', 11: 'Literal data', 12: 'Trust',
    13: 'User ID', 14: 'Public subkey', 17: 'User attribute', 18: 'Encrypted data (MDC)', 19: 'MDC', 20: 'AEAD encrypted data',
};
const MAX_PACKETS = 20000;

/** Whether the head of a file is an ASCII-armoured PGP block (shared extension `.asc`). */
export const looksLikePgpArmor = (head: Uint8Array): boolean => {
    const text = utf8(head.subarray(0, Math.min(head.length, PREVIEW_SNIFF_BYTES)));
    return /^\s*-----BEGIN PGP /.test(text.replace(/^\uFEFF/, ''));
};

interface Packet { tag: number; body: Uint8Array; length: number; truncated: boolean }

const concat = (parts: Uint8Array[]): Uint8Array => {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
};

const readPackets = (b: Uint8Array): Packet[] => {
    const out: Packet[] = [];
    let p = 0;
    while (p < b.length && out.length < MAX_PACKETS) {
        const h = b[p++];
        if ((h & 0x80) === 0) throw new FormatError('pgp');
        let tag: number;
        const chunks: Uint8Array[] = [];
        let truncated = false;
        const take = (n: number): void => {
            const end = Math.min(b.length, p + n);
            if (end - p < n) truncated = true;
            chunks.push(b.subarray(p, end));
            p = end;
        };
        if (h & 0x40) {
            tag = h & 0x3f;
            for (;;) {
                if (p >= b.length) { truncated = true; break; }
                const o = b[p++];
                if (o < 192) { take(o); break; }
                if (o < 224) { take(((o - 192) << 8) + (b[p++] ?? 0) + 192); break; }
                if (o === 255) {
                    if (p + 4 > b.length) throw new FormatError('pgp');
                    const len = new DataView(b.buffer, b.byteOffset + p, 4).getUint32(0);
                    p += 4;
                    take(len);
                    break;
                }
                take(1 << (o & 0x1f));
                if (truncated) break;
            }
        } else {
            tag = (h >> 2) & 0xf;
            const lt = h & 3;
            if (lt === 3) take(b.length - p);
            else {
                const n = lt === 0 ? 1 : lt === 1 ? 2 : 4;
                if (p + n > b.length) throw new FormatError('pgp');
                let len = 0;
                for (let i = 0; i < n; i++) len = len * 256 + b[p + i];
                p += n;
                take(len);
            }
        }
        const body = concat(chunks);
        out.push({ tag, body, length: body.length, truncated });
        if (truncated) break;
    }
    if (out.length === 0) throw new FormatError('pgp');
    return out;
};

// ---- key packets ---------------------------------------------------------------

interface KeyInfo {
    secret: boolean;
    sub: boolean;
    version: number;
    created: number;
    algo: number;
    size: string;
    fingerprint: string;
    keyId: string;
    expireSecs: number;
}

const u32 = (b: Uint8Array, o: number): number => new DataView(b.buffer, b.byteOffset + o, 4).getUint32(0);

/** Public key material up to its end: the algorithm's size or curve and the length of the public part. */
const readMaterial = (b: Uint8Array, start: number, algo: number): { size: string; end: number } => {
    let p = start;
    const mpi = (): number => {
        const bits = (b[p] << 8) | b[p + 1];
        p += 2 + ((bits + 7) >> 3);
        return bits;
    };
    let size = '';
    if (algo === 1 || algo === 2 || algo === 3) {
        size = `${mpi()} bits`;
        mpi();
    } else if (algo === 17) {
        size = `${mpi()} bits`;
        mpi(); mpi(); mpi();
    } else if (algo === 16 || algo === 20) {
        size = `${mpi()} bits`;
        mpi(); mpi();
    } else if (algo === 18 || algo === 19 || algo === 22) {
        const n = b[p++];
        size = CURVES[hex(b.subarray(p, p + n))] ?? `OID ${hex(b.subarray(p, p + n))}`;
        p += n;
        mpi();
        if (algo === 18) p += 1 + b[p];
    }
    return { size, end: p };
};

const readKey = (packet: Packet): KeyInfo => {
    const b = packet.body;
    const version = b[0];
    const secret = packet.tag === 5 || packet.tag === 7;
    const sub = packet.tag === 7 || packet.tag === 14;
    let created: number;
    let algo: number;
    let size = '';
    let pubLen: number;
    if (version === 4) {
        created = u32(b, 1);
        algo = b[5];
        const m = readMaterial(b, 6, algo);
        size = m.size;
        pubLen = m.end;
    } else if (version === 5 || version === 6) {
        created = u32(b, 1);
        algo = b[5];
        pubLen = 10 + u32(b, 6);
        if (algo === 25 || algo === 27) size = algo === 27 ? 'Ed25519' : 'X25519';
        else if (algo === 26 || algo === 28) size = algo === 28 ? 'Ed448' : 'X448';
        else size = readMaterial(b, 10, algo).size;
    } else if (version === 2 || version === 3) {
        created = u32(b, 1);
        algo = b[7];
        const m = readMaterial(b, 8, algo);
        size = m.size;
        pubLen = m.end;
    } else {
        throw new FormatError('pgp');
    }
    pubLen = Math.min(pubLen, b.length);
    let fingerprint = '';
    let keyId = '';
    if (version === 4) {
        const buf = new Uint8Array(3 + pubLen);
        buf[0] = 0x99; buf[1] = pubLen >> 8; buf[2] = pubLen & 0xff;
        buf.set(b.subarray(0, pubLen), 3);
        const fp = sha1(buf);
        fingerprint = hex(fp).toUpperCase();
        keyId = hex(fp.subarray(12)).toUpperCase();
    } else if (version === 5 || version === 6) {
        const buf = new Uint8Array(5 + pubLen);
        buf[0] = version === 6 ? 0x9b : 0x9a;
        new DataView(buf.buffer).setUint32(1, pubLen);
        buf.set(b.subarray(0, pubLen), 5);
        const fp = sha256(buf);
        fingerprint = hex(fp).toUpperCase();
        keyId = hex(fp.subarray(0, 8)).toUpperCase();
    }
    return { secret, sub, version, created: created * 1000, algo, size, fingerprint, keyId, expireSecs: 0 };
};

// ---- signature packets ---------------------------------------------------------

interface SigInfo {
    type: number;
    pubAlgo: number;
    hash: number;
    created: number;
    issuer: string;
    keyExpire: number;
    sigExpire: number;
}

const readSubpackets = (b: Uint8Array, info: SigInfo): void => {
    let p = 0;
    while (p < b.length) {
        let len = b[p++];
        if (len >= 192 && len < 255) len = ((len - 192) << 8) + b[p++] + 192;
        else if (len === 255) { len = u32(b, p); p += 4; }
        if (len === 0 || p + len > b.length) return;
        const type = b[p] & 0x7f;
        const data = b.subarray(p + 1, p + len);
        if (type === 2 && data.length >= 4) info.created = u32(data, 0) * 1000;
        else if (type === 3 && data.length >= 4) info.sigExpire = u32(data, 0);
        else if (type === 9 && data.length >= 4) info.keyExpire = u32(data, 0);
        else if (type === 16 && data.length === 8) info.issuer = hex(data).toUpperCase();
        else if (type === 33 && data.length >= 21 && !info.issuer) {
            const fp = data.subarray(1);
            info.issuer = hex(data[0] === 4 ? fp.subarray(12) : fp.subarray(0, 8)).toUpperCase();
        }
        p += len;
    }
};

const readSignature = (b: Uint8Array): SigInfo => {
    const info: SigInfo = { type: 0, pubAlgo: 0, hash: 0, created: 0, issuer: '', keyExpire: 0, sigExpire: 0 };
    const version = b[0];
    if (version === 3) {
        info.type = b[2];
        info.created = u32(b, 3) * 1000;
        info.issuer = hex(b.subarray(7, 15)).toUpperCase();
        info.pubAlgo = b[15];
        info.hash = b[16];
    } else if (version >= 4) {
        info.type = b[1];
        info.pubAlgo = b[2];
        info.hash = b[3];
        let p = 4;
        const wide = version === 6;
        for (let area = 0; area < 2; area++) {
            const len = wide ? u32(b, p) : (b[p] << 8) | b[p + 1];
            p += wide ? 4 : 2;
            readSubpackets(b.subarray(p, p + len), info);
            p += len;
        }
    } else {
        throw new FormatError('pgp');
    }
    return info;
};

// ---- the document --------------------------------------------------------------

const algoName = (a: number): string => PUB_ALGOS[a] ?? `#${a}`;
const hashName = (a: number): string => HASHES[a] ?? `#${a}`;

const expiryText = (k: KeyInfo): string =>
    k.expireSecs > 0 ? fmtDate(k.created + k.expireSecs * 1000) : '-';

const keyKv = (k: KeyInfo): [string, Val][] => [
    ['algorithm', k.size ? `${algoName(k.algo)} ${k.size}` : algoName(k.algo)],
    ['created', fmtDate(k.created)],
    ['expires', expiryText(k)],
    ['fingerprint', k.fingerprint.match(/.{1,4}/g)?.join(' ') ?? ''],
    ['keyId', k.keyId],
    ['version', String(k.version)],
];

interface Group { key: KeyInfo; userIds: string[]; subkeys: KeyInfo[] }

const dearmor = (text: string): Uint8Array => {
    const parts: Uint8Array[] = [];
    const re = /-----BEGIN PGP (?!SIGNED)[A-Z ]+-----\r?\n([\s\S]*?)-----END PGP [A-Z ]+-----/g;
    for (const m of text.matchAll(re)) {
        const lines = m[1].split(/\r?\n/);
        let i = 0;
        while (i < lines.length && lines[i].trim() !== '' && /^[A-Za-z-]+:/.test(lines[i])) i++;
        const body = lines.slice(i).filter((l) => !l.startsWith('=')).join('').replace(/\s+/g, '');
        const bin = atob(body.replace(/=+$/, ''));
        const out = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) out[j] = bin.charCodeAt(j);
        parts.push(out);
    }
    if (parts.length === 0) throw new FormatError('pgp');
    return concat(parts);
};

/** The OpenPGP key blocks inside a GnuPG keybox file. */
const keyboxBlocks = (b: Uint8Array): { blocks: Uint8Array; x509: number } => {
    const out: Uint8Array[] = [];
    let x509 = 0;
    let p = 0;
    while (p + 16 <= b.length) {
        const len = u32(b, p);
        if (len < 16 || p + len > b.length) break;
        const type = b[p + 4];
        if (type === 2) {
            const off = u32(b, p + 8);
            const klen = u32(b, p + 12);
            if (off + klen <= len) out.push(b.subarray(p + off, p + off + klen));
        } else if (type === 3) x509++;
        p += len;
    }
    if (out.length === 0 && x509 === 0) throw new FormatError('kbx');
    return { blocks: out.length ? concat(out) : new Uint8Array(0), x509 };
};

const unpack = (packets: Packet[], depth: number, into: Packet[]): void => {
    for (const pk of packets) {
        into.push(pk);
        if (pk.tag === 8 && depth < 2 && pk.body.length > 1) {
            try {
                const alg = pk.body[0];
                const data = alg === 0 ? pk.body.subarray(1) : alg === 1 ? inflateSync(pk.body.subarray(1)) : alg === 2 ? unzlibSync(pk.body.subarray(1)) : null;
                if (data) unpack(readPackets(data), depth + 1, into);
            } catch { /* a compressed body that does not open stays one packet */ }
        }
    }
};

export const parsePgp = (bytes: Uint8Array, filename: string): Doc => {
    const lower = filename.toLowerCase();
    const notes: Val[] = [{ i18n: 'pgpNotDecrypted' }];
    let binary = bytes;
    let armored = false;
    if (lower.endsWith('.kbx')) {
        const kb = keyboxBlocks(bytes);
        binary = kb.blocks;
        if (kb.x509) notes.push({ i18n: 'kbxX509', params: { count: kb.x509 } });
    } else if (bytes[0] !== undefined && (bytes[0] & 0x80) === 0) {
        const armor = utf8(bytes);
        binary = dearmor(armor);
        armored = true;
        if (armor.includes('-----BEGIN PGP SIGNED MESSAGE-----')) notes.push({ i18n: 'pgpClearsigned' });
    }
    const all: Packet[] = [];
    unpack(readPackets(binary), 0, all);
    if (all.some((p) => p.truncated)) notes.push({ i18n: 'truncatedFile' });

    const groups: Group[] = [];
    let current: Group | null = null;
    let lastKey: KeyInfo | null = null;
    let afterUid = false;
    const sigRows: string[][] = [];
    const recipients: string[][] = [];
    const messageKv: [string, Val][] = [];
    let skesk = 0;
    for (const pk of all) {
        try {
            if (pk.tag === 6 || pk.tag === 5) {
                const k = readKey(pk);
                current = { key: k, userIds: [], subkeys: [] };
                groups.push(current);
                lastKey = k;
                afterUid = false;
            } else if (pk.tag === 14 || pk.tag === 7) {
                const k = readKey(pk);
                if (current) current.subkeys.push(k);
                else groups.push({ key: k, userIds: [], subkeys: [] });
                lastKey = k;
                afterUid = false;
            } else if (pk.tag === 13) {
                current?.userIds.push(utf8(pk.body));
                afterUid = true;
            } else if (pk.tag === 17) {
                afterUid = true;
            } else if (pk.tag === 2) {
                const s = readSignature(pk.body);
                const target = afterUid && current ? current.key : lastKey;
                if (s.keyExpire > 0 && target && (s.type === 0x13 || s.type === 0x10 || s.type === 0x11 || s.type === 0x12 || s.type === 0x18 || s.type === 0x1f)) {
                    target.expireSecs = s.keyExpire;
                }
                sigRows.push([
                    SIG_TYPES[s.type] ?? `0x${s.type.toString(16)}`,
                    `${algoName(s.pubAlgo)} / ${hashName(s.hash)}`,
                    s.created ? fmtDate(s.created) : '-',
                    s.sigExpire ? `${Math.round(s.sigExpire / 86400)} d` : '-',
                    s.issuer,
                ]);
            } else if (pk.tag === 1) {
                const v = pk.body[0];
                if (v === 3) {
                    const id = hex(pk.body.subarray(1, 9)).toUpperCase();
                    recipients.push([/^0+$/.test(id) ? '(anonymous)' : id, algoName(pk.body[9])]);
                } else if (v === 6) {
                    const n = pk.body[1];
                    recipients.push([n ? hex(pk.body.subarray(3, 2 + n)).toUpperCase() : '(anonymous)', algoName(pk.body[2 + n])]);
                } else recipients.push(['?', '']);
            } else if (pk.tag === 3) {
                skesk++;
                messageKv.push(['passphraseRecipient', SYM_ALGOS[pk.body[1]] ?? '']);
            } else if (pk.tag === 9 || pk.tag === 18 || pk.tag === 20) {
                messageKv.push(['encryptedData', `${TAG_NAMES[pk.tag]}, ${pk.length} B`]);
            } else if (pk.tag === 11) {
                const nameLen = pk.body[1];
                const name = utf8(pk.body.subarray(2, 2 + nameLen));
                messageKv.push(['literalData', `${name || '-'}, ${Math.max(0, pk.length - 6 - nameLen)} B`]);
            } else if (pk.tag === 4) {
                messageKv.push(['signedMessage', `${hashName(pk.body[2])} / ${algoName(pk.body[3])}`]);
            }
        } catch { /* a packet that does not decode is skipped; the rest still lists */ }
    }

    const sections: Section[] = [{
        heading: 'overview',
        kv: [
            ['format', lower.endsWith('.kbx') ? 'GnuPG keybox' : 'OpenPGP'],
            ['armored', armored ? { i18n: 'yes' } : { i18n: 'no' }],
            ['packets', String(all.length)],
        ],
    }];
    groups.forEach((g, i) => {
        const kv: [string, Val][] = [
            ['type', { i18n: g.key.secret ? 'secretKey' : 'publicKey' }],
            ...g.userIds.map((u): [string, Val] => ['userId', u]),
            ...keyKv(g.key),
        ];
        sections.push({ heading: groups.length > 1 ? `key #${i + 1}` : 'key', kv });
        if (g.subkeys.length) {
            sections.push({
                heading: groups.length > 1 ? `subkeys #${i + 1}` : 'subkeys',
                table: table(
                    ['type', 'algorithm', 'created', 'expires', 'keyId'],
                    g.subkeys.map((k) => [k.secret ? 'secret' : 'public', k.size ? `${algoName(k.algo)} ${k.size}` : algoName(k.algo), fmtDate(k.created), expiryText(k), k.keyId]),
                ),
            });
        }
    });
    if (recipients.length) sections.push({ heading: 'recipients', table: table(['keyId', 'algorithm'], recipients) });
    if (messageKv.length || skesk) sections.push({ heading: 'message', kv: messageKv });
    if (sigRows.length) sections.push({ heading: 'signatures', table: table(['type', 'algorithm', 'created', 'sigExpires', 'issuer'], sigRows) });
    return { title: 'OpenPGP', notes, sections };
};
