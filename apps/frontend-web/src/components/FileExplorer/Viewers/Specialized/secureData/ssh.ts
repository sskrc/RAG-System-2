import { b64decode, bitLength, table, utf8, type Doc, type Val, FormatError } from './doc';
import { sha256 } from './hash';

// PuTTY private keys (.ppk) and OpenSSH known_hosts. Only the public half of a
// key is read; the private lines of a .ppk are counted and never shown.

const CURVES: Record<string, string> = { nistp256: 'NIST P-256', nistp384: 'NIST P-384', nistp521: 'NIST P-521' };

const fingerprintOf = (blob: Uint8Array): string => {
    let s = '';
    for (const x of sha256(blob)) s += String.fromCharCode(x);
    return `SHA256:${btoa(s).replace(/=+$/, '')}`;
};

/** The key type and size of an SSH public key blob (RFC 4253 wire format). */
const describeBlob = (blob: Uint8Array): { type: string; size: string } => {
    const v = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    let p = 0;
    const str = (): Uint8Array => {
        if (p + 4 > blob.length) throw new FormatError('ssh');
        const n = v.getUint32(p);
        if (p + 4 + n > blob.length) throw new FormatError('ssh');
        p += 4 + n;
        return blob.subarray(p - n, p);
    };
    const type = utf8(str());
    let size = '';
    if (type === 'ssh-rsa') { str(); size = `${bitLength(str())} bits`; }
    else if (type === 'ssh-dss') size = `${bitLength(str())} bits`;
    else if (type.startsWith('ecdsa-sha2-')) { const c = utf8(str()); size = CURVES[c] ?? c; }
    else if (type === 'ssh-ed25519') size = '256 bits';
    else if (type.startsWith('sk-')) size = type.includes('ed25519') ? '256 bits' : 'NIST P-256';
    return { type, size };
};

const fieldMap = (text: string): { fields: Map<string, string>; lines: Map<string, string[]> } => {
    const fields = new Map<string, string>();
    const lines = new Map<string, string[]>();
    const all = text.split(/\r?\n/);
    for (let i = 0; i < all.length; i++) {
        const m = /^([A-Za-z0-9-]+):\s?(.*)$/.exec(all[i]);
        if (!m) continue;
        fields.set(m[1], m[2]);
        if (/-Lines$/.test(m[1])) {
            const n = Math.min(Number(m[2]) || 0, 200);
            lines.set(m[1], all.slice(i + 1, i + 1 + n));
            i += n;
        }
    }
    return { fields, lines };
};

export const parsePpk = (bytes: Uint8Array): Doc => {
    const text = utf8(bytes.subarray(0, Math.min(bytes.length, 200000)));
    const { fields, lines } = fieldMap(text);
    const head = [...fields.keys()].find((k) => k.startsWith('PuTTY-User-Key-File-'));
    if (!head) throw new FormatError('ppk');
    const version = head.slice('PuTTY-User-Key-File-'.length);
    const pubB64 = (lines.get('Public-Lines') ?? []).join('');
    const blob = b64decode(pubB64);
    const info = describeBlob(blob);
    const comment = fields.get('Comment') ?? '';
    const encryption = fields.get('Encryption') ?? 'none';
    const kv: [string, Val][] = [
        ['format', `PuTTY private key v${version}`],
        ['keyType', fields.get(head) ?? info.type],
        ['size', info.size],
        ['comment', comment],
        ['encryption', encryption === 'none' ? { i18n: 'none' } : encryption],
    ];
    const kdf = fields.get('Key-Derivation');
    if (kdf) kv.push(['kdf', `${kdf}, memory ${fields.get('Argon2-Memory') ?? '?'} KiB, passes ${fields.get('Argon2-Passes') ?? '?'}`]);
    kv.push(
        ['fingerprint', fingerprintOf(blob)],
        ['publicKey', `${info.type} ${pubB64} ${comment}`.trim()],
        ['privatePart', { i18n: 'privateHidden', params: { lines: (lines.get('Private-Lines') ?? []).length } }],
    );
    return { title: 'PuTTY key', notes: [], sections: [{ heading: 'overview', kv }] };
};

export const parseKnownHosts = (bytes: Uint8Array): Doc => {
    const rows: string[][] = [];
    let ca = 0;
    let revoked = 0;
    let hashed = 0;
    for (const raw of utf8(bytes.subarray(0, Math.min(bytes.length, 16_000_000))).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split(/\s+/);
        let marker = '';
        if (parts[0].startsWith('@')) {
            marker = parts.shift()!.slice(1);
            if (marker === 'cert-authority') ca++;
            if (marker === 'revoked') revoked++;
        }
        const [hosts, type, b64] = parts;
        if (!hosts || !type || !b64) continue;
        let size = '';
        let fp = '';
        try {
            const blob = b64decode(b64);
            size = describeBlob(blob).size;
            fp = fingerprintOf(blob);
        } catch { /* unreadable key: host and type are still listed */ }
        const isHashed = hosts.startsWith('|1|');
        if (isHashed) hashed++;
        rows.push([isHashed ? '@@hashed' : hosts.split(',').join(', '), type, size, fp, marker]);
    }
    if (rows.length === 0) throw new FormatError('known_hosts');
    return {
        title: 'known_hosts',
        notes: hashed ? [{ i18n: 'hashedHosts', params: { count: hashed } }] : [],
        sections: [
            { heading: 'overview', kv: [['entries', String(rows.length)], ['hashedCount', String(hashed)], ['certAuthorities', String(ca)], ['revoked', String(revoked)]] },
            { heading: 'hosts', table: table(['host', 'keyType', 'size', 'fingerprint', 'marker'], rows) },
        ],
    };
};
