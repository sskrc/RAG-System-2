import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Network } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { TooLargeError, loadBytes } from './sciDoc/load';
import styles from './D2Preview.module.css';

// D2 diagrams (.d2), laid out and drawn by @terrastruct/d2 (the D2 compiler as WebAssembly, in a blob worker).
// The SVG is styled by its own <style> element and carries its own fonts, which the app's SVG sanitizer
// removes (it keeps geometry only). So it is shown as an image: an SVG in an <img> runs no script, loads
// nothing outside, and keeps its stylesheet.

interface D2PreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** The compiler reports a list of `{range, errmsg}` as JSON text; the messages are what the reader needs. */
const errorText = (message: string): string => {
    try {
        const list: unknown = JSON.parse(message);
        if (Array.isArray(list)) return list.map((x) => (x && typeof x === 'object' && 'errmsg' in x ? String((x as { errmsg: unknown }).errmsg) : '')).filter(Boolean).join('\n') || message;
    } catch { /* plain text */ }
    return message;
};

type Tab = 'diagram' | 'source';
type Layout = 'dagre' | 'elk';
type Rendered = { key: string; svgUrl: string | null; error: string | null };

const D2Preview: React.FC<D2PreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const [source, setSource] = useState<{ url: string; text: string | null; error: string | null } | null>(null);
    const [tab, setTab] = useState<Tab>('diagram');
    const [layout, setLayout] = useState<Layout>('dagre');
    const [fit, setFit] = useState(true);
    const [rendered, setRendered] = useState<Rendered | null>(null);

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
    const renderKey = `${contentUrl}|${layout}`;
    useEffect(() => {
        if (text === null) return;
        let cancelled = false;
        let objectUrl: string | null = null;
        let d2: { dispose(): Promise<void> } | null = null;
        (async () => {
            try {
                const { D2 } = await import('@terrastruct/d2');
                const engine = new D2();
                d2 = engine;
                const svg = await engine.renderSVG(text, { layout, pad: 32 });
                if (cancelled) return;
                objectUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
                setRendered({ key: renderKey, svgUrl: objectUrl, error: null });
            } catch (e) {
                if (!cancelled) setRendered({ key: renderKey, svgUrl: null, error: errorText(e instanceof Error ? e.message : String(e)) });
            } finally {
                void d2?.dispose().catch(() => undefined);
            }
        })();
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [text, layout, renderKey]);

    if (!source || source.url !== contentUrl) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (text === null) return <StatusPane tone="error">{t(source.error === 'tooLarge' ? 'preview.sciDoc.d2.tooLarge' : 'preview.sciDoc.d2.failed', { mb: MAX_SOURCE_BYTES / 1048576 })}</StatusPane>;

    const current = rendered?.key === renderKey ? rendered : null;
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Network size={16} />
                <span className="vw-bar-title">{filename}</span>
                <div className="vw-bar-actions">
                    {tab === 'diagram' && (
                        <>
                            <ViewModeTabs
                                active={layout}
                                items={[{ key: 'dagre', label: 'dagre' }, { key: 'elk', label: 'ELK' }]}
                                onChange={setLayout}
                            />
                            <button type="button" className={`ui-tab-btn ${fit ? 'is-active' : ''}`} aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')} aria-pressed={fit} onClick={() => setFit((v) => !v)}>
                                <Maximize2 size={16} />
                            </button>
                        </>
                    )}
                    <ViewModeTabs
                        active={tab}
                        items={[{ key: 'diagram', label: t('preview.sciDoc.d2.tabDiagram') }, { key: 'source', label: t('preview.sciDoc.d2.tabSource') }]}
                        onChange={setTab}
                    />
                </div>
            </div>
            {tab === 'source' ? (
                <pre className="vw-scroll vw-code">{text}</pre>
            ) : !current ? (
                <StatusPane tone="loading">{t('preview.sciDoc.d2.rendering')}</StatusPane>
            ) : current.error !== null ? (
                <StatusPane tone="error">{t('preview.sciDoc.d2.renderFailed', { detail: current.error })}</StatusPane>
            ) : (
                <div className={`vw-scroll ${styles.stage}`}>
                    <div className={styles.paper} data-theme="light">
                        <img className={`${styles.image} ${fit ? styles.fit : ''}`} src={current.svgUrl ?? undefined} alt={filename} />
                    </div>
                </div>
            )}
        </div>
    );
};

export default D2Preview;
