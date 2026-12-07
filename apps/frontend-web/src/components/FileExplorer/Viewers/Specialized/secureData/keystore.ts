import { bitLength, fmtDate, hex, table, utf8, type Doc, type Section, type Val, FormatError } from './doc';
import { decryptLegacyPbe, isLegacyPbe } from './pbeLegacy';
import { algName, asn1js, certSection, dnText, parseAsn1, parseCertificate, pkijs } from './pki';

// Key stores: PKCS#12 (.pfx .p12), Java KeyStore (.jks, JCEKS) and Bouncy
// Castle (.bks). Certificates are shown in full; a private key only as its
// type and size, never its bytes. The password lives in this call and is not
// kept: PKCS#12 decryption runs in the browser (PBES2 through WebCrypto; the
// legacy PBE-SHA1-3DES/RC2/RC4 of old OpenSSL and Windows exports through the
// self-contained ciphers of pbeLegacy.ts, which need no secure context).

const OID_DATA = '1.2.840.113549.1.7.1';
const OID_ENCRYPTED_DATA = '1.2.840.113549.1.7.6';
const BAG_NAMES: Record<string, string> = {
    '1.2.840.113549.1.12.10.1.1': 'keyBag',
    '1.2.840.113549.1.12.10.1.2': 'shroudedKeyBag',
    '1.2.840.113549.1.12.10.1.3': 'certBag',
    '1.2.840.113549.1.12.10.1.4': 'crlBag',
    '1.2.840.113549.1.12.10.1.5': 'secretBag',
    '1.2.840.113549.1.12.10.1.6': 'safeContentsBag',
};
const MAX_CERT_SECTIONS = 40;
const MAX_ENTRIES = 5000;

export type KeystoreKind = 'pkcs12' | 'jks' | 'jceks' | 'bks';

const detectKeystore = (b: Uint8Array): KeystoreKind | null => {
    if (b.length < 8) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const magic = v.getUint32(0);
    if (magic === 0xfeedfeed) return 'jks';
    if (magic === 0xcececece) return 'jceks';
    if (b[0] === 0x30) return 'pkcs12';
    if (magic === 1 || magic === 2) return 'bks';
    return null;
};

const wrapCertificates = (certs: { heading: string; der: Uint8Array }[]): Section[] => {
    const out = certs.slice(0, MAX_CERT_SECTIONS).map((c) => certSection(c.heading, c.der));
    if (certs.length > MAX_CERT_SECTIONS) {
        out.push({ heading: 'moreCertificates', note: { i18n: 'moreCertificates', params: { count: certs.length - MAX_CERT_SECTIONS } } });
    }
    return out;
};

const subjectOf = (der: Uint8Array): string => {
    try { return dnText(parseCertificate(der).subject); } catch { return ''; }
};

// ---- JKS / JCEKS / BKS: a byte stream of big-endian fields ------------------

class Reader {
    private readonly v: DataView;
    pos = 0;
    constructor(private readonly b: Uint8Array) {
        this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    }
    private need(n: number): void {
        if (n < 0 || this.pos + n > this.b.length) throw new FormatError('truncated');
    }
    u8(): number { this.need(1); return this.b[this.pos++]; }
    u16(): number { this.need(2); const x = this.v.getUint16(this.pos); this.pos += 2; return x; }
    u32(): number { this.need(4); const x = this.v.getUint32(this.pos); this.pos += 4; return x; }
    u64(): number { const hi = this.u32(); const lo = this.u32(); return hi * 0x100000000 + lo; }
    bytes(n: number): Uint8Array { this.need(n); const x = this.b.subarray(this.pos, this.pos + n); this.pos += n; return x; }
    utf(): string { return utf8(this.bytes(this.u16())); }
}

interface StoreEntry {
    alias: string;
    kind: 'key' | 'cert' | 'secret';
    date: number;
    detail: string;
    chain: Uint8Array[];
}

const oidOfEncryptedKey = (der: Uint8Array): string => {
    try {
        const seq = parseAsn1(der) as asn1js.Sequence;
        const alg = seq.valueBlock.value[0] as asn1js.Sequence;
        return algName((alg.valueBlock.value[0] as asn1js.ObjectIdentifier).valueBlock.toString());
    } catch {
        return '';
    }
};

