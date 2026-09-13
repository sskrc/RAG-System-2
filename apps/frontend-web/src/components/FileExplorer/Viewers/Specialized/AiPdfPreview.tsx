import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Download, Loader2 } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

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
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#333' }}>
                <Loader2 size={24} className="animate-spin" />
                <span>{t('preview.loadingPreview')}</span>
            </div>
        );
    }

    if (error || unsupported || !pdfUrl) {
        return (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', color: 'var(--text-muted)', background: '#333', padding: '24px', textAlign: 'center' }}>
                <AlertCircle size={32} />
                <span>
                    {error || t('preview.ai.legacyFormat', 'この .ai ファイルは PDF 互換データを含んでいないため表示できません')}
                </span>
                <a
                    href={buildContentUrl(fileUuid, shareToken)}
                    download={filename}
                    style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: '6px', textDecoration: 'none', marginTop: '8px' }}
                >
                    <Download size={14} />
                    {t('preview.downloadFile', 'ダウンロード')}
                </a>
            </div>
        );
    }

    // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself. docs/problem/remaining.md 21.
    return <iframe src={pdfUrl} title={filename} style={{ width: '100%', height: '100%', border: 'none', background: '#333' }} />;
};

export default AiPdfPreview;
