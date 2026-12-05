import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { bitLength, fmtDate, hex, type Section, type Val } from './doc';
import { sha1, sha256 } from './hash';

// X.509 helpers shared by the keystore and PKI-message parsers. pkijs and
// asn1js are imported here, so this module is loaded only when one of those
// formats is opened.

const RDN_LABELS: Record<string, string> = {
    '2.5.4.3': 'CN', '2.5.4.5': 'serialNumber', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST',
    '2.5.4.9': 'street', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.97': 'organizationIdentifier',
    '0.9.2342.19200300.100.1.25': 'DC', '1.2.840.113549.1.9.1': 'E',
};

const ALGORITHMS: Record<string, string> = {
    '1.2.840.113549.1.1.1': 'RSA', '1.2.840.113549.1.1.5': 'SHA-1 with RSA',
    '1.2.840.113549.1.1.11': 'SHA-256 with RSA', '1.2.840.113549.1.1.12': 'SHA-384 with RSA',
    '1.2.840.113549.1.1.13': 'SHA-512 with RSA', '1.2.840.113549.1.1.10': 'RSASSA-PSS',
    '1.2.840.113549.1.1.4': 'MD5 with RSA', '1.2.840.10045.2.1': 'EC',
    '1.2.840.10045.4.1': 'ECDSA with SHA-1', '1.2.840.10045.4.3.2': 'ECDSA with SHA-256',
    '1.2.840.10045.4.3.3': 'ECDSA with SHA-384', '1.2.840.10045.4.3.4': 'ECDSA with SHA-512',
    '1.3.101.112': 'Ed25519', '1.3.101.113': 'Ed448', '1.2.840.10040.4.1': 'DSA',
    '1.2.840.10040.4.3': 'DSA with SHA-1', '2.16.840.1.101.3.4.3.2': 'DSA with SHA-256',
    '1.3.14.3.2.26': 'SHA-1', '2.16.840.1.101.3.4.2.1': 'SHA-256', '2.16.840.1.101.3.4.2.2': 'SHA-384',
    '2.16.840.1.101.3.4.2.3': 'SHA-512', '1.2.840.113549.2.5': 'MD5',
    '1.2.840.113549.1.5.13': 'PBES2', '1.2.840.113549.1.5.12': 'PBKDF2',
    '1.2.840.113549.1.12.1.3': 'pbeWithSHAAnd3-KeyTripleDES-CBC', '1.2.840.113549.1.12.1.6': 'pbeWithSHAAnd40BitRC2-CBC',
    '1.2.840.113549.1.12.1.1': 'pbeWithSHAAnd128BitRC4', '1.2.840.113549.1.12.1.2': 'pbeWithSHAAnd40BitRC4',
    '1.2.840.113549.1.12.1.5': 'pbeWithSHAAnd128BitRC2-CBC', '1.2.840.113549.1.12.1.4': 'pbeWithSHAAnd2-KeyTripleDES-CBC',
    '2.16.840.1.101.3.4.1.42': 'AES-256-CBC', '2.16.840.1.101.3.4.1.2': 'AES-128-CBC',
    '2.16.840.1.101.3.4.1.22': 'AES-192-CBC', '1.2.840.113549.3.7': '3DES-CBC',
    '1.3.6.1.4.1.42.2.19.1': 'JavaSoft JKS key protector', '1.3.6.1.4.1.42.2.17.1.1': 'JCEKS PBEWithMD5AndTripleDES',
};

const CURVES: Record<string, string> = {
    '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521',
    '1.3.132.0.10': 'secp256k1', '1.3.36.3.3.2.8.1.1.7': 'brainpoolP256r1',
};

export const algName = (oid: string): string => ALGORITHMS[oid] ?? oid;

const toBuffer = (bytes: Uint8Array): ArrayBuffer =>
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export const parseAsn1 = (bytes: Uint8Array): asn1js.AsnType => {
    const r = asn1js.fromBER(toBuffer(bytes));
    if (r.offset === -1) throw new Error('ASN.1');
    return r.result;
};

