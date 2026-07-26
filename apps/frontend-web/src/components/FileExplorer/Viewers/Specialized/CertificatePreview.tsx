import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, KeyRound, Loader2, ShieldCheck, ShieldX } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

// X.509 certificate / CSR viewer (.pem .crt .cer .der .csr) built on pkijs.
// PEM files may contain multiple blocks; each block is decoded separately.

interface CertificatePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface CertificateInfo {
    kind: 'certificate' | 'csr' | 'other';
    label: string;
    subject: string[];
    issuer: string[];
    serialNumber: string | null;
    notBefore: Date | null;
    notAfter: Date | null;
    signatureAlgorithm: string | null;
    publicKeyAlgorithm: string | null;
    extensions: string[];
    subjectAltNames: string[];
    isCa: boolean;
}

const OID_LABELS: Record<string, string> = {
    '2.5.4.3': 'CN',
    '2.5.4.6': 'C',
    '2.5.4.7': 'L',
    '2.5.4.8': 'ST',
    '2.5.4.10': 'O',
    '2.5.4.11': 'OU',
    '1.2.840.113549.1.9.1': 'E',
};

const SIGNATURE_OIDS: Record<string, string> = {
    '1.2.840.113549.1.1.5': 'SHA-1 with RSA',
    '1.2.840.113549.1.1.11': 'SHA-256 with RSA',
    '1.2.840.113549.1.1.12': 'SHA-384 with RSA',
    '1.2.840.113549.1.1.13': 'SHA-512 with RSA',
    '1.2.840.10045.4.3.2': 'ECDSA with SHA-256',
    '1.2.840.10045.4.3.3': 'ECDSA with SHA-384',
    '1.3.101.112': 'Ed25519',
};

const KEY_OIDS: Record<string, string> = {
    '1.2.840.113549.1.1.1': 'RSA',
    '1.2.840.10045.2.1': 'EC',
    '1.3.101.112': 'Ed25519',
};

const EXTENSION_OIDS: Record<string, string> = {
    '2.5.29.15': 'Key Usage',
    '2.5.29.17': 'Subject Alternative Name',
    '2.5.29.19': 'Basic Constraints',
    '2.5.29.31': 'CRL Distribution Points',
    '2.5.29.35': 'Authority Key Identifier',
    '2.5.29.14': 'Subject Key Identifier',
    '2.5.29.37': 'Extended Key Usage',
    '1.3.6.1.5.5.7.1.1': 'Authority Information Access',
};

const PEM_BLOCK_RE = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;

const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
    const binary = atob(base64.replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
};

const looksLikePem = (bytes: Uint8Array): boolean => {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 2048));
    return head.includes('-----BEGIN ');
};

