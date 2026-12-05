import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Boxes, FolderOpen, Grid3x3, Loader2 } from 'lucide-react';
import { apiClient, apiFetchOptional, errorMessage } from '../../../../lib/api';
import { buildChildrenUrl } from '../Common/fileUrls';
import { useFileUrls } from '../Common/ShareContext';
import {
    CHUNK_BYTES_MAX, ZarrUnsupported, decodeChunk, parseNode, planePixels, summarize,
    type ChunkSummary, type ZarrJson, type ZarrNodeMeta,
} from './zarr/zarrMeta';
import styles from './ZarrPreview.module.css';

/**
 * A Zarr store: a folder (`x.zarr`) of arrays and groups. It is read through
 * the routes any file of the explorer has, the folder's `relative` route for
 * each metadata file and the first chunk, and the folder's children listing
 * (the share's own, through a share link): each of those is asked of the
 * server as the reader, so a share shows no more of the store than it shares.
 */

/** Folders asked about, and how deep a group of groups is followed. */
const NODES_MAX = 300;
const DEPTH_MAX = 6;
const PROBES_AT_ONCE = 6;
const VALUES_SHOWN = 64;
const PLANE_SIDE_MAX = 512;

interface ZarrTreeNode {
    path: string;
    name: string;
    meta: ZarrNodeMeta;
    children: ZarrTreeNode[];
}

interface ListedChild {
    name: string;
    isDir: boolean;
    /** How the folder is listed in turn: the owner's by inode number, a share's by uuid. */
    ino?: number;
    uuid?: string;
}

interface ZarrTree {
    root: ZarrTreeNode | null;
    /** The walk stopped at a limit. */
    truncated: boolean;
}

interface ZarrPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** The folder's inode number (the owner's listing is named by it; a share's by the uuid). */
    folderIno?: number;
    /** Leaves the preview and opens the folder as any folder. */
    onOpenAsFolder?: () => void;
}

const joinPath = (base: string, name: string) => (base ? `${base}/${name}` : name);

/** The listing of one folder in the shape both kinds of listing share. */
const listFolder = async (url: string): Promise<ListedChild[]> => {
    const res = await apiClient.get<unknown>(url);
    if (!Array.isArray(res.data)) return [];
    return res.data.flatMap((item: Record<string, unknown>) => {
        const name = typeof item.name === 'string' ? item.name : '';
        if (!name) return [];
        const isDir = item.kind === 'Directory' || item.is_dir === true;
        return [{ name, isDir, ino: typeof item.id === 'number' ? item.id : undefined, uuid: typeof item.file_uuid === 'string' ? item.file_uuid.trim() : undefined }];
    });
};

