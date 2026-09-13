import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Download, Loader2 } from 'lucide-react';
import { buildArchiveExtractUrl, buildArchiveListUrl, buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

// Shows the flattened preview image embedded in design/painting app formats.
// ZIP-based containers (kra, ora, sketch, xd, procreate, iWork) are read via
// the server archive API; Clip Studio (.clip) embeds PNG thumbnails in its
// binary body, which we locate by signature scanning.

interface EmbeddedImagePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

interface ArchiveEntryDto {
    name: string;
    is_dir: boolean;
    size: number;
}

// Ordered candidate patterns per extension; first listing match wins.
const PREVIEW_CANDIDATES: Record<string, RegExp[]> = {
    kra: [/^mergedimage\.png$/i, /^preview\.png$/i],
    ora: [/^mergedimage\.png$/i, /^Thumbnails\/thumbnail\.png$/i],
    sketch: [/^previews\/preview\.png$/i, /\.png$/i],
    xd: [/^thumbnail\.png$/i, /^preview\.png$/i],
    procreate: [/^QuickLook\/Thumbnail\.png$/i],
    pages: [/^preview\.jpg$/i, /^preview-web\.jpg$/i, /^QuickLook\/Preview\.pdf$/i, /^QuickLook\/Thumbnail\.jpg$/i],
    numbers: [/^preview\.jpg$/i, /^preview-web\.jpg$/i, /^QuickLook\/Preview\.pdf$/i, /^QuickLook\/Thumbnail\.jpg$/i],
    key: [/^preview\.jpg$/i, /^preview-web\.jpg$/i, /^QuickLook\/Preview\.pdf$/i, /^QuickLook\/Thumbnail\.jpg$/i],
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IEND = [0x49, 0x45, 0x4e, 0x44];

// Extract the largest embedded PNG from an arbitrary binary buffer (.clip)
const extractLargestPng = (buffer: ArrayBuffer): Blob | null => {
    const bytes = new Uint8Array(buffer);
    let best: { start: number; end: number } | null = null;

    for (let i = 0; i < bytes.length - PNG_SIGNATURE.length; i++) {
        if (PNG_SIGNATURE.every((b, j) => bytes[i + j] === b)) {
            for (let k = i + PNG_SIGNATURE.length; k < bytes.length - 8; k++) {
                if (IEND.every((b, j) => bytes[k + j] === b)) {
                    const end = k + 8; // IEND + CRC
                    if (!best || end - i > best.end - best.start) {
                        best = { start: i, end };
                    }
                    i = end;
                    break;
                }
            }
        }
    }

    if (!best) return null;
    return new Blob([bytes.slice(best.start, best.end)], { type: 'image/png' });
};

const EmbeddedImagePreview: React.FC<EmbeddedImagePreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const [previewUrl, setPreviewUrl] = useState<string | null>(null);
    const [isPdf, setIsPdf] = useState(false);
    const [entryName, setEntryName] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const objectUrlRef = useRef<string | null>(null);

    const ext = filename.split('.').pop()?.toLowerCase() || '';

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setPreviewUrl(null);
        setIsPdf(false);
        setEntryName(null);

        const setBlobUrl = (blob: Blob, pdf: boolean) => {
            if (cancelled) return;
            const url = URL.createObjectURL(blob);
            if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = url;
            setIsPdf(pdf);
            setPreviewUrl(url);
        };

        (async () => {
            try {
                if (ext === 'clip') {
                    const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                    const png = extractLargestPng(await res.arrayBuffer());
                    if (!png) throw new Error(t('preview.embedded.noPreviewFound', 'プレビュー画像が見つかりませんでした'));
                    setEntryName('embedded thumbnail');
                    setBlobUrl(png, false);
                    return;
                }

                const listRes = await apiFetch(buildArchiveListUrl(fileUuid, shareToken));
                const entries: ArchiveEntryDto[] = await listRes.json();
                const files = entries.filter(e => !e.is_dir);

                const patterns = PREVIEW_CANDIDATES[ext] || [/\.(png|jpe?g)$/i];
                let matched: string | null = null;
                for (const pattern of patterns) {
                    const hit = files.find(f => pattern.test(f.name));
                    if (hit) { matched = hit.name; break; }
                }
                if (!matched) throw new Error(t('preview.embedded.noPreviewFound', 'プレビュー画像が見つかりませんでした'));

                const extractRes = await apiFetch(buildArchiveExtractUrl(fileUuid, matched, shareToken));
                const blob = await extractRes.blob();
                setEntryName(matched);
                setBlobUrl(blob, matched.toLowerCase().endsWith('.pdf'));
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, ext, t]);

    useEffect(() => () => {
        if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
        }
    }, []);

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e1e' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || !previewUrl) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#1e1e1e', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>{error || t('preview.embedded.noPreviewFound', 'プレビュー画像が見つかりませんでした')}</span>
            </div>
        );
    }

    if (isPdf) {
        // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself. docs/problem/remaining.md 21.
        return <iframe src={previewUrl} title={filename} style={{ width: '100%', height: '100%', border: 'none', background: '#333' }} />;
    }

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e1e' }}>
            {!compact && (
                <div style={{ height: '36px', flexShrink: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '0 12px', borderBottom: '1px solid #333', background: '#252526', color: 'var(--text-muted)', fontSize: '12px' }}>
                    <span>{t('preview.embedded.flattenedPreview', '統合プレビュー')}: {entryName}</span>
                    <div style={{ flex: 1 }} />
                    <a
                        href={previewUrl}
                        download={`${filename}.png`}
                        style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: '4px', textDecoration: 'none' }}
                    >
                        <Download size={14} />
                        PNG
                    </a>
                </div>
            )}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundImage: 'repeating-conic-gradient(#2a2a2a 0% 25%, #222 0% 50%)', backgroundSize: '24px 24px' }}>
                <img src={previewUrl} alt={filename} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
            </div>
        </div>
    );
};

export default EmbeddedImagePreview;
