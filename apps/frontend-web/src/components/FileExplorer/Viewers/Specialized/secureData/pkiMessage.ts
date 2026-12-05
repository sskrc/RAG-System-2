import { b64decode, fmtDate, hex, pemBlocks, table, utf8, type Doc, type Section, type Val, FormatError } from './doc';
import { algName, asn1js, certSection, dnText, parseAsn1, pkijs } from './pki';

// Certificate revocation lists (.crl), PKCS#7 / CMS messages (.p7b .p7c .p7s
// .p7m) and OCSP requests and responses (.ocsp).

const REASONS = [
    'unspecified', 'keyCompromise', 'cACompromise', 'affiliationChanged', 'superseded',
    'cessationOfOperation', 'certificateHold', '', 'removeFromCRL', 'privilegeWithdrawn', 'aACompromise',
];
const CONTENT_TYPES: Record<string, string> = {
    '1.2.840.113549.1.7.1': 'data', '1.2.840.113549.1.7.2': 'signedData', '1.2.840.113549.1.7.3': 'envelopedData',
    '1.2.840.113549.1.7.5': 'digestedData', '1.2.840.113549.1.7.6': 'encryptedData',
    '1.2.840.113549.1.9.16.1.4': 'timestampToken (TSTInfo)',
};
const MAX_CERTS = 40;

const serialHex = (n: asn1js.Integer): string => hex(new Uint8Array(n.valueBlock.valueHexView), ':');

const crlDoc = (der: Uint8Array): Doc => {
    const crl = new pkijs.CertificateRevocationList({ schema: parseAsn1(der) });
    const revoked = crl.revokedCertificates ?? [];
    const rows = revoked.map((r) => {
        let reason = '';
        for (const ext of r.crlEntryExtensions?.extensions ?? []) {
            if (ext.extnID === '2.5.29.21' && ext.parsedValue) {
                const code = Number((ext.parsedValue as asn1js.Enumerated).valueBlock.valueDec);
                reason = REASONS[code] || String(code);
            }
        }
        return [serialHex(r.userCertificate), fmtDate(r.revocationDate.value.getTime()), reason];
    });
    const kv: [string, Val][] = [
        ['issuer', dnText(crl.issuer)],
        ['thisUpdate', fmtDate(crl.thisUpdate.value.getTime())],
        ['nextUpdate', crl.nextUpdate ? fmtDate(crl.nextUpdate.value.getTime()) : '-'],
        ['signatureAlgorithm', algName(crl.signatureAlgorithm.algorithmId)],
        ['revokedCount', String(revoked.length)],
    ];
    return {
        title: 'CRL',
        notes: [],
        sections: [
            { heading: 'overview', kv },
            { heading: 'revoked', table: table(['serial', 'revocationDate', 'reason'], rows) },
        ],
    };
};

const ridText = (rid: unknown): string => {
    if (rid instanceof pkijs.IssuerAndSerialNumber) return `${dnText(rid.issuer)} #${serialHex(rid.serialNumber)}`;
    if (rid instanceof asn1js.OctetString) return `SKI ${hex(new Uint8Array(rid.valueBlock.valueHexView))}`;
    return '';
};

const looksTextual = (b: Uint8Array): boolean => {
    const n = Math.min(b.length, 2000);
    if (n === 0) return false;
    for (let i = 0; i < n; i++) if (b[i] < 9 || (b[i] > 13 && b[i] < 32)) return false;
    return true;
};

const p7Doc = (der: Uint8Array): Doc => {
    const ci = new pkijs.ContentInfo({ schema: parseAsn1(der) });
    const typeName = CONTENT_TYPES[ci.contentType] ?? ci.contentType;
    const sections: Section[] = [];
    const notes: Val[] = [];
    if (ci.contentType === '1.2.840.113549.1.7.2') {
        const sd = new pkijs.SignedData({ schema: ci.content });
        const certs = (sd.certificates ?? []).filter((c): c is pkijs.Certificate => c instanceof pkijs.Certificate);
        const eContent = sd.encapContentInfo.eContent;
        const size = eContent ? eContent.getValue().byteLength : 0;
        sections.push({
            heading: 'overview',
            kv: [
                ['type', typeName],
                ['digestAlgorithms', sd.digestAlgorithms.map((a) => algName(a.algorithmId)).join(', ')],
                ['content', eContent && size > 0
                    ? `${CONTENT_TYPES[sd.encapContentInfo.eContentType] ?? sd.encapContentInfo.eContentType}, ${size} B`
                    : { i18n: 'noContent' }],
                ['certificates', String(certs.length)],
                ['signers', String(sd.signerInfos.length)],
                ['crls', String(sd.crls?.length ?? 0)],
            ],
        });
        const signers = sd.signerInfos.map((s) => {
            let time = '';
            for (const a of s.signedAttrs?.attributes ?? []) {
                if (a.type === '1.2.840.113549.1.9.5') {
                    const v = a.values[0] as asn1js.UTCTime | asn1js.GeneralizedTime;
                    if (v?.toDate) time = fmtDate(v.toDate().getTime());
                }
            }
            return [ridText(s.sid), algName(s.digestAlgorithm.algorithmId), algName(s.signatureAlgorithm.algorithmId), time];
        });
        if (signers.length) sections.push({ heading: 'signers', table: table(['signer', 'digest', 'signature', 'signingTime'], signers) });
        if (eContent && size > 0) {
            const bytes = new Uint8Array(eContent.getValue());
            if (looksTextual(bytes)) sections.push({ heading: 'content', text: utf8(bytes.subarray(0, 4000)) });
        }
        certs.slice(0, MAX_CERTS).forEach((c, i) => {
            sections.push(certSection(`#${i + 1}`, new Uint8Array(c.toSchema().toBER())));
        });
        if (certs.length > MAX_CERTS) sections.push({ heading: 'moreCertificates', note: { i18n: 'moreCertificates', params: { count: certs.length - MAX_CERTS } } });
        notes.push({ i18n: 'signatureNotVerified' });
    } else if (ci.contentType === '1.2.840.113549.1.7.3') {
        const ed = new pkijs.EnvelopedData({ schema: ci.content });
        sections.push({
            heading: 'overview',
            kv: [
                ['type', typeName],
                ['encryption', algName(ed.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId)],
                ['recipients', String(ed.recipientInfos.length)],
            ],
        });
        const rows = ed.recipientInfos.map((r) => [
            String(r.variant),
            ridText((r.value as { rid?: unknown }).rid),
        ]);
        if (rows.length) sections.push({ heading: 'recipients', table: table(['variant', 'recipient'], rows) });
        notes.push({ i18n: 'notDecrypted' });
    } else {
        sections.push({ heading: 'overview', kv: [['type', typeName]] });
    }
    return { title: 'PKCS#7 / CMS', notes, sections };
};