const ZarrPreview: React.FC<ZarrPreviewProps> = ({ fileUuid, filename, shareToken, folderIno, onOpenAsFolder }) => {
    const { t } = useTranslation();
    const { relativeAssetUrl } = useFileUrls({ shareToken });
    const key = `${fileUuid}\n${shareToken ?? ''}`;
    const [loaded, setLoaded] = useState<{ key: string; tree?: ZarrTree; error?: string } | null>(null);
    const [selected, setSelected] = useState<{ key: string; path: string } | null>(null);

    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        const readJson = async (path: string, name: string): Promise<unknown> => {
            const res = await apiFetchOptional(relativeAssetUrl(fileUuid, joinPath(path, name)), { signal: controller.signal });
            if (!res) return null;
            try {
                return await res.json();
            } catch {
                return null;
            }
        };
        const readMeta = async (path: string): Promise<ZarrNodeMeta | null> => {
            const [zarrJson, zarray, zgroup, zattrs] = await Promise.all([
                readJson(path, 'zarr.json'), readJson(path, '.zarray'), readJson(path, '.zgroup'), readJson(path, '.zattrs'),
            ]);
            return parseNode({ zarrJson, zarray, zgroup, zattrs });
        };
        void (async () => {
            let count = 0;
            let truncated = false;
            // `at` is how the folder at `path` (from the store's root) is listed.
            const walk = async (path: string, name: string, at: { ino?: number; uuid?: string }, depth: number): Promise<ZarrTreeNode | null> => {
                if (count >= NODES_MAX) {
                    truncated = true;
                    return null;
                }
                count += 1;
                const meta = await readMeta(path);
                if (!meta) return null;
                const node: ZarrTreeNode = { path, name, meta, children: [] };
                if (meta.kind !== 'group') return node;
                if (depth >= DEPTH_MAX) {
                    truncated = true;
                    return node;
                }
                const listUrl = buildChildrenUrl(at.ino, shareToken, at.uuid);
                const listed = listUrl ? await listFolder(listUrl).catch(() => []) : [];
                const folders = listed.filter((child) => child.isDir && !child.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name));
                for (let first = 0; first < folders.length && !cancelled; first += PROBES_AT_ONCE) {
                    const batch = await Promise.all(folders.slice(first, first + PROBES_AT_ONCE).map((child) => walk(joinPath(path, child.name), child.name, { ino: child.ino, uuid: child.uuid }, depth + 1)));
                    node.children.push(...batch.filter((child): child is ZarrTreeNode => child !== null));
                }
                return node;
            };
            try {
                const root = await walk('', filename, { ino: folderIno, uuid: fileUuid }, 0);
                if (!cancelled) setLoaded({ key, tree: { root, truncated } });
            } catch (e) {
                if (!cancelled) setLoaded({ key, error: errorMessage(e, t('preview.zarr.error')) });
            }
        })();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [fileUuid, filename, folderIno, key, relativeAssetUrl, shareToken, t]);

    const current = loaded?.key === key ? loaded : null;
    const tree = current?.tree;
    const flat = useMemo(() => {
        const list: { node: ZarrTreeNode; depth: number }[] = [];
        const visit = (node: ZarrTreeNode, depth: number) => {
            list.push({ node, depth });
            node.children.forEach((child) => visit(child, depth + 1));
        };
        if (tree?.root) visit(tree.root, 0);
        return list;
    }, [tree]);

    if (!current) {
        return (
            <div className="status-pane status-pane--stacked">
                <Loader2 className="animate-spin" size={32} />
                <span>{t('preview.zarr.reading')}</span>
            </div>
        );
    }
    if (!tree?.root) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <AlertCircle size={32} />
                <span>{current.error ?? t('preview.zarr.notZarr')}</span>
                {onOpenAsFolder && (
                    <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                        <FolderOpen size={14} />
                        {t('preview.zarr.openAsFolder')}
                    </button>
                )}
            </div>
        );
    }

    const selectedPath = selected?.key === key ? selected.path : '';
    const node = flat.find((candidate) => candidate.node.path === selectedPath)?.node ?? tree.root;
    return (
        <div className="vw-shell vw-shell--row">
            <div className={`vw-panel vw-panel--left vw-panel--stack ${styles.treePanel}`}>
                <div className="vw-section">
                    <Boxes size={14} />
                    {t('preview.zarr.nodes', { count: flat.length })}
                </div>
                <div className={`vw-scroll ${styles.tree}`}>
                    {flat.map(({ node: entry, depth }) => {
                        return (
                            <button
                                key={entry.path}
                                type="button"
                                onClick={() => setSelected({ key, path: entry.path })}
                                aria-pressed={entry.path === node.path}
                                className={`vw-row${entry.path === node.path ? ' is-active' : ''}`}
                                style={{ paddingInlineStart: `calc(var(--space-4) + ${depth} * var(--space-6))` }}
                            >
                                {entry.meta.kind === 'group' ? <Boxes size={14} /> : <Grid3x3 size={14} />}
                                <span className="vw-row-name">{entry.name}</span>
                                {entry.meta.array && <span className={styles.count}>{entry.meta.array.shape.join('×') || '1'}</span>}
                            </button>
                        );
                    })}
                    {tree.truncated && <div className="vw-note">{t('preview.zarr.truncated')}</div>}
                </div>
                {onOpenAsFolder && (
                    <div className={styles.panelFoot}>
                        <button type="button" className="ui-secondary-action" onClick={onOpenAsFolder}>
                            <FolderOpen size={14} />
                            {t('preview.zarr.openAsFolder')}
                        </button>
                    </div>
                )}
            </div>
            <div className={`vw-scroll ${styles.detail}`}>
                <NodeDetail node={node} fileUuid={fileUuid} shareToken={shareToken} />
            </div>
        </div>
    );
};

interface NodeDetailProps {
    node: ZarrTreeNode;
    fileUuid: string;
    shareToken?: string;
}