const CertificatePreview: React.FC<CertificatePreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [items, setItems] = useState<CertificateInfo[]>([]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setItems([]);

        (async () => {
            try {
                const [pkijs, asn1js, res] = await Promise.all([
                    import('pkijs'),
                    import('asn1js'),
                    fetch(buildContentUrl(fileUuid, shareToken)),
                ]);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buffer = await res.arrayBuffer();
                const bytes = new Uint8Array(buffer);
                if (cancelled) return;

                const rdnToStrings = (rdn: InstanceType<typeof pkijs.RelativeDistinguishedNames>): string[] =>
                    rdn.typesAndValues.map(tv => {
                        const label = OID_LABELS[tv.type] || tv.type;
                        return `${label}=${tv.value.valueBlock.value}`;
                    });

                const parseCertificate = (der: ArrayBuffer): CertificateInfo | null => {
                    const asn1 = asn1js.fromBER(der);
                    if (asn1.offset === -1) return null;
                    const cert = new pkijs.Certificate({ schema: asn1.result });

                    const subjectAltNames: string[] = [];
                    const extensionNames: string[] = [];
                    let isCa = false;
                    for (const ext of cert.extensions || []) {
                        extensionNames.push(EXTENSION_OIDS[ext.extnID] || ext.extnID);
                        if (ext.extnID === '2.5.29.17' && ext.parsedValue) {
                            const altNames = ext.parsedValue as { altNames?: Array<{ type: number; value: unknown }> };
                            for (const altName of altNames.altNames || []) {
                                if (typeof altName.value === 'string') subjectAltNames.push(altName.value);
                            }
                        }
                        if (ext.extnID === '2.5.29.19' && ext.parsedValue) {
                            isCa = Boolean((ext.parsedValue as { cA?: boolean }).cA);
                        }
                    }

                    const serialHex = Array.from(new Uint8Array(cert.serialNumber.valueBlock.valueHexView))
                        .map(b => b.toString(16).padStart(2, '0'))
                        .join(':');

                    return {
                        kind: 'certificate',
                        label: 'X.509 Certificate',
                        subject: rdnToStrings(cert.subject),
                        issuer: rdnToStrings(cert.issuer),
                        serialNumber: serialHex,
                        notBefore: cert.notBefore.value,
                        notAfter: cert.notAfter.value,
                        signatureAlgorithm: SIGNATURE_OIDS[cert.signatureAlgorithm.algorithmId] || cert.signatureAlgorithm.algorithmId,
                        publicKeyAlgorithm: KEY_OIDS[cert.subjectPublicKeyInfo.algorithm.algorithmId] || cert.subjectPublicKeyInfo.algorithm.algorithmId,
                        extensions: extensionNames,
                        subjectAltNames,
                        isCa,
                    };
                };

                const parseCsr = (der: ArrayBuffer): CertificateInfo | null => {
                    const asn1 = asn1js.fromBER(der);
                    if (asn1.offset === -1) return null;
                    const csr = new pkijs.CertificationRequest({ schema: asn1.result });
                    return {
                        kind: 'csr',
                        label: 'Certificate Signing Request',
                        subject: rdnToStrings(csr.subject),
                        issuer: [],
                        serialNumber: null,
                        notBefore: null,
                        notAfter: null,
                        signatureAlgorithm: SIGNATURE_OIDS[csr.signatureAlgorithm.algorithmId] || csr.signatureAlgorithm.algorithmId,
                        publicKeyAlgorithm: KEY_OIDS[csr.subjectPublicKeyInfo.algorithm.algorithmId] || csr.subjectPublicKeyInfo.algorithm.algorithmId,
                        extensions: [],
                        subjectAltNames: [],
                        isCa: false,
                    };
                };

                const parsed: CertificateInfo[] = [];

                if (looksLikePem(bytes)) {
                    const text = new TextDecoder().decode(bytes);
                    for (const match of text.matchAll(PEM_BLOCK_RE)) {
                        const blockType = match[1];
                        const der = base64ToArrayBuffer(match[2]);
                        if (blockType.includes('CERTIFICATE REQUEST')) {
                            const info = parseCsr(der);
                            if (info) parsed.push(info);
                        } else if (blockType === 'CERTIFICATE' || blockType === 'TRUSTED CERTIFICATE') {
                            const info = parseCertificate(der);
                            if (info) parsed.push(info);
                        } else {
                            // Keys and other blocks are listed without decoding their contents
                            parsed.push({
                                kind: 'other', label: blockType, subject: [], issuer: [], serialNumber: null,
                                notBefore: null, notAfter: null, signatureAlgorithm: null, publicKeyAlgorithm: null,
                                extensions: [], subjectAltNames: [], isCa: false,
                            });
                        }
                    }
                } else {
                    const isCsrFile = filename.toLowerCase().endsWith('.csr');
                    const info = isCsrFile ? parseCsr(buffer) : (parseCertificate(buffer) || parseCsr(buffer));
                    if (info) parsed.push(info);
                }

                if (cancelled) return;
                if (parsed.length === 0) {
                    setError(t('preview.certificate.parseError', '証明書を解析できませんでした'));
                } else {
                    setItems(parsed);
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, filename, t]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error}</span>
            </div>
        );
    }

    const now = new Date();

    const infoRow = (label: string, content: React.ReactNode) => content ? (
        <div style={{ display: 'flex', gap: '12px', fontSize: '13px', lineHeight: 1.7 }}>
            <span style={{ color: 'var(--text-muted)', width: '130px', flexShrink: 0 }}>{label}</span>
            <span style={{ color: '#ddd', wordBreak: 'break-all', fontFamily: 'var(--font-mono)', fontSize: '12.5px' }}>{content}</span>
        </div>
    ) : null;

    return (
        <div style={{ height: '100%', overflowY: 'auto', background: '#1e1e2e', color: '#ddd' }}>
            <div style={{ maxWidth: '760px', margin: '0 auto', padding: compact ? '12px' : '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
                {items.map((item, index) => {
                    const expired = item.notAfter ? item.notAfter < now : false;
                    const notYetValid = item.notBefore ? item.notBefore > now : false;
                    const valid = item.kind === 'certificate' ? !expired && !notYetValid : null;
                    return (
                        <div key={index} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '12px', padding: '18px', border: '1px solid rgba(255,255,255,0.08)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                                {item.kind === 'other'
                                    ? <KeyRound size={20} style={{ color: '#f59e0b' }} />
                                    : valid === false
                                        ? <ShieldX size={20} style={{ color: '#ef4444' }} />
                                        : <ShieldCheck size={20} style={{ color: '#22c55e' }} />}
                                <span style={{ color: '#fff', fontWeight: 600 }}>{item.label}</span>
                                {item.isCa && (
                                    <span style={{ fontSize: '11px', color: '#a78bfa', border: '1px solid #a78bfa', borderRadius: '10px', padding: '0 8px' }}>CA</span>
                                )}
                                {valid === false && (
                                    <span style={{ fontSize: '11px', color: '#ef4444', border: '1px solid #ef4444', borderRadius: '10px', padding: '0 8px' }}>
                                        {expired ? t('preview.certificate.expired', '期限切れ') : t('preview.certificate.notYetValid', '有効期間前')}
                                    </span>
                                )}
                            </div>
                            {item.kind !== 'other' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                    {infoRow(t('preview.certificate.subject', 'サブジェクト'), item.subject.join(', '))}
                                    {infoRow(t('preview.certificate.issuer', '発行者'), item.issuer.join(', '))}
                                    {infoRow(t('preview.certificate.serial', 'シリアル番号'), item.serialNumber)}
                                    {infoRow(t('preview.certificate.validFrom', '有効期間 (開始)'), item.notBefore?.toLocaleString())}
                                    {infoRow(t('preview.certificate.validTo', '有効期間 (終了)'), item.notAfter?.toLocaleString())}
                                    {infoRow(t('preview.certificate.signatureAlgorithm', '署名アルゴリズム'), item.signatureAlgorithm)}
                                    {infoRow(t('preview.certificate.publicKey', '公開鍵'), item.publicKeyAlgorithm)}
                                    {infoRow('SAN', item.subjectAltNames.join(', '))}
                                    {infoRow(t('preview.certificate.extensions', '拡張'), item.extensions.join(', '))}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default CertificatePreview;
