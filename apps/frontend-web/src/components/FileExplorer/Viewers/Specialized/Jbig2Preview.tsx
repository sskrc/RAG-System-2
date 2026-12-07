import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileImage } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { formatSize } from '../../../../utils/fileUtils';
import { useArtifact } from './devArtifact/useArtifact';
import { SEGMENT_NAMES, parseJbig2, type Jbig2Doc } from './jbig2/parse';
import styles from './Jbig2Preview.module.css';

// JBIG2 (.jb2 .jbig2): each page wrapped as a JBIG2 image in a small PDF and shown by the browser's
// own PDF viewer, which decodes it; the pages and segments are listed beside it. Without a built-in
// viewer (phones) the converted PDF is offered as a download.

interface Jbig2PreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;
const MAX_SEGMENT_ROWS = 400;

const parse = (bytes: Uint8Array) => parseJbig2(bytes);

const canEmbedPdf = (): boolean => {
    const enabled = (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
    return enabled === undefined ? true : enabled;
};

/** The converted PDF as an object URL, for as long as the document is shown. */
function usePdfUrl(doc: Jbig2Doc | null): string | null {
    const [made, setMade] = useState<{ doc: Jbig2Doc; url: string } | null>(null);
    useEffect(() => {
        if (!doc) return;
        let url: string | null = null;
        let cancelled = false;
        void Promise.resolve().then(() => {
            if (cancelled) return;
            url = URL.createObjectURL(new Blob([doc.pdf as BlobPart], { type: 'application/pdf' }));
            setMade({ doc, url });
        });
        return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
    }, [doc]);
    return made && made.doc === doc ? made.url : null;
}

const Jbig2Preview: React.FC<Jbig2PreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useArtifact(url, MAX_BYTES, parse);
    const doc = state.status === 'ready' ? state.value : null;
    const pdfUrl = usePdfUrl(doc);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.jbig2.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!doc) return null;
    const embed = canEmbedPdf();
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <FileImage size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.smallFormats.jbig2.summary', { pages: doc.pages.length, segments: doc.segments.length })}</span>
                {pdfUrl && (
                    <div className="vw-bar-actions">
                        <a href={pdfUrl} download={`${filename.replace(/\.[^.]+$/, '')}.pdf`} className={styles.download}>
                            <Download size={14} />{t('preview.smallFormats.jbig2.downloadPdf')}
                        </a>
                    </div>
                )}
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            <div className={styles.split}>
                <div className={styles.frame}>
                    {embed && pdfUrl && (
                        // no-sandbox: Chrome refuses to instantiate its PDF viewer inside a sandboxed frame (the same reason as PdfPreview); the document is a PDF this viewer built from the file's own bytes, shown from an object URL.
                        <iframe src={pdfUrl} title={filename} className="vw-paper-frame vw-paper-frame--fill" />
                    )}
                    {!embed && <StatusPane tone="info">{t('preview.smallFormats.jbig2.noViewer')}</StatusPane>}
                </div>
                <aside className={styles.info}>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>{t('preview.smallFormats.jbig2.col.page')}</th>
                            <th>{t('preview.smallFormats.jbig2.col.size')}</th>
                            <th>{t('preview.smallFormats.jbig2.col.resolution')}</th>
                        </tr></thead>
                        <tbody>
                            {doc.pages.map(p => (
                                <tr key={p.number}>
                                    <td>{p.number}</td>
                                    <td>{p.width} × {p.height}</td>
                                    <td>{p.xres && p.yres ? `${Math.round(p.xres * 0.0254)} × ${Math.round(p.yres * 0.0254)} dpi` : '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>#</th>
                            <th>{t('preview.smallFormats.jbig2.col.segment')}</th>
                            <th>{t('preview.smallFormats.jbig2.col.page')}</th>
                            <th>{t('preview.smallFormats.jbig2.col.bytes')}</th>
                        </tr></thead>
                        <tbody>
                            {doc.segments.slice(0, MAX_SEGMENT_ROWS).map(s => (
                                <tr key={s.number}>
                                    <td>{s.number}</td>
                                    <td className={styles.type}>{SEGMENT_NAMES[s.type] ?? s.type}</td>
                                    <td>{s.page || '—'}</td>
                                    <td>{formatSize(s.data.length)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {doc.segments.length > MAX_SEGMENT_ROWS && <div className="vw-note">{t('preview.smallFormats.rowsShown', { shown: MAX_SEGMENT_ROWS, total: doc.segments.length })}</div>}
                </aside>
            </div>
        </div>
    );
};

export default Jbig2Preview;