const NodeDetail: React.FC<NodeDetailProps> = ({ node, fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { meta } = node;
    const array = meta.array;
    const attributes = Object.entries(meta.attrs as ZarrJson);
    return (
        <div className={styles.detailBody}>
            <h3 className={styles.nodeTitle}>
                {node.path || node.name}
                <span className={styles.nodeKind}>{t(meta.kind === 'group' ? 'preview.zarr.group' : 'preview.zarr.array')} · Zarr v{meta.version}</span>
            </h3>
            {array && (
                <table className="vw-table">
                    <tbody>
                        <tr><th>{t('preview.zarr.shape')}</th><td>{array.shape.join(' × ') || '—'}</td></tr>
                        <tr><th>{t('preview.zarr.chunks')}</th><td>{array.chunks.join(' × ') || '—'}</td></tr>
                        <tr><th>{t('preview.zarr.dtype')}</th><td>{array.dtypeLabel}</td></tr>
                        <tr><th>{t('preview.zarr.codecs')}</th><td>{array.codecs.join(', ') || t('preview.zarr.none')}</td></tr>
                        <tr><th>{t('preview.zarr.fill')}</th><td>{array.fillValue === undefined ? '—' : JSON.stringify(array.fillValue)}</td></tr>
                        {array.dimensionNames && <tr><th>{t('preview.zarr.dimensions')}</th><td>{array.dimensionNames.join(', ')}</td></tr>}
                    </tbody>
                </table>
            )}
            {array && <ChunkValues key={node.path} node={node} fileUuid={fileUuid} shareToken={shareToken} />}
            <h4 className={styles.sectionTitle}>{t('preview.zarr.attributes')}</h4>
            {attributes.length === 0 ? (
                <div className="vw-note">{t('preview.zarr.noAttributes')}</div>
            ) : (
                <pre className={styles.attributes}>{JSON.stringify(meta.attrs, null, 2)}</pre>
            )}
        </div>
    );
};

type ChunkState =
    | { phase: 'loading' }
    | { phase: 'missing' }
    | { phase: 'unsupported'; what: string }
    | { phase: 'failed'; message: string }
    | { phase: 'ready'; values: Float64Array; summary: ChunkSummary };

/** The first chunk of an array: its numbers and, from two dimensions up, its first plane drawn. */
const ChunkValues: React.FC<NodeDetailProps> = ({ node, fileUuid, shareToken }) => {
    const { t } = useTranslation();
    const { relativeAssetUrl } = useFileUrls({ shareToken });
    const array = node.meta.array;
    const [state, setState] = useState<ChunkState>({ phase: 'loading' });
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
        if (!array) return;
        let cancelled = false;
        const controller = new AbortController();
        void (async () => {
            try {
                // Said before the chunk is asked for: a codec that is not read costs nothing to name.
                if ('unsupported' in array.chunkCodec) {
                    setState({ phase: 'unsupported', what: array.chunkCodec.unsupported });
                    return;
                }
                const res = await apiFetchOptional(relativeAssetUrl(fileUuid, joinPath(node.path, array.firstChunkKey)), { signal: controller.signal });
                if (cancelled) return;
                if (!res) {
                    setState({ phase: 'missing' });
                    return;
                }
                const declared = Number(res.headers.get('content-length') ?? 0);
                if (declared > CHUNK_BYTES_MAX) {
                    setState({ phase: 'unsupported', what: 'too-large' });
                    return;
                }
                const stored = new Uint8Array(await res.arrayBuffer());
                if (cancelled) return;
                if (stored.byteLength > CHUNK_BYTES_MAX) {
                    setState({ phase: 'unsupported', what: 'too-large' });
                    return;
                }
                const values = decodeChunk(stored, array);
                setState({ phase: 'ready', values, summary: summarize(values) });
            } catch (e) {
                if (cancelled) return;
                setState(e instanceof ZarrUnsupported ? { phase: 'unsupported', what: e.what } : { phase: 'failed', message: errorMessage(e, t('preview.zarr.chunkFailed')) });
            }
        })();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [array, fileUuid, node.path, relativeAssetUrl, t]);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (state.phase !== 'ready' || !array || !canvas) return;
        const plane = planePixels(state.values, array.chunks, state.summary, PLANE_SIDE_MAX);
        const context = canvas.getContext('2d');
        if (!plane || !context) return;
        canvas.width = plane.width;
        canvas.height = plane.height;
        context.putImageData(new ImageData(plane.rgba, plane.width, plane.height), 0, 0);
    }, [state, array]);

    const shown = useMemo(() => (state.phase === 'ready' ? Array.from(state.values.subarray(0, VALUES_SHOWN)) : []), [state]);
    if (!array) return null;
    const number = (value: number) => (Number.isFinite(value) ? Number(value.toPrecision(6)).toString() : String(value));
    return (
        <>
            <h4 className={styles.sectionTitle}>{t('preview.zarr.firstChunk')}</h4>
            {state.phase === 'loading' && <div className="vw-note">{t('preview.zarr.reading')}</div>}
            {state.phase === 'missing' && <div className="vw-note">{t('preview.zarr.noChunk')}</div>}
            {state.phase === 'unsupported' && (
                <div className="vw-note">
                    {state.what === 'too-large' ? t('preview.zarr.chunkTooLarge') : state.what === 'short-chunk' ? t('preview.zarr.chunkShort') : t('preview.zarr.unsupported', { name: state.what })}
                </div>
            )}
            {state.phase === 'failed' && <div className="vw-note">{state.message}</div>}
            {state.phase === 'ready' && (
                <>
                    <div className="vw-note">
                        {t('preview.zarr.summary', { min: number(state.summary.min), max: number(state.summary.max), mean: number(state.summary.mean), count: state.summary.total })}
                    </div>
                    {array.chunks.length >= 2 && (
                        <canvas ref={canvasRef} className={styles.plane} role="img" aria-label={t('preview.zarr.planeLabel')} />
                    )}
                    <div className={styles.values}>
                        {shown.map((value, index) => <span key={index}>{number(value)}</span>)}
                        {state.values.length > shown.length && <span>…</span>}
                    </div>
                </>
            )}
        </>
    );
};

export default ZarrPreview;
