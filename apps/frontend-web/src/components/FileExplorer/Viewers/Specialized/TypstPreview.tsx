import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileType, Maximize2 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { TooLargeError, loadBytes } from './sciDoc/load';
import { TypstError, compileTypst } from './typst/typstClient';
import styles from './TypstPreview.module.css';

// Typst documents (.typ), compiled to SVG by typst.ts in a worker that is allowed `eval` (typst/typstRender.worker.ts)
// and shown as an image: an SVG in an <img> runs no script and loads nothing. Only the one file is compiled: no other
// file of the folder, no package from a registry, no network. The compiler, its wasm and its fonts live in
// /libs/typst/ and are not in git; without them the viewer says so.

interface TypstPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

type Tab = 'document' | 'source';
type Compiled = { key: string; url: string | null; pages: number; error: TypstError | null };

const TypstPreview: React.FC<TypstPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const [source, setSource] = useState<{ url: string; text: string | null; error: 'tooLarge' | 'failed' | null } | null>(null);
    const [tab, setTab] = useState<Tab>('document');
    const [fit, setFit] = useState(true);
    const [compiled, setCompiled] = useState<Compiled | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const bytes = await loadBytes(contentUrl, MAX_SOURCE_BYTES, controller.signal);
                if (!controller.signal.aborted) setSource({ url: contentUrl, text: new TextDecoder('utf-8').decode(bytes), error: null });
            } catch (e) {
                if (!controller.signal.aborted) setSource({ url: contentUrl, text: null, error: e instanceof TooLargeError ? 'tooLarge' : 'failed' });
            }
        })();
        return () => controller.abort();
    }, [contentUrl]);

    const text = source?.url === contentUrl ? source.text : null;
    useEffect(() => {
        if (text === null) return;
        let cancelled = false;
        let objectUrl: string | null = null;
        compileTypst(text).then(
            (svg) => {
                if (cancelled) return;
                objectUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
                setCompiled({ key: contentUrl, url: objectUrl, pages: (svg.match(/class="typst-page"/g) ?? []).length, error: null });
            },
            (e: unknown) => {
                if (!cancelled) setCompiled({ key: contentUrl, url: null, pages: 0, error: e instanceof TypstError ? e : new TypstError('stopped', [String(e)]) });
            },
        );
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [text, contentUrl]);

    if (!source || source.url !== contentUrl) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (text === null) return <StatusPane tone="error">{t(source.error === 'tooLarge' ? 'preview.sciDoc.typst.tooLarge' : 'preview.sciDoc.typst.failed', { mb: MAX_SOURCE_BYTES / 1048576 })}</StatusPane>;

    const current = compiled?.key === contentUrl ? compiled : null;
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <FileType size={16} />
                <span className="vw-bar-title">{filename}</span>
                {current?.url && current.pages > 0 && <span className="vw-bar-note">{t('preview.sciDoc.typst.pages', { n: current.pages })}</span>}
                <div className="vw-bar-actions">
                    {tab === 'document' && (
                        <button type="button" className={`ui-tab-btn ${fit ? 'is-active' : ''}`} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')} aria-pressed={fit} onClick={() => setFit((v) => !v)}>
                            <Maximize2 size={16} />
                        </button>
                    )}
                    <ViewModeTabs
                        active={tab}
                        items={[{ key: 'document', label: t('preview.sciDoc.typst.tabDocument') }, { key: 'source', label: t('preview.sciDoc.typst.tabSource') }]}
                        onChange={setTab}
                    />
                </div>
            </div>
            {tab === 'source' ? (
                <pre className="vw-scroll vw-code">{text}</pre>
            ) : !current ? (
                <StatusPane tone="loading">{t('preview.sciDoc.typst.compiling')}</StatusPane>
            ) : current.error ? (
                current.error.code === 'missing' ? (
                    <StatusPane tone="info">{t('preview.sciDoc.typst.missing')}</StatusPane>
                ) : current.error.code === 'stopped' ? (
                    <StatusPane tone="error">{t('preview.sciDoc.typst.stopped')}</StatusPane>
                ) : (
                    <div className="vw-scroll">
                        <div className="vw-note vw-note--ruled">{t('preview.sciDoc.typst.compileFailed')}</div>
                        <pre className={styles.messages}>{current.error.messages.join('\n')}</pre>
                    </div>
                )
            ) : (
                <div className={`vw-scroll ${styles.stage}`}>
                    <div className={styles.paper} data-theme="light">
                        <img className={`${styles.image} ${fit ? styles.fit : ''}`} src={current.url ?? undefined} alt={filename} />
                    </div>
                </div>
            )}
        </div>
    );
};

export default TypstPreview;