const storeDoc = (title: string, version: number, entries: StoreEntry[], notes: Val[]): Doc => {
    const certs: { heading: string; der: Uint8Array }[] = [];
    entries.forEach((e) => e.chain.forEach((der, i) => {
        certs.push({ heading: e.chain.length > 1 ? `${e.alias} #${i + 1}` : e.alias, der });
    }));
    const rows = entries.map((e) => [
        e.alias,
        e.kind,
        fmtDate(e.date),
        e.detail || (e.chain[0] ? subjectOf(e.chain[0]) : ''),
    ]);
    return {
        title,
        notes,
        sections: [
            { heading: 'overview', kv: [['format', title], ['version', String(version)], ['entries', String(entries.length)]] },
            { heading: 'entries', table: table(['alias', 'type', 'date', 'detail'], rows) },
            ...wrapCertificates(certs),
        ],
    };
};

const readCert = (r: Reader): Uint8Array => {
    r.utf();
    return r.bytes(r.u32());
};

const parseJks = (b: Uint8Array, jceks: boolean): Doc => {
    const r = new Reader(b);
    r.u32();
    const version = r.u32();
    const count = Math.min(r.u32(), MAX_ENTRIES);
    const entries: StoreEntry[] = [];
    const notes: Val[] = [{ i18n: 'keystoreNoPassword' }];
    for (let i = 0; i < count; i++) {
        try {
            const tag = r.u32();
            const alias = r.utf();
            const date = r.u64();
            if (tag === 1) {
                const key = r.bytes(r.u32());
                const n = Math.min(r.u32(), 64);
                const chain: Uint8Array[] = [];
                for (let c = 0; c < n; c++) chain.push(readCert(r));
                entries.push({ alias, kind: 'key', date, detail: `${oidOfEncryptedKey(key)} (${key.length} B)`, chain });
            } else if (tag === 2) {
                entries.push({ alias, kind: 'cert', date, detail: '', chain: [readCert(r)] });
            } else {
                entries.push({ alias, kind: 'secret', date, detail: '', chain: [] });
                notes.push({ i18n: 'keystoreSecretStop' });
                break;
            }
        } catch {
            notes.push({ i18n: 'truncatedFile' });
            break;
        }
    }
    return storeDoc(jceks ? 'JCEKS' : 'JKS', version, entries, notes);
};

const parseBks = (b: Uint8Array): Doc => {
    const r = new Reader(b);
    const version = r.u32();
    r.bytes(r.u32());
    r.u32();
    const entries: StoreEntry[] = [];
    const notes: Val[] = [{ i18n: 'keystoreNoPassword' }];
    try {
        for (let guard = 0; guard < MAX_ENTRIES; guard++) {
            const type = r.u8();
            if (type === 0) break;
            const alias = r.utf();
            const date = r.u64();
            const n = Math.min(r.u32(), 64);
            const chain: Uint8Array[] = [];
            for (let c = 0; c < n; c++) chain.push(readCert(r));
            if (type === 1) {
                entries.push({ alias, kind: 'cert', date, detail: '', chain: [readCert(r)] });
            } else if (type === 2) {
                const keyType = r.u8();
                const format = r.utf();
                const algorithm = r.utf();
                const len = r.u32();
                r.bytes(len);
                entries.push({ alias, kind: 'key', date, detail: `${algorithm} ${format} (${['private', 'public', 'secret'][keyType] ?? keyType})`, chain });
            } else {
                r.bytes(r.u32());
                entries.push({ alias, kind: 'secret', date, detail: '', chain });
            }
        }
    } catch {
        notes.push({ i18n: 'truncatedFile' });
    }
    return storeDoc('BKS', version, entries, notes);
};

// ---- PKCS#12 -----------------------------------------------------------------

const attrOf = (bag: pkijs.SafeBag, oid: string): asn1js.BaseBlock | null => {
    const a = bag.bagAttributes?.find((x) => x.type === oid);
    return (a?.values[0] as asn1js.BaseBlock | undefined) ?? null;
};

const privateKeyText = (pki: pkijs.PrivateKeyInfo): string => {
    const oid = pki.privateKeyAlgorithm.algorithmId;
    try {
        if (oid === '1.2.840.113549.1.1.1') {
            const key = pki.parsedKey as pkijs.RSAPrivateKey | undefined;
            if (key) return `RSA ${bitLength(new Uint8Array(key.modulus.valueBlock.valueHexView))}`;
        }
        if (oid === '1.2.840.10045.2.1') {
            const p = pki.privateKeyAlgorithm.algorithmParams as asn1js.ObjectIdentifier | undefined;
            const curve = p?.valueBlock?.toString();
            const names: Record<string, string> = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521' };
            return `EC ${curve ? (names[curve] ?? curve) : ''}`.trim();
        }
    } catch { /* bare name below */ }
    return algName(oid);
};

