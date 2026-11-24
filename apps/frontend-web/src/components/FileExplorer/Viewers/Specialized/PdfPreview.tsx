import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, ExternalLink } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';
import { withPageFragment } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import styles from './PdfPreview.module.css';

// PDF preview backed by the browser's built-in PDF viewer. The backend serves
// the raw file as `application/pdf` with no Content-Disposition header, so an
// <iframe> pointed at the content URL renders in the native viewer with its own
// toolbar, search, zoom and printing — no Collabora round trip.
//
// Browsers without an internal viewer (mobile Chrome/Safari, and desktop
// builds where the user disabled it) would show a blank frame or start a
// download instead, so `navigator.pdfViewerEnabled` decides whether to embed;
// when it says no we offer the two paths that do work: a new tab, or download.
//
// A file outside the explorer (a conversation's, `isDetached`) is served as a
// sandboxed download, which the frame would save rather than show, and Chrome
// does not run its viewer in a sandboxed document: its bytes are read and the
// frame shows them from an object URL (chat-attachment-viewer-2026-11-24.md).

type DetachedPdf = { source: string; url: string } | { source: string; failed: true };

/** The bytes at `source` as an object URL of a PDF, for as long as `source` is shown; nothing without one. */
const usePdfObjectUrl = (source: string | null): DetachedPdf | null => {
    const [loaded, setLoaded] = useState<DetachedPdf | null>(null);
    useEffect(() => {
        if (!source) return undefined;
        let objectUrl: string | null = null;
        const controller = new AbortController();
        void (async () => {
            try {
                const bytes = await (await apiFetch(source, { signal: controller.signal })).arrayBuffer();
                objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
                setLoaded({ source, url: objectUrl });
            } catch {
                if (!controller.signal.aborted) setLoaded({ source, failed: true });
            }
        })();
        return () => {
            controller.abort();
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [source]);
    return source && loaded?.source === source ? loaded : null;
};

interface PdfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** The page to open at (an answer's source): the browser's viewer reads `#page=`. */
    page?: number;
}

const canEmbedPdf = () => {
    const enabled = (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
    // Older browsers predate the property; they all embedded PDFs fine.
    return enabled === undefined ? true : enabled;
};

const PdfPreview: React.FC<PdfPreviewProps> = ({ fileUuid, filename, shareToken, page }) => {
    const { t } = useTranslation();
    const { contentUrl, isDetached } = useFileUrls({ shareToken });
    const url = contentUrl(fileUuid);
    const detached = usePdfObjectUrl(isDetached(fileUuid) ? url : null);
    const frameUrl = withPageFragment(isDetached(fileUuid) && detached && 'url' in detached ? detached.url : url, page);

    if (!canEmbedPdf()) {
        return (
            <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
                <span>{t('preview.pdf.noBuiltInViewer')}</span>
                <div className={styles.fallbackLinks}>
                    <a
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.fallbackLink}
                    >
                        <ExternalLink size={14} />
                        {t('preview.openInNewTab')}
                    </a>
                    <a
                        href={url}
                        download={filename}
                        className={styles.fallbackLink}
                    >
                        <Download size={14} />
                        {t('preview.downloadFile')}
                    </a>
                </div>
            </div>
        );
    }

    if (isDetached(fileUuid) && !(detached && 'url' in detached)) {
        return detached
            ? <StatusPane tone="error">{t('preview.contentLoadFailed')}</StatusPane>
            : <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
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
        // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame — with any `sandbox` value, allow-same-origin included, the frame shows the blocked-document placeholder instead (measured with Chrome 139, 2026-09-13). The built-in viewer is isolated by the browser itself.
        <iframe
            src={frameUrl}
            title={filename}
            className="vw-paper-frame vw-paper-frame--fill"
        />
    );
};

export default PdfPreview;
