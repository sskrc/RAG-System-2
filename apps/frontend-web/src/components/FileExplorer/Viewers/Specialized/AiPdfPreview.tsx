import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Download } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// Adobe Illustrator (.ai) preview. Modern .ai files embed a full PDF
// representation, so the file is served to the browser's PDF viewer via a
// blob URL. Legacy (pure PostScript) files fall back to a download prompt.

interface AiPdfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

const AiPdfPreview: React.FC<AiPdfPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [pdfUrl, setPdfUrl] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [unsupported, setUnsupported] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const objectUrlRef = useRef<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setUnsupported(false);
        setPdfUrl(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                // PDF-compatible .ai files start with %PDF (possibly after a BOM)
                const head = new TextDecoder('ascii').decode(new Uint8Array(buffer, 0, Math.min(1024, buffer.byteLength)));
                if (!head.includes('%PDF')) {
                    setUnsupported(true);
                    return;
                }

                const url = URL.createObjectURL(new Blob([buffer], { type: 'application/pdf' }));
                if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
                objectUrlRef.current = url;
                setPdfUrl(url);
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken]);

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

    if (error || unsupported || !pdfUrl) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
                <AlertCircle size={32} />
                <span>
                    {error || t('preview.ai.legacyFormat', 'この .ai ファイルは PDF 互換データを含んでいないため表示できません')}
                </span>
                <a
                    href={buildContentUrl(fileUuid, shareToken)}
                    download={filename}
                    style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', textDecoration: 'none', marginTop: 'var(--space-4)' }}
                >
                    <Download size={14} />
                    {t('preview.downloadFile', 'ダウンロード')}
                </a>
            </div>
        );
    }

    // `.vw-paper-frame--fill` is the shared frame for somebody else's document
    // filling a viewer: width, no border, and the page ground. That ground is
    // only visible for the instant before Chrome's own PDF viewer paints - it
    // draws its own mat, page and toolbar inside the frame, from a setting we
    // cannot read - so the hand-written #333 was guessing at a color it had
    // nothing to stay in step with.
    //
    // The justification below has to stay on the line directly above the tag:
    // iframeSandbox.test.ts reads `lines[line - 1]` and nothing else, so a
    // comment slipped in between silently unjustifies the frame.
    // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself. docs/problem/remaining.md 21.
    return <iframe src={pdfUrl} title={filename} className="vw-paper-frame vw-paper-frame--fill" />;
};

export default AiPdfPreview;
