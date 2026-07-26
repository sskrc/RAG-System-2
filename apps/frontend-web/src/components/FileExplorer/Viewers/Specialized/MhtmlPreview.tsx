import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Globe, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';

// Viewer for MHTML web archives (.mht / .mhtml). The multipart/related
// container is parsed by hand: postal-mime does not expose Content-Location,
// which is how MHTML parts reference each other.

interface MhtmlPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

interface MhtPart {
    contentType: string;
    charset: string | null;
    contentLocation: string | null;
    contentId: string | null;
    body: Uint8Array;
}

const decodeQuotedPrintable = (text: string): Uint8Array => {
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '=') {
            const next2 = text.slice(i + 1, i + 3);
            if (next2 === '\r\n') { i += 2; continue; } // soft line break
            if (next2[0] === '\n') { i += 1; continue; }
            if (/^[0-9A-Fa-f]{2}$/.test(next2)) {
                bytes.push(parseInt(next2, 16));
                i += 2;
                continue;
            }
        }
        bytes.push(ch.charCodeAt(0) & 0xff);
    }
    return new Uint8Array(bytes);
};

const decodeBase64 = (text: string): Uint8Array => {
    const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
};

const parseHeaders = (raw: string): Map<string, string> => {
    const headers = new Map<string, string>();
    const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
    for (const line of unfolded.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx === -1) continue;
        headers.set(line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim());
    }
    return headers;
};

const parseMhtml = (buffer: ArrayBuffer): MhtPart[] => {
    const raw = new TextDecoder('latin1').decode(buffer);
    const headerEnd = raw.search(/\r?\n\r?\n/);
    if (headerEnd === -1) throw new Error('Invalid MHTML: no header block');
    const topHeaders = parseHeaders(raw.slice(0, headerEnd));
    const topType = topHeaders.get('content-type') || '';
    const boundaryMatch = topType.match(/boundary\s*=\s*"?([^";\r\n]+)"?/i);

    const parseOnePart = (chunk: string): MhtPart | null => {
        const bodyStart = chunk.search(/\r?\n\r?\n/);
        if (bodyStart === -1) return null;
        const headers = parseHeaders(chunk.slice(0, bodyStart));
        const bodyText = chunk.slice(bodyStart).replace(/^\r?\n\r?\n/, '');
        const contentTypeRaw = headers.get('content-type') || 'application/octet-stream';
        const charsetMatch = contentTypeRaw.match(/charset\s*=\s*"?([^";\r\n]+)"?/i);
        const encoding = (headers.get('content-transfer-encoding') || '').toLowerCase();

        let body: Uint8Array;
        if (encoding === 'base64') body = decodeBase64(bodyText);
        else if (encoding === 'quoted-printable') body = decodeQuotedPrintable(bodyText);
        else {
            const bytes = new Uint8Array(bodyText.length);
            for (let i = 0; i < bodyText.length; i++) bytes[i] = bodyText.charCodeAt(i) & 0xff;
            body = bytes;
        }

        return {
            contentType: contentTypeRaw.split(';')[0].trim().toLowerCase(),
            charset: charsetMatch ? charsetMatch[1].trim() : null,
            contentLocation: headers.get('content-location') || null,
            contentId: (headers.get('content-id') || '').replace(/^<|>$/g, '') || null,
            body,
        };
    };

    if (!boundaryMatch) {
        // Single-part MHT: the whole file is one document
        const part = parseOnePart(raw);
        return part ? [part] : [];
    }

    const boundary = boundaryMatch[1];
    const segments = raw.split(new RegExp(`\\r?\\n--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?`));
    const parts: MhtPart[] = [];
    // segments[0] is the preamble/top headers
    for (const segment of segments.slice(1)) {
        const part = parseOnePart(segment);
        if (part) parts.push(part);
    }
    return parts;
};

const MhtmlPreview: React.FC<MhtmlPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [html, setHtml] = useState<string | null>(null);
    const [title, setTitle] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setHtml(null);

        (async () => {
            try {
                const res = await fetch(buildContentUrl(fileUuid, shareToken));
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                const parts = parseMhtml(buffer);
                const htmlPart = parts.find(p => p.contentType === 'text/html');
                if (!htmlPart) throw new Error(t('preview.mhtml.noHtml', 'HTML パートが見つかりませんでした'));

                let doc = new TextDecoder(htmlPart.charset || 'utf-8', { fatal: false }).decode(htmlPart.body as BufferSource);

                // Inline every resource part as a data: URI. Blob URLs would be
                // blocked inside the sandboxed (opaque-origin) iframe.
                const toDataUri = (part: MhtPart) => {
                    let bin = '';
                    const CHUNK = 0x8000;
                    for (let i = 0; i < part.body.length; i += CHUNK) {
                        bin += String.fromCharCode(...part.body.subarray(i, i + CHUNK));
                    }
                    return `data:${part.contentType};base64,${btoa(bin)}`;
                };
                for (const part of parts) {
                    if (part === htmlPart) continue;
                    if (part.body.length > 8 * 1024 * 1024) continue; // skip huge resources
                    const dataUri = toDataUri(part);
                    if (part.contentLocation) {
                        doc = doc.split(part.contentLocation).join(dataUri);
                    }
                    if (part.contentId) {
                        doc = doc.split(`cid:${part.contentId}`).join(dataUri);
                    }
                }

                // Defense in depth: the iframe is sandboxed, but strip scripts anyway
                doc = doc
                    .replace(/<script[\s\S]*?<\/script>/gi, '')
                    .replace(/\son\w+="[^"]*"/gi, '')
                    .replace(/\son\w+='[^']*'/gi, '');

                const titleMatch = doc.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
                setTitle(titleMatch ? titleMatch[1].trim() : null);
                setHtml(doc);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, t]);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || !html) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e2e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error || t('preview.mhtml.parseError', 'MHTML を解析できませんでした')}</span>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e' }}>
            <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 16px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#252533', color: '#fff' }}>
                <Globe size={16} />
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {title || filename}
                </span>
            </div>
            <iframe
                title={filename}
                sandbox=""
                srcDoc={html}
                style={{ flex: 1, width: '100%', border: 'none', background: '#fff' }}
            />
        </div>
    );
};

export default MhtmlPreview;
