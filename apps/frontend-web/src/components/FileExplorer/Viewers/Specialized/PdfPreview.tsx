import React from 'react';
import { useTranslation } from 'react-i18next';
import { Download, ExternalLink } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';

// PDF preview backed by the browser's built-in PDF viewer. The backend serves
// the raw file as `application/pdf` with no Content-Disposition header, so an
// <iframe> pointed at the content URL renders in the native viewer with its own
// toolbar, search, zoom and printing — no Collabora round trip.
//
// Browsers without an internal viewer (mobile Chrome/Safari, and desktop
// builds where the user disabled it) would show a blank frame or start a
// download instead, so `navigator.pdfViewerEnabled` decides whether to embed;
// when it says no we offer the two paths that do work: a new tab, or download.

interface PdfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

const canEmbedPdf = () => {
    const enabled = (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
    // Older browsers predate the property; they all embedded PDFs fine.
    return enabled === undefined ? true : enabled;
};

const PdfPreview: React.FC<PdfPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);

    if (!canEmbedPdf()) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
                <span>{t('preview.pdf.noBuiltInViewer', 'このブラウザは PDF の埋め込み表示に対応していません')}</span>
                <div style={{ display: 'flex', gap: 'var(--space-6)' }}>
                    <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', textDecoration: 'none' }}
                    >
                        <ExternalLink size={14} />
                        {t('preview.openInNewTab', '新しいタブで開く')}
                    </a>
                    <a
                        href={url}
                        download={filename}
                        style={{ color: 'var(--accent-primary)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)', textDecoration: 'none' }}
                    >
                        <Download size={14} />
                        {t('preview.downloadFile', 'ダウンロード')}
                    </a>
                </div>
            </div>
        );
    }

    return (
        // `.vw-paper-frame` is the frame class for somebody else's document: it
        // carries the width, the missing border and the page ground, and
        // `--fill` is the variant that fills a viewer rather than sizing itself
        // from its content.
        //
        // The ground only shows for the instant before Chrome's own viewer
        // paints, because that viewer draws everything inside the frame - its
        // grey mat, the page, its toolbar - and follows the browser's own
        // setting, which we cannot read. The hand-written #333 was an attempt to
        // guess that mat, so there is nothing here for it to stay in step with.
        //
        // The justification below has to stay on the line directly above the
        // tag: iframeSandbox.test.ts reads `lines[line - 1]` and nothing else,
        // so a comment slipped in between silently unjustifies the frame.
        // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself. docs/problem/remaining.md 21.
        <iframe
            src={url}
            title={filename}
            className="vw-paper-frame vw-paper-frame--fill"
        />
    );
};

export default PdfPreview;