const oidLabel = (type: string): string => RDN_LABELS[type] ?? type;

export const dnText = (rdn: pkijs.RelativeDistinguishedNames): string =>
    rdn.typesAndValues.map((tv) => `${oidLabel(tv.type)}=${String(tv.value.valueBlock.value)}`).join(', ');

const fingerprint = (der: Uint8Array, kind: 'sha1' | 'sha256'): string =>
    hex(kind === 'sha1' ? sha1(der) : sha256(der), ':').toUpperCase();

/** "RSA 2048", "EC P-256", "Ed25519": the public key's algorithm and size. */
const keyDescription = (spki: pkijs.PublicKeyInfo): string => {
    const oid = spki.algorithm.algorithmId;
    const name = algName(oid);
    try {
        if (oid === '1.2.840.113549.1.1.1') {
            const key = spki.parsedKey as pkijs.RSAPublicKey | undefined;
            if (key) return `RSA ${bitLength(new Uint8Array(key.modulus.valueBlock.valueHexView))}`;
        }
        if (oid === '1.2.840.10045.2.1') {
            const params = spki.algorithm.algorithmParams as asn1js.ObjectIdentifier | undefined;
            const curve = params?.valueBlock?.toString();
            return `EC ${curve ? (CURVES[curve] ?? curve) : ''}`.trim();
        }
    } catch { /* fall through to the bare name */ }
    return name;
};

const serialText = (cert: pkijs.Certificate): string =>
    hex(new Uint8Array(cert.serialNumber.valueBlock.valueHexView), ':');

const sanOf = (cert: pkijs.Certificate): string[] => {
    const out: string[] = [];
    for (const ext of cert.extensions ?? []) {
        if (ext.extnID !== '2.5.29.17' || !ext.parsedValue) continue;
        const names = (ext.parsedValue as { altNames?: { type: number; value: unknown }[] }).altNames ?? [];
        for (const n of names) if (typeof n.value === 'string') out.push(n.value);
    }
    return out;
};

export const parseCertificate = (der: Uint8Array): pkijs.Certificate =>
    new pkijs.Certificate({ schema: parseAsn1(der) });

/** One certificate as a section: names, validity, key, fingerprints. */
export const certSection = (heading: string, der: Uint8Array): Section => {
    let cert: pkijs.Certificate;
    try {
        cert = parseCertificate(der);
    } catch {
        return { heading, note: { i18n: 'certUnreadable' }, kv: [['size', `${der.length} B`]] };
    }
    const now = Date.now();
    const to = cert.notAfter.value.getTime();
    const from = cert.notBefore.value.getTime();
    const status: Val = to < now ? { i18n: 'expired' } : from > now ? { i18n: 'notYetValid' } : { i18n: 'valid' };
    let isCa = false;
    for (const ext of cert.extensions ?? []) {
        if (ext.extnID === '2.5.29.19' && ext.parsedValue) isCa = Boolean((ext.parsedValue as { cA?: boolean }).cA);
    }
    const kv: [string, Val][] = [
        ['subject', dnText(cert.subject)],
        ['issuer', dnText(cert.issuer)],
        ['serial', serialText(cert)],
        ['validFrom', fmtDate(from)],
        ['validTo', fmtDate(to)],
        ['status', status],
        ['signatureAlgorithm', algName(cert.signatureAlgorithm.algorithmId)],
        ['publicKey', keyDescription(cert.subjectPublicKeyInfo)],
    ];
    const san = sanOf(cert);
    if (san.length) kv.push(['SAN', san.join(', ')]);
    if (isCa) kv.push(['CA', { i18n: 'yes' }]);
    kv.push(['sha256', fingerprint(der, 'sha256')], ['sha1', fingerprint(der, 'sha1')]);
    return { heading, kv };
};

export { pkijs, asn1js };