const OCSP_STATUS = ['successful', 'malformedRequest', 'internalError', 'tryLater', '', 'sigRequired', 'unauthorized'];

const ocspResponseDoc = (der: Uint8Array): Doc => {
    const resp = new pkijs.OCSPResponse({ schema: parseAsn1(der) });
    const code = Number(resp.responseStatus.valueBlock.valueDec);
    const sections: Section[] = [{ heading: 'overview', kv: [['status', OCSP_STATUS[code] || String(code)]] }];
    if (resp.responseBytes) {
        const basic = new pkijs.BasicOCSPResponse({ schema: parseAsn1(new Uint8Array(resp.responseBytes.response.getValue())) });
        const data = basic.tbsResponseData;
        const rows = data.responses.map((s) => {
            const tag = (s.certStatus as asn1js.BaseBlock).idBlock.tagNumber;
            return [
                serialHex(s.certID.serialNumber),
                ['good', 'revoked', 'unknown'][tag] ?? String(tag),
                fmtDate(s.thisUpdate.getTime()),
                s.nextUpdate ? fmtDate(s.nextUpdate.getTime()) : '-',
            ];
        });
        sections[0].kv!.push(
            ['producedAt', fmtDate(data.producedAt.getTime())],
            ['signatureAlgorithm', algName(basic.signatureAlgorithm.algorithmId)],
        );
        sections.push({ heading: 'responses', table: table(['serial', 'status', 'thisUpdate', 'nextUpdate'], rows) });
    }
    return { title: 'OCSP', notes: [{ i18n: 'signatureNotVerified' }], sections };
};

const ocspRequestDoc = (der: Uint8Array): Doc => {
    const req = new pkijs.OCSPRequest({ schema: parseAsn1(der) });
    const rows = req.tbsRequest.requestList.map((r) => [
        serialHex(r.reqCert.serialNumber),
        algName(r.reqCert.hashAlgorithm.algorithmId),
        hex(new Uint8Array(r.reqCert.issuerKeyHash.valueBlock.valueHexView)),
    ]);
    return { title: 'OCSP request', notes: [], sections: [{ heading: 'requests', table: table(['serial', 'hashAlgorithm', 'issuerKeyHash'], rows) }] };
};

/** One decoded block by what it claims to be (PEM label or extension), else by trying each. */
const decodeOne = (der: Uint8Array, hint: string): Doc => {
    const order: Array<(d: Uint8Array) => Doc> = [];
    const byHint: Record<string, (d: Uint8Array) => Doc> = { crl: crlDoc, p7: p7Doc, ocspres: ocspResponseDoc, ocspreq: ocspRequestDoc };
    if (byHint[hint]) order.push(byHint[hint]);
    for (const f of [crlDoc, p7Doc, ocspResponseDoc, ocspRequestDoc]) if (!order.includes(f)) order.push(f);
    for (const f of order) {
        try {
            const doc = f(der);
            // pkijs accepts some neighbouring shapes; an empty issuer and no content is a wrong guess.
            if (doc.sections.length > 0) return doc;
        } catch { /* try the next shape */ }
    }
    throw new FormatError('pki');
};

export const parsePkiMessage = (bytes: Uint8Array, filename: string): Doc => {
    const ext = filename.toLowerCase().split('.').pop() ?? '';
    const hint = ext === 'crl' ? 'crl' : ext === 'ocsp' ? 'ocspres' : 'p7';
    const text = bytes.length < 4_000_000 ? utf8(bytes.subarray(0, Math.min(bytes.length, 4_000_000))) : '';
    const blocks = text.includes('-----BEGIN ') ? pemBlocks(text) : [];
    if (blocks.length > 0) {
        const docs = blocks.map((b) => {
            if (b.label === 'CERTIFICATE' || b.label === 'TRUSTED CERTIFICATE') {
                return { title: 'X.509', notes: [], sections: [certSection(b.label, b.der)] } as Doc;
            }
            return decodeOne(b.der, b.label.includes('CRL') ? 'crl' : b.label.includes('OCSP') ? 'ocspres' : 'p7');
        });
        return { title: docs[0].title, notes: docs.flatMap((d) => d.notes), sections: docs.flatMap((d) => d.sections) };
    }
    let der = bytes;
    // S/MIME `.p7m`/`.p7s` are often bare base64 without the PEM lines.
    if (bytes[0] !== 0x30 && /^[A-Za-z0-9+/=\s]+$/.test(text.slice(0, 200)) && text.length > 40) {
        try { der = b64decode(text); } catch { /* keep the bytes */ }
    }
    return decodeOne(der, hint);
};
