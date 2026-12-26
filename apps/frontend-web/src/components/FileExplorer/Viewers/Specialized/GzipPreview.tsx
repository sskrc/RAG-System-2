import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileArchive } from 'lucide-react';
import { gunzipSync } from 'fflate';
import { formatSize, isBrowserViewableImage, isLikelyBinary } from '../../../../utils/fileUtils';
import { OPAQUE_BLOB_TYPE, rasterImageBlobType, svgDataUrl } from '../../../../utils/blobType';
import TextEditor from '../Code/TextEditor';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import type { PreviewViewerContext } from '../../Preview/previewTypes';
import { chooseViewer, resolveViewerProps, type ViewerDefinition } from '../Registry';
import { loadSniffTests } from '../sniffLoader';
import styles from './GzipPreview.module.css';
import { useContentUrl } from '../Common/ShareContext';

// Viewer for single-file gzip payloads (.gz, .svgz): decompress in the
// browser and hand the payload on by its inner name
// (architecture-review-viewer-sniff-2026-10-18.md). A viewer row that can
// draw from bytes in hand (`fromBytes`) takes it as the overlay would take the
// file itself, sniff included: `trace.vcd.gz` opens in the VCD viewer. Else
// it is shown as an image, as text, or offered as a download.
// Tarballs (.tar.gz/.tgz) and NIfTI volumes (.nii.gz) have kinds of their own.

interface GzipPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** What the overlay gives its viewers: the inner one gets it for the inner name. */
    context: PreviewViewerContext;
}

const MAX_DECOMPRESSED_TEXT = 32 * 1024 * 1024;

const innerNameOf = (filename: string) => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.svgz')) return filename.slice(0, -5) + '.svg';
    if (lower.endsWith('.gz')) return filename.slice(0, -3);
    return filename;
};

type InnerContent =
    | { kind: 'viewer'; viewer: ViewerDefinition; bytes: Uint8Array }
    | { kind: 'image'; url: string }
    | { kind: 'text'; text: string }
    | { kind: 'binary'; url: string; size: number };

const GzipPreview: React.FC<GzipPreviewProps> = ({ fileUuid, filename, shareToken, context }) => {
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [inner, setInner] = useState<InnerContent | null>(null);
    const objectUrlsRef = useRef<string[]>([]);

    const innerName = innerNameOf(filename);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setLoading(true);
        setError(null);
        setInner(null);

        (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const buffer = await res.arrayBuffer();
                if (signal.aborted) return;

                const decompressed = gunzipSync(new Uint8Array(buffer));
                const name = innerNameOf(filename);
                const ext = name.split('.').pop()?.toLowerCase() || '';

                if (chooseViewer(name, null, null).kind === 'needs-head') await loadSniffTests();
                if (signal.aborted) return;
                const choice = chooseViewer(name, null, decompressed);
                if (choice.kind === 'viewer' && choice.viewer.fromBytes) {
                    setInner({ kind: 'viewer', viewer: choice.viewer, bytes: decompressed });
                    return;
                }

                if (isBrowserViewableImage(name)) {
                    // An SVG as a blob: URL would be a page of the app once
                    // "open image in new tab" opened it (security-review-2026-10-06.md SR-40).
                    if (ext === 'svg') {
                        setInner({ kind: 'image', url: svgDataUrl(decompressed) });
                        return;
                    }
                    const url = URL.createObjectURL(new Blob([decompressed as BlobPart], { type: rasterImageBlobType(ext) }));
                    objectUrlsRef.current.push(url);
                    setInner({ kind: 'image', url });
                    return;
                }

                const sample = new TextDecoder('utf-8', { fatal: false }).decode(decompressed.subarray(0, 4096));
                if (!isLikelyBinary(sample) && decompressed.length <= MAX_DECOMPRESSED_TEXT) {
                    setInner({ kind: 'text', text: new TextDecoder('utf-8', { fatal: false }).decode(decompressed as BufferSource) });
                    return;
                }

                const url = URL.createObjectURL(new Blob([decompressed as BlobPart], { type: OPAQUE_BLOB_TYPE }));
                objectUrlsRef.current.push(url);
                setInner({ kind: 'binary', url, size: decompressed.length });
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        })();

        return () => controller.abort();
    }, [filename, contentUrl]);

    useEffect(() => () => {
        objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
        objectUrlsRef.current = [];
    }, []);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.gzip.decompressing')}</StatusPane>
        );
    }

    if (error || !inner) {
        return (
            <StatusPane tone="error">{error || t('preview.gzip.error')}</StatusPane>
        );
    }

    if (inner.kind === 'viewer') {
        const Inner = inner.viewer.component;
        return (
            <React.Suspense fallback={<StatusPane tone="loading">{t('preview.gzip.decompressing')}</StatusPane>}>
                <Inner {...resolveViewerProps(inner.viewer, { ...context, actualFilename: innerName })} bytes={inner.bytes} />
            </React.Suspense>
        );
    }

    if (inner.kind === 'image') {
        return (
            // The decompressed payload is the file's own pixels, so it gets a
            // media stage rather than the viewer canvas it used to sit on. That
            // is a deliberate change in the light theme: `.vw-stage` keeps the
            // fixed near-black ground in both themes, because an image is
            // judged against a constant. Height stays inline - the stage
            // carries no size of its own, and there is no `.vw-shell` above it
            // here to give it one.
            <div className={`vw-stage ${styles.imageStage}`}>
                <img src={inner.url} alt={innerName} className={styles.innerImage} />
            </div>
        );
    }

    if (inner.kind === 'text') {
        return (
            <TextEditor
                value={inner.text}
                onChange={() => {}}
                filename={innerName}
                // The text has no file of its own: its relative references
                // sit beside the .gz it came out of (SE-8 in security-review-2026-10-12.md).
                assetBaseFileUuid={fileUuid}
                shareToken={shareToken}
                readOnly
            />
        );
    }

    return (
        <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
            <FileArchive size={40} />
            <div className={styles.innerName}>{innerName}</div>
            <div className={styles.binaryNote}>
                {t('preview.gzip.binaryInner', { size: formatSize(inner.size) })}
            </div>
            <a
                href={inner.url}
                download={innerName}
                className={styles.downloadLink}
            >
                <Download size={16} />
                {t('preview.gzip.downloadDecompressed')}
            </a>
        </div>
    );
};

export default GzipPreview;
