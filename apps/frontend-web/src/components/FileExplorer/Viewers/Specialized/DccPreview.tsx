import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { dccKindOf, loadDcc } from './dcc/load';
import type { DccDoc, DccImage } from './dcc/types';
import DccCurves from './DccCurves';
import DccGraph from './DccGraph';
import DccScene from './DccScene';
import DccTree from './DccTree';
import styles from './DccPreview.module.css';

// Previews of 3D and DCC files (Blender, USD, Alembic, Maya, Houdini,
// LightWave, MaterialX, Substance, Live2D): what the file holds as facts, as a
// tree, as a node graph or motion curves, and, where the shape can be
// rebuilt, in 3D. The readers are in `dcc/`.

interface DccPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'overview' | 'scene' | 'graph' | 'curves' | 'tree' | 'text';

/** Characters of the file's own text shown before the rest is cut. */
const MAX_TEXT = 300_000;

const Thumbnail: React.FC<{ image: DccImage }> = ({ image }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const ctx = ref.current?.getContext('2d');
        if (!ctx) return;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
    }, [image]);
    return <canvas ref={ref} width={image.width} height={image.height} className={styles.thumbnail} />;
};

const DccPreview: React.FC<DccPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const kind = dccKindOf(filename);
    const key = `${contentUrl}|${filename}`;
    const [result, setResult] = useState<{ key: string; doc?: DccDoc; error?: string } | null>(null);
    const [picked, setPicked] = useState<{ key: string; tab: Tab } | null>(null);

    useEffect(() => {
        if (!kind) return undefined;
        const controller = new AbortController();
        loadDcc(kind, contentUrl, controller.signal)
            .then((loaded) => {
                if (!controller.signal.aborted) setResult({ key, doc: loaded });
            })
            .catch((e: unknown) => {
                if (!controller.signal.aborted) setResult({ key, error: e instanceof Error ? e.message : String(e) });
            });
        return () => controller.abort();
    }, [contentUrl, kind, key]);

    const current = result?.key === key ? result : null;
    const doc = current?.doc ?? null;
    const error = kind ? (current?.error ?? null) : t('preview.dcc.unsupported');
    const firstTab: Tab = doc?.scene ? 'scene' : doc?.graphs ? 'graph' : doc?.curves ? 'curves' : 'overview';
    const tab = picked?.key === key ? picked.tab : firstTab;
    const setTab = (next: Tab) => setPicked({ key, tab: next });

    const tabs = useMemo(() => {
        if (!doc) return [];
        const items: { key: Tab; label: string }[] = [{ key: 'overview', label: t('preview.dcc.tab.overview') }];
        if (doc.scene) items.push({ key: 'scene', label: t('preview.dcc.tab.scene') });
        if (doc.graphs) items.push({ key: 'graph', label: t('preview.dcc.tab.graph') });
        if (doc.curves) items.push({ key: 'curves', label: t('preview.dcc.tab.curves') });
        if (doc.tree) items.push({ key: 'tree', label: t('preview.dcc.tab.tree') });
        if (doc.text) items.push({ key: 'text', label: t('preview.dcc.tab.text') });
        return items;
    }, [doc, t]);

    if (error) return <StatusPane tone="error">{t('preview.dcc.error', { message: error })}</StatusPane>;
    if (!doc) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div ref={rootRef} className="vw-shell vw-ground">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{doc.format}</span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} items={tabs} onChange={setTab} stretch={narrow} />
                </div>
            </div>
            {tab === 'overview' && (
                <div className={`vw-scroll ${styles.body}`}>
                    <div className={styles.stack}>
                        <div className="vw-card">
                            <div className="vw-kv">
                                {doc.fields.map((f, i) => (
                                    <React.Fragment key={`${f.key}-${i}`}>
                                        <span className="vw-kv-key">{t(`preview.dcc.field.${f.key}`)}</span>
                                        <span className="vw-kv-value">{f.value}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        </div>
                        {doc.notes.map((n) => (
                            <p key={n.key} className={styles.note}>{t(`preview.dcc.note.${n.key}`, { count: n.count })}</p>
                        ))}
                        {doc.thumbnail && (
                            <div className="vw-card">
                                <div className="vw-card-label">{t('preview.dcc.thumbnail')}</div>
                                <Thumbnail image={doc.thumbnail} />
                            </div>
                        )}
                        {doc.lists?.map((list) => (
                            <div key={list.key} className="vw-card">
                                <div className="vw-card-label">{t(`preview.dcc.list.${list.key}`)} ({list.items.length})</div>
                                <ul className={styles.list}>
                                    {list.items.slice(0, 500).map((item, i) => <li key={i} className={styles.listItem}>{item}</li>)}
                                </ul>
                            </div>
                        ))}
                    </div>
                </div>
            )}
            {tab === 'scene' && doc.scene && <DccScene object={doc.scene} />}
            {tab === 'graph' && doc.graphs && <DccGraph graphs={doc.graphs} />}
            {tab === 'curves' && doc.curves && <DccCurves curves={doc.curves} />}
            {tab === 'tree' && doc.tree && (
                <div className={`vw-scroll ${styles.body}`}>
                    <div className={styles.treeTitle}>{t(`preview.dcc.tree.${doc.tree.title}`)}</div>
                    <DccTree nodes={doc.tree.nodes} />
                </div>
            )}
            {tab === 'text' && doc.text && (
                <div className={`vw-scroll ${styles.body}`}>
                    <pre className={styles.raw}>{doc.text.length > MAX_TEXT ? `${doc.text.slice(0, MAX_TEXT)}\n…` : doc.text}</pre>
                </div>
            )}
        </div>
    );
};

export default DccPreview;
