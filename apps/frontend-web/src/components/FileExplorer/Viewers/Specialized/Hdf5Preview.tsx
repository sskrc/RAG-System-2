import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Database, Folder, Table2 } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import DatasetView from './DatasetView';
import { MAX_H5_BYTES, attrRows, childrenOf, datasetOf, describeDataset, entityAt, openH5, type H5Source, type NodeEntry } from './hdf5/h5io';
import { flavorOf, insightOf, type Hdf5Flavor, type Insight } from './hdf5/insight';
import { TooLargeError, loadBytes } from './sciDoc/load';
import { useFileUrls } from '../Common/ShareContext';
import styles from './Hdf5Preview.module.css';

// HDF5 and the formats on it: NWB, SNIRF, AnnData (.h5ad), Loom, Nanopore .fast5, NetCDF-4, CGNS, MAT v7.3,
// Imaris (.ims), EEGLAB v7.3 (.set) and any .h5 / .hdf5. The tree of groups and datasets is on the left;
// the right shows the format's own facts and tables at the root, and attributes and a plot for a node.
// h5wasm holds the file in memory, so a file over MAX_H5_BYTES is refused before it is downloaded.

interface Hdf5PreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
    fileSizeBytes?: number;
}

type Loaded =
    | { key: string; ok: true; src: H5Source; flavor: Hdf5Flavor; insight: Insight; size: number }
    | { key: string; ok: false; code: 'tooLarge' | 'open' | 'failed'; detail?: string };

