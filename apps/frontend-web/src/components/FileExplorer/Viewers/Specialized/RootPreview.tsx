import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, FileBox, Folder } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { formatSize } from '../../../../utils/fileUtils';
import { useElementSize } from '../Common/useElementWidth';
import { useFileUrls } from '../Common/ShareContext';
import { DataEngineError } from './dataEngine/tableSource';
import type { RootFile } from 'jsroot/io';
import type { RootNode } from './dataEngine/rootFile';
import styles from './RootPreview.module.css';

// CERN ROOT files: the keys as a tree (folders open on click), histograms, profiles, graphs and canvases drawn
// by jsroot, trees listed by their branches, anything else as a dump of its members. jsroot is loaded when a
// ROOT file is opened (a lazy chunk). Functions drawn from a formula and tree selectors are left out because
// they need `new Function` (dataEngine/rootFile.ts).

interface RootPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Shown =
    | { kind: 'draw'; object: unknown; option: string }
    | { kind: 'tree'; rows: Array<[string, string]> }
    | { kind: 'dump'; text: string; formulaOnly: boolean };

/** The size of the drawing area, rounded so a few pixels of layout shift do not redraw the whole picture. */
const BUCKET = 32;

const RootPreview: React.FC<RootPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const [file, setFile] = useState<RootFile | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [top, setTop] = useState<RootNode[]>([]);
    const [children, setChildren] = useState<Record<string, RootNode[]>>({});
    const [open, setOpen] = useState<Set<string>>(new Set());
    const [selected, setSelected] = useState<RootNode | null>(null);
    const [shown, setShown] = useState<Shown | null>(null);
    const [shownError, setShownError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const stage = useRef<HTMLDivElement>(null);
    const { width, height } = useElementSize(stage);
    const sizeKey = `${Math.round(width / BUCKET)}x${Math.round(height / BUCKET)}`;
    const sized = width > 0 && height > 0;

    useEffect(() => {
        const controller = new AbortController();
        setFile(null);
        setError(null);
        setTop([]);
        setChildren({});
        setOpen(new Set());
        setSelected(null);
        setShown(null);
        (async () => {
            try {
                const lib = await import('./dataEngine/rootFile');
                const opened = await lib.openRoot(contentUrl, filename, controller.signal);
                if (controller.signal.aborted) return;
                const nodes = lib.topNodes(opened);
                setFile(opened);
                setTop(nodes);
                setSelected(nodes.find((n) => lib.isDrawable(n.className)) ?? null);
            } catch (e) {
                if (controller.signal.aborted) return;
                setError(e instanceof DataEngineError ? t('preview.dataEngine.errors.notRoot') : t('preview.dataEngine.errors.generic'));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, t]);

    useEffect(() => {
        if (!file || !selected || selected.isDirectory) return;
        let cancelled = false;
        setBusy(true);
        setShownError(null);
        (async () => {
            try {
                const lib = await import('./dataEngine/rootFile');
                const object = await file.readObject(selected.path);
                if (cancelled) return;
                if (lib.isTree(selected.className)) setShown({ kind: 'tree', rows: lib.describeTree(object) });
                else if (lib.isDrawable(selected.className) && !lib.isFormulaOnly(object)) {
                    setShown({ kind: 'draw', object: lib.withoutFormulas(object), option: lib.drawOption(selected.className) });
                } else setShown({ kind: 'dump', text: lib.dumpObject(object), formulaOnly: lib.isFormulaOnly(object) });
            } catch (e) {
                if (!cancelled) setShownError(e instanceof Error ? e.message : String(e));
            } finally {
                if (!cancelled) setBusy(false);
            }
        })();
        return () => { cancelled = true; };
    }, [file, selected]);

    const drawn = shown?.kind === 'draw' ? shown : null;
    useEffect(() => {
        const target = stage.current;
        if (!drawn || !target || !sized) return;
        let cancelled = false;
        (async () => {
            try {
                const { draw, cleanup } = await import('jsroot/draw');
                if (cancelled) return;
                cleanup(target);
                await draw(target, drawn.object, drawn.option);
            } catch (e) {
                if (!cancelled) setShownError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => {
            cancelled = true;
            void import('jsroot/draw').then(({ cleanup }) => cleanup(target));
        };
        // `sizeKey` is the box rounded to a bucket: jsroot lays the picture out to the box it finds, so it draws again when that changes.
    }, [drawn, sized, sizeKey]);

    const toggle = async (node: RootNode) => {
        if (open.has(node.path)) {
            setOpen((prev) => { const next = new Set(prev); next.delete(node.path); return next; });
            return;
        }
        if (file && !children[node.path]) {
            const lib = await import('./dataEngine/rootFile');
            const list = await lib.childNodes(file, node);
            setChildren((prev) => ({ ...prev, [node.path]: list }));
        }
        setOpen((prev) => new Set(prev).add(node.path));
    };

    const renderNodes = (nodes: RootNode[], depth: number): React.ReactNode =>
        nodes.map((node) => (
            <React.Fragment key={node.path}>
                <button
                    className={`vw-row${selected?.path === node.path ? ' is-active' : ''} ${styles.keyButton}`}
                    // Folders get their indentation from the depth; the number is computed, not a fixed size.
                    style={{ paddingLeft: `calc(var(--space-4) + ${depth} * var(--space-6))` }}
                    onClick={() => (node.isDirectory ? void toggle(node) : setSelected(node))}
                    aria-expanded={node.isDirectory ? open.has(node.path) : undefined}
                >
                    {node.isDirectory ? (open.has(node.path) ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
                    {node.isDirectory ? <Folder size={16} /> : <FileBox size={16} />}
                    <span className="vw-row-name">{node.name}</span>
                    <span className={styles.keyClass}>{node.className}</span>
                </button>
                {node.isDirectory && open.has(node.path) && renderNodes(children[node.path] ?? [], depth + 1)}
            </React.Fragment>
        ));

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!file) return <StatusPane tone="loading">{t('preview.dataEngine.reading')}</StatusPane>;

    return (
        <div className="vw-shell vw-shell--row">
            <div className={`vw-panel vw-panel--left vw-panel--stack ${styles.keysPanel}`}>
                <div className={`vw-scroll ${styles.keyList}`}>
                    {top.length === 0 ? <StatusPane tone="info" filled={false}>{t('preview.dataEngine.noKeys')}</StatusPane> : renderNodes(top, 0)}
                </div>
            </div>
            <div className={styles.content}>
                <div className="vw-bar">
                    <FileBox size={16} />
                    <span className="vw-bar-title">{filename}</span>
                    {selected && !selected.isDirectory && (
                        <span className="vw-bar-note">{selected.name};{selected.cycle} · {selected.className} · {formatSize(selected.size)}</span>
                    )}
                </div>
                {selected?.title && !selected.isDirectory && <div className={styles.title}>{selected.title}</div>}
                {shownError && <StatusPane tone="error">{shownError}</StatusPane>}
                {busy && <StatusPane tone="loading" overlay />}
                {!selected && !shownError && <StatusPane tone="info" filled={false}>{t('preview.dataEngine.selectKey')}</StatusPane>}
                {/* The drawing area stays mounted so its size is known when the next picture needs it. */}
                <div ref={stage} className={`${styles.stage} ${drawn ? '' : styles.stageHidden}`} data-theme="light" />
                {shown?.kind === 'tree' && (
                    <div className={`vw-scroll ${styles.info}`}>
                        <div className="vw-notice-bar"><span>{t('preview.dataEngine.treeNotDrawn')}</span></div>
                        <section className="vw-card">
                            <div className="vw-kv">
                                {shown.rows.map(([key, value], i) => (
                                    <React.Fragment key={i}>
                                        <span className="vw-kv-key">{key.startsWith('branch:') ? key.slice(7) : t(`preview.dataEngine.root.${key}`)}</span>
                                        <span className={styles.kvValue}>{value}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        </section>
                    </div>
                )}
                {shown?.kind === 'dump' && (
                    <div className={`vw-scroll ${styles.info}`}>
                        <div className="vw-notice-bar"><span>{t(shown.formulaOnly ? 'preview.dataEngine.formulaOnly' : 'preview.dataEngine.notDrawn')}</span></div>
                        <pre className="vw-code">{shown.text}</pre>
                    </div>
                )}
            </div>
        </div>
    );
};

export default RootPreview;
