import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Download } from 'lucide-react';
import { buildArchiveExtractUrl, buildArchiveListUrl, buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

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
            <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>
        );
    }

    if (error || !previewUrl) {
        return (
            <StatusPane tone="info" stacked padded icon={<AlertCircle size={32} />}>{error || t('preview.embedded.noPreviewFound', 'プレビュー画像が見つかりませんでした')}</StatusPane>
        );
    }

    if (isPdf) {
        // `.vw-paper-frame` is the frame class for somebody else's document: it
        // carries the size, the missing border and the page ground, all of
        // which Chrome's own viewer then paints over anyway.
        //
        // The justification below has to stay on the line directly above the
        // frame: `iframeSandbox.test.ts` reads `lines[line - 1]`, so a comment
        // slipped in between silently unjustifies it.
        // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself. remaining.md 21.
        return <iframe src={previewUrl} title={filename} className="vw-paper-frame vw-paper-frame--fill" />;
    }

    return (
        // The bar naming the extracted entry is app chrome and follows the
        // theme; the stage below it holds the file's own pixels on the fixed
        // media ground, with the checker for the transparency a flattened
        // painting usually still carries. `.vw-bar-title` grows, which is what
        // the spacer div next to the download link used to do.
        <div className="vw-shell">
            {!compact && (
                <div className="vw-bar">
                    <span className="vw-bar-title">{t('preview.embedded.flattenedPreview', '統合プレビュー')}: {entryName}</span>
                    <a
                        href={previewUrl}
                        download={`${filename}.png`}
                        style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', textDecoration: 'none' }}
                    >
                        <Download size={14} />
                        PNG
                    </a>
                </div>
            )}
            <div className="vw-stage vw-stage--checker" style={{ padding: 'var(--space-6)' }}>
                <img src={previewUrl} alt={filename} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
            </div>
        </div>
    );
};

export default EmbeddedImagePreview;