const TreeRows: React.FC<{
    src: H5Source;
    path: string;
    depth: number;
    open: ReadonlySet<string>;
    selected: string;
    onPick: (entry: NodeEntry) => void;
}> = ({ src, path, depth, open, selected, onPick }) => {
    const { t } = useTranslation();
    const children = useMemo(() => childrenOf(src, path), [src, path]);
    return (
        <>
            {children.entries.map((entry) => {
                const isOpen = open.has(entry.path);
                const note = entry.kind === 'dataset' ? [entry.shape?.length ? entry.shape.join('×') : '', entry.type].filter(Boolean).join(' ') : entry.label;
                return (
                    <React.Fragment key={entry.path}>
                        <button
                            type="button"
                            className={`vw-row ${styles.node}`}
                            aria-pressed={selected === entry.path}
                            aria-expanded={entry.kind === 'group' ? isOpen : undefined}
                            style={{ paddingLeft: `calc(var(--space-3) + ${depth} * var(--space-5))` }}
                            onClick={() => onPick(entry)}
                            title={entry.path}
                        >
                            <span className={styles.chevron}>
                                {entry.kind === 'group' ? (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
                            </span>
                            {entry.kind === 'group' ? <Folder size={14} /> : <Database size={14} />}
                            <span className={`ui-text-ellipsis ${styles.nodeName}`}>{entry.name}</span>
                            {note && <span className={`ui-text-ellipsis ${styles.nodeNote}`}>{note}</span>}
                        </button>
                        {entry.kind === 'group' && isOpen && (
                            <TreeRows src={src} path={entry.path} depth={depth + 1} open={open} selected={selected} onPick={onPick} />
                        )}
                    </React.Fragment>
                );
            })}
            {children.more > 0 && <div className={styles.more}>{t('preview.sciDoc.h5.moreChildren', { n: children.more.toLocaleString() })}</div>}
        </>
    );
};

const AttrTable: React.FC<{ src: H5Source; path: string }> = ({ src, path }) => {
    const { t } = useTranslation();
    const rows = useMemo(() => attrRows(src, path), [src, path]);
    if (rows.length === 0) return null;
    return (
        <div>
            <div className="vw-section">{t('preview.sciDoc.h5.attributes')}</div>
            <div className={styles.tableWrap}>
                <table className="vw-table">
                    <thead><tr><th>{t('preview.sciDoc.h5.colName')}</th><th>{t('preview.sciDoc.h5.colType')}</th><th>{t('preview.sciDoc.h5.colShape')}</th><th>{t('preview.sciDoc.h5.colValue')}</th></tr></thead>
                    <tbody>
                        {rows.map((r) => (
                            <tr key={r.name}><td>{r.name}</td><td>{r.type}</td><td>{r.shape}</td><td className={styles.attrValue}>{r.value}</td></tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
};

const InsightPane: React.FC<{ insight: Insight; onOpen: (path: string) => void }> = ({ insight, onOpen }) => {
    const { t } = useTranslation();
    const [tableId, setTableId] = useState(insight.tables[0]?.id ?? '');
    const spec = insight.tables.find((x) => x.id === tableId) ?? insight.tables[0];
    const table = useMemo(() => {
        if (!spec) return null;
        try { return { data: spec.read() }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [spec]);
    return (
        <>
            {insight.facts.length === 0 && insight.links.length === 0 && !spec && <div className="vw-note">{t('preview.sciDoc.h5.openFirst')}</div>}
            {insight.facts.length > 0 && (
                <div className="vw-kv">
                    {insight.facts.flatMap((f) => [<span key={`${f.key}-k`} className="vw-kv-key">{f.key}</span>, <span key={`${f.key}-v`} className="vw-kv-value">{f.value}</span>])}
                </div>
            )}
            {insight.links.length > 0 && (
                <div>
                    <div className="vw-section">{t('preview.sciDoc.h5.openFirst')}</div>
                    <div className={styles.links}>
                        {insight.links.map((l) => (
                            <button key={l.path} type="button" className={`vw-row ${styles.link}`} onClick={() => onOpen(l.path)}>{l.label}</button>
                        ))}
                    </div>
                </div>
            )}
            {spec && (
                <div>
                    <div className="vw-section"><Table2 size={14} />{t('preview.sciDoc.h5.tables')}</div>
                    {insight.tables.length > 1 && (
                        <ViewModeTabs active={spec.id} items={insight.tables.map((x) => ({ key: x.id, label: x.label }))} onChange={setTableId} />
                    )}
                    {table && 'error' in table && <div className="vw-note">{t('preview.sciDoc.h5.tableFailed')}</div>}
                    {table && 'data' in table && table.data && (
                        <>
                            <div className={styles.tableWrap}>
                                <table className="vw-table vw-table--grid">
                                    <thead><tr>{table.data.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                                    <tbody>{table.data.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                                </table>
                            </div>
                            {table.data.blocked && table.data.blocked.length > 0 && <div className="vw-note">{t('preview.sciDoc.h5.blockedColumns', { filters: table.data.blocked.join(', ') })}</div>}
                            {table.data.cut && <div className="vw-note">{t('preview.sciDoc.h5.firstRows', { n: table.data.rows.length, total: table.data.total.toLocaleString() })}</div>}
                        </>
                    )}
                </div>
            )}
        </>
    );
};

const Hdf5Preview: React.FC<Hdf5PreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, fileSizeBytes }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const key = `${contentUrl}|${filename}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [selected, setSelected] = useState('/');
    const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
    const shell = useRef<HTMLDivElement>(null);
    const width = useElementWidth(shell);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const tooBig = fileSizeBytes !== undefined && fileSizeBytes > MAX_H5_BYTES;

    useEffect(() => {
        if (tooBig) return;
        const controller = new AbortController();
        let opened: H5Source | null = null;
        (async () => {
            try {
                const bytes = await loadBytes(contentUrl, MAX_H5_BYTES, controller.signal);
                const src = await openH5(bytes);
                opened = src;
                if (controller.signal.aborted) { src.close(); return; }
                const flavor = flavorOf(filename, src);
                setSelected('/');
                setOpen(new Set());
                setLoaded({ key, ok: true, src, flavor, insight: insightOf(flavor, src, bytes), size: bytes.length });
            } catch (e) {
                if (controller.signal.aborted) return;
                if (e instanceof TooLargeError) setLoaded({ key, ok: false, code: 'tooLarge' });
                else if (e instanceof Error && e.name === 'H5Error') setLoaded({ key, ok: false, code: 'open', detail: e.message });
                else setLoaded({ key, ok: false, code: 'failed', detail: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => {
            controller.abort();
            opened?.close();
        };
    }, [contentUrl, filename, key, tooBig]);

    const current = loaded?.key === key ? loaded : null;
    const mb = Math.round(MAX_H5_BYTES / 1048576);
    if (tooBig) return <StatusPane tone="error">{t('preview.sciDoc.h5.tooLarge', { mb })}</StatusPane>;
    if (!current) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (!current.ok) {
        return <StatusPane tone="error">{current.code === 'tooLarge' ? t('preview.sciDoc.h5.tooLarge', { mb }) : current.code === 'open' ? t('preview.sciDoc.h5.notHdf5') : t('preview.sciDoc.h5.openFailed', { detail: current.detail ?? '' })}</StatusPane>;
    }

    const { src, flavor, insight } = current;
    const pick = (entry: NodeEntry) => {
        setSelected(entry.path);
        if (entry.kind !== 'group') return;
        setOpen((prev) => {
            const next = new Set(prev);
            if (next.has(entry.path)) next.delete(entry.path); else next.add(entry.path);
            return next;
        });
    };
    const openPath = (path: string) => {
        // expand every group on the way so the node shows in the tree
        const parts = path.split('/').filter(Boolean);
        setOpen((prev) => {
            const next = new Set(prev);
            for (let i = 1; i < parts.length; i++) next.add(`/${parts.slice(0, i).join('/')}`);
            return next;
        });
        setSelected(path);
    };

    const selectedDataset = selected !== '/' ? datasetOf(src, selected) : null;
    const selectedInfo = selectedDataset ? describeDataset(selectedDataset) : null;
    const isGroup = selected === '/' || (entityAt(src, selected) as { type?: string } | null)?.type === 'Group';

    return (
        <div ref={shell} className="vw-shell">
            <div className="vw-bar">
                <Database size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.sciDoc.h5.flavor.${flavor}`)}</span>
            </div>
            <div className={`${styles.body} ${narrow ? styles.bodyNarrow : ''}`}>
                <div className={`vw-panel vw-panel--left vw-panel--wide ${styles.tree} ${narrow ? styles.treeNarrow : ''}`}>
                    <button type="button" className={`vw-row ${styles.node}`} aria-pressed={selected === '/'} onClick={() => setSelected('/')}>
                        <span className={styles.chevron} />
                        <Folder size={14} />
                        <span className={`ui-text-ellipsis ${styles.nodeName}`}>/</span>
                    </button>
                    <TreeRows src={src} path="/" depth={0} open={open} selected={selected} onPick={pick} />
                </div>
                <div className={styles.detail}>
                    <h3 className={styles.path}>{selected}</h3>
                    {selected === '/' && <InsightPane insight={insight} onOpen={openPath} />}
                    {selectedInfo && (
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.sciDoc.h5.colShape')}</span>
                            <span className="vw-kv-value">{selectedInfo.shape.length ? selectedInfo.shape.join(' × ') : t('preview.sciDoc.h5.scalar')}</span>
                            <span className="vw-kv-key">{t('preview.sciDoc.h5.colType')}</span>
                            <span className="vw-kv-value">{selectedInfo.type}</span>
                            {selectedInfo.chunks && <><span className="vw-kv-key">{t('preview.sciDoc.h5.chunks')}</span><span className="vw-kv-value">{selectedInfo.chunks.join(' × ')}</span></>}
                            {selectedInfo.filters.length > 0 && <><span className="vw-kv-key">{t('preview.sciDoc.h5.filters')}</span><span className="vw-kv-value">{selectedInfo.filters.join(', ')}</span></>}
                        </div>
                    )}
                    {selectedDataset && <DatasetView key={selected} src={src} path={selected} />}
                    {!isGroup && !selectedDataset && <div className="vw-note">{t('preview.sciDoc.h5.noPreviewType', { type: '' })}</div>}
                    <AttrTable src={src} path={selected} />
                </div>
            </div>
        </div>
    );
};

export default Hdf5Preview;