const canDecrypt = (): boolean => typeof crypto !== 'undefined' && Boolean(crypto.subtle);

const passwordBytes = (password: string): ArrayBuffer => {
    const u = new TextEncoder().encode(password);
    return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
};

/** Salt and iteration count of a legacy PBE `pkcs-12PbeParams` (SEQUENCE { salt, iterations }). */
const legacyParams = (p: unknown): { salt: Uint8Array; iterations: number } | null => {
    try {
        const seq = p as asn1js.Sequence;
        const salt = seq.valueBlock.value[0] as asn1js.OctetString;
        const it = seq.valueBlock.value[1] as asn1js.Integer;
        return { salt: new Uint8Array(salt.getValue()), iterations: it.valueBlock.valueDec };
    } catch {
        return null;
    }
};

/** The bytes of an encrypted-content element, which is primitive or (in BER) a list of pieces. */
const contentBytes = (el: asn1js.BaseBlock): ArrayBuffer => {
    const block = el.valueBlock as unknown as { valueHexView?: Uint8Array; value?: asn1js.BaseBlock[] };
    if (el.idBlock.isConstructed && Array.isArray(block.value)) {
        const parts = block.value.map((p) => new Uint8Array(contentBytes(p)));
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out.buffer;
    }
    const v = block.valueHexView ?? new Uint8Array(0);
    return v.slice().buffer;
};

/** Decrypt with a legacy PBE; `accept` says whether the plaintext parses as what it should be. */
const legacyDecrypt = (alg: pkijs.AlgorithmIdentifier, data: ArrayBuffer, password: string, accept: (plain: Uint8Array) => boolean): Uint8Array | null => {
    const params = legacyParams(alg.algorithmParams);
    if (!params) return null;
    return decryptLegacyPbe(alg.algorithmId, params.salt, params.iterations, new Uint8Array(data), password, accept);
};

const parsesAs = (parse: (b: Uint8Array) => unknown) => (plain: Uint8Array): boolean => {
    try { parse(plain); return true; } catch { return false; }
};
const asSafeContents = (plain: Uint8Array): pkijs.SafeContents => {
    const sc = new pkijs.SafeContents({ schema: parseAsn1(plain) });
    if (sc.safeBags.length === 0 && plain.length > 4) throw new Error('empty');
    return sc;
};
const asPrivateKeyInfo = (plain: Uint8Array): pkijs.PrivateKeyInfo => {
    const pki = pkijs.PrivateKeyInfo.fromBER(plain.slice());
    if (!pki.privateKeyAlgorithm.algorithmId) throw new Error('not a key');
    return pki;
};

