import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileArchive } from 'lucide-react';
import { gunzipSync } from 'fflate';
import { buildContentUrl } from '../Common/fileUrls';
import { formatSize, isBrowserViewableImage, isLikelyBinary } from '../../../../utils/fileUtils';
import TextEditor from '../Code/TextEditor';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';

// Viewer for single-file gzip payloads (.gz, .svgz): decompress in the
// browser and hand the payload to the matching inline preview.
// Tarballs (.tar.gz/.tgz) stay with the archive viewer.

interface GzipPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

const MAX_DECOMPRESSED_TEXT = 32 * 1024 * 1024;

const innerNameOf = (filename: string) => {
    const lower = filename.toLowerCase();
    if (lower.endsWith('.svgz')) return filename.slice(0, -5) + '.svg';
    if (lower.endsWith('.gz')) return filename.slice(0, -3);
    return filename;
};

type InnerContent =
    | { kind: 'image'; url: string; mime: string }
    | { kind: 'text'; text: string }
    | { kind: 'binary'; url: string; size: number };

const GzipPreview: React.FC<GzipPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [inner, setInner] = useState<InnerContent | null>(null);
    const objectUrlsRef = useRef<string[]>([]);

    const innerName = innerNameOf(filename);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setInner(null);

        (async () => {
            try {
                const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                const buffer = await res.arrayBuffer();
                if (cancelled) return;

                const decompressed = gunzipSync(new Uint8Array(buffer));
                const name = innerNameOf(filename);
                const ext = name.split('.').pop()?.toLowerCase() || '';

                if (isBrowserViewableImage(name)) {
                    const mime = ext === 'svg' ? 'image/svg+xml'
                        : ext === 'png' ? 'image/png'
                        : ext === 'gif' ? 'image/gif'
                        : ext === 'webp' ? 'image/webp'
                        : ext === 'bmp' ? 'image/bmp'
                        : 'image/jpeg';
                    const url = URL.createObjectURL(new Blob([decompressed as BlobPart], { type: mime }));
                    objectUrlsRef.current.push(url);
                    setInner({ kind: 'image', url, mime });
                    return;
                }

                const sample = new TextDecoder('utf-8', { fatal: false }).decode(decompressed.subarray(0, 4096));
                if (!isLikelyBinary(sample) && decompressed.length <= MAX_DECOMPRESSED_TEXT) {
                    setInner({ kind: 'text', text: new TextDecoder('utf-8', { fatal: false }).decode(decompressed as BufferSource) });
                    return;
                }

                const url = URL.createObjectURL(new Blob([decompressed as BlobPart], { type: 'application/octet-stream' }));
                objectUrlsRef.current.push(url);
                setInner({ kind: 'binary', url, size: decompressed.length });
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();

        return () => { cancelled = true; };
    }, [fileUuid, shareToken, filename]);

    useEffect(() => () => {
        objectUrlsRef.current.forEach(url => URL.revokeObjectURL(url));
        objectUrlsRef.current = [];
    }, []);

    if (loading) {
        return (
            <StatusPane tone="loading">{t('preview.gzip.decompressing', '解凍中…')}</StatusPane>
        );
    }

    if (error || !inner) {
        return (
            <StatusPane tone="error">{error || t('preview.gzip.error', '解凍に失敗しました')}</StatusPane>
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
            <div className="vw-stage" style={{ height: '100%', padding: 'var(--space-6)' }}>
                <img src={inner.url} alt={innerName} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
            </div>
        );
    }

    if (inner.kind === 'text') {
        return (
            <TextEditor
                value={inner.text}
                onChange={() => {}}
                filename={innerName}
                readOnly
            />
        );
    }

    return (
        <div className="status-pane status-pane--filled status-pane--stacked status-pane--padded">
            <FileArchive size={40} />
            <div style={{ color: 'var(--text-primary)', fontWeight: 'var(--weight-semibold)' }}>{innerName}</div>
            <div style={{ fontSize: 'var(--text-3)' }}>
                {t('preview.gzip.binaryInner', '解凍後のファイルはバイナリです ({{size}})', { size: formatSize(inner.size) })}
            </div>
            <a
                href={inner.url}
                download={innerName}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--accent-primary)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', textDecoration: 'none' }}
            >
                <Download size={16} />
                {t('preview.gzip.downloadDecompressed', '解凍済みファイルをダウンロード')}
            </a>
        </div>
    );
};

export default GzipPreview;