const parsePkcs12 = async (b: Uint8Array, password: string | null): Promise<Doc> => {
    let pfx: pkijs.PFX;
    try {
        pfx = new pkijs.PFX({ schema: parseAsn1(b) });
    } catch {
        throw new FormatError('pkcs12');
    }
    const notes: Val[] = [];
    const kv: [string, Val][] = [['format', 'PKCS#12'], ['version', String(pfx.version)]];
    if (pfx.macData) {
        kv.push(['mac', `${algName(pfx.macData.mac.digestAlgorithm.algorithmId)}, ${pfx.macData.iterations ?? 1} iterations`]);
    }
    if (pfx.authSafe.contentType !== OID_DATA) {
        notes.push({ i18n: 'pkcs12PublicKeyMode' });
        return { title: 'PKCS#12', notes, sections: [{ heading: 'overview', kv }] };
    }
    const content = (pfx.authSafe.content as asn1js.OctetString).getValue();
    const safes = new pkijs.AuthenticatedSafe({ schema: parseAsn1(new Uint8Array(content)) }).safeContents;
    const bagRows: string[][] = [];
    const certs: { heading: string; der: Uint8Array }[] = [];
    let locked = false;
    let encryptedSafes = 0;

    const describeBag = async (bag: pkijs.SafeBag): Promise<void> => {
        const type = BAG_NAMES[bag.bagId] ?? bag.bagId;
        const nameAttr = attrOf(bag, '1.2.840.113549.1.9.20') as asn1js.BmpString | null;
        const friendly = nameAttr ? String(nameAttr.valueBlock.value) : '';
        const idAttr = attrOf(bag, '1.2.840.113549.1.9.21') as asn1js.OctetString | null;
        const localKeyId = idAttr ? hex(new Uint8Array(idAttr.valueBlock.valueHexView)) : '';
        let detail = '';
        if (bag.bagId === '1.2.840.113549.1.12.10.1.3') {
            const der = new Uint8Array(((bag.bagValue as pkijs.CertBag).certValue as asn1js.OctetString).valueBlock.valueHexView);
            detail = subjectOf(der);
            certs.push({ heading: friendly || `#${certs.length + 1}`, der });
        } else if (bag.bagId === '1.2.840.113549.1.12.10.1.1') {
            detail = privateKeyText(bag.bagValue as pkijs.PrivateKeyInfo);
        } else if (bag.bagId === '1.2.840.113549.1.12.10.1.2') {
            const shroud = bag.bagValue as pkijs.PKCS8ShroudedKeyBag;
            const alg = algName(shroud.encryptionAlgorithm.algorithmId);
            detail = alg;
            if (password !== null && isLegacyPbe(shroud.encryptionAlgorithm.algorithmId)) {
                const plain = legacyDecrypt(shroud.encryptionAlgorithm, contentBytes(shroud.encryptedData), password, parsesAs(asPrivateKeyInfo));
                if (plain) detail = `${privateKeyText(asPrivateKeyInfo(plain))} (${alg})`;
            } else if (password !== null && canDecrypt() && shroud.encryptionAlgorithm.algorithmId === '1.2.840.113549.1.5.13') {
                try {
                    const holder = new pkijs.EncryptedData({
                        encryptedContentInfo: new pkijs.EncryptedContentInfo({
                            contentEncryptionAlgorithm: shroud.encryptionAlgorithm,
                            encryptedContent: shroud.encryptedData,
                        }),
                    });
                    const plain = await holder.decrypt({ password: passwordBytes(password) });
                    detail = `${privateKeyText(pkijs.PrivateKeyInfo.fromBER(plain))} (${alg})`;
                } catch { /* only the algorithm is shown */ }
            }
        }
        bagRows.push([type, friendly, localKeyId, detail]);
    };

    for (const ci of safes) {
        let bags: pkijs.SafeBag[] = [];
        if (ci.contentType === OID_DATA) {
            const inner = (ci.content as asn1js.OctetString).getValue();
            bags = new pkijs.SafeContents({ schema: parseAsn1(new Uint8Array(inner)) }).safeBags;
        } else if (ci.contentType === OID_ENCRYPTED_DATA) {
            encryptedSafes++;
            const enc = new pkijs.EncryptedData({ schema: ci.content });
            const algId = enc.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId;
            if (isLegacyPbe(algId)) {
                if (password === null) { locked = true; continue; }
                const content = enc.encryptedContentInfo.encryptedContent;
                const plain = content ? legacyDecrypt(enc.encryptedContentInfo.contentEncryptionAlgorithm, contentBytes(content), password, parsesAs(asSafeContents)) : null;
                if (!plain) { locked = true; notes.push({ i18n: 'wrongPassword' }); continue; }
                bags = asSafeContents(plain).safeBags;
                for (const bag of bags) await describeBag(bag);
                continue;
            }
            if (algId !== '1.2.840.113549.1.5.13') {
                notes.push({ i18n: 'pkcs12LegacyPbe', params: { name: algName(algId) } });
                continue;
            }
            if (password === null) { locked = true; continue; }
            if (!canDecrypt()) { notes.push({ i18n: 'insecureContext' }); continue; }
            try {
                const plain = await enc.decrypt({ password: passwordBytes(password) });
                bags = new pkijs.SafeContents({ schema: parseAsn1(new Uint8Array(plain)) }).safeBags;
            } catch {
                locked = true;
                notes.push({ i18n: 'wrongPassword' });
                continue;
            }
        }
        for (const bag of bags) await describeBag(bag);
    }
    kv.push(['safes', `${safes.length} (${encryptedSafes} encrypted)`]);
    if (locked && password === null) notes.push({ i18n: 'needsPassword' });
    notes.push({ i18n: 'keysHidden' });
    return {
        title: 'PKCS#12',
        notes,
        needsPassword: locked,
        sections: [
            { heading: 'overview', kv },
            ...(bagRows.length ? [{ heading: 'entries', table: table(['type', 'friendlyName', 'localKeyId', 'detail'], bagRows) }] : []),
            ...wrapCertificates(certs),
        ],
    };
};

export const parseKeystore = async (bytes: Uint8Array, password: string | null): Promise<Doc> => {
    const kind = detectKeystore(bytes);
    if (kind === 'jks' || kind === 'jceks') return parseJks(bytes, kind === 'jceks');
    if (kind === 'bks') return parseBks(bytes);
    if (kind === 'pkcs12') return parsePkcs12(bytes, password);
    throw new FormatError('keystore');
};
