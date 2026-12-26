import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flame } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useElementWidth } from '../Common/useElementWidth';
import { useContentUrl } from '../Common/ShareContext';
import { FormatError } from './devArtifact/model';
import { MAX_PROFILE_BYTES, functionStats, type FNode, type Profile } from './devArtifact/profile';
import { parseProfileFile } from './devArtifact/profileExtra';
import { ROW_H, boxAt, drawFlame, flameDepth, formatValue } from './devArtifact/flame';
import { useParsedHead } from '../Common/useFileLoad';
import styles from './ProfilePreview.module.css';

// A JFR recording with no stack trace in it, or one past the flame graph's limit, has no flame graph to draw:
// it is read as the forensic summary (the header and the count of each event type) instead of an empty graph.
const DevForensicPreview = React.lazy(() => import('./DevForensicPreview'));
const JFR_SUMMARY_FALLBACK = new Set(['jfrNoStacks', 'tooBig']);

// Profiles (.cpuprofile .heapprofile .pprof .pb.gz): a flame graph drawn as an
// icicle (click a box to zoom to it) and a table of functions by self and total.

interface ProfilePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'flame' | 'table';
const TABLE_LIMIT = 500;

const ProfilePreview: React.FC<ProfilePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(contentUrl, MAX_PROFILE_BYTES, useCallback((bytes: Uint8Array, truncated: boolean) => {
        if (truncated) throw new FormatError('tooBig');
        return parseProfileFile(bytes, filename);
    }, [filename]));
    const [tab, setTab] = useState<Tab>('flame');
    const [picked, setPicked] = useState<number | null>(null);
    const [query, setQuery] = useState('');
    const [focus, setFocus] = useState<FNode | null>(null);
    const [hover, setHover] = useState<{ x: number; y: number; node: FNode } | null>(null);
    const [sortBy, setSortBy] = useState<'self' | 'total'>('self');
    const rootRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(scrollRef);

    const set = state.status === 'ready' ? state.value : null;
    const profile: Profile | null = set ? set.profiles[picked !== null && picked < set.profiles.length ? picked : set.defaultIndex] : null;
    // A zoom belongs to one profile: switching or loading another resets it.
    const root = useMemo(
        () => (focus && profile && containsNode(profile.root, focus) ? focus : profile?.root ?? null),
        [focus, profile],
    );

    const needle = query.trim().toLowerCase();
    const match = useMemo(() => {
        if (!profile || !needle) return null;
        const hit = new Uint8Array(profile.funcs.length);
        profile.funcs.forEach((f, i) => { if (f.name.toLowerCase().includes(needle) || f.file.toLowerCase().includes(needle)) hit[i] = 1; });
        return (fn: number) => hit[fn] === 1;
    }, [profile, needle]);

    const stats = useMemo(() => (profile ? functionStats(profile) : []), [profile]);
    const rows = useMemo(() => {
        if (!profile) return [];
        const list = match ? stats.filter(s => match(s.fn)) : stats;
        return [...list].sort((a, b) => b[sortBy] - a[sortBy]);
    }, [profile, stats, match, sortBy]);

    const depth = useMemo(() => (root ? flameDepth(root) : 0), [root]);
    const height = depth * ROW_H;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !profile || !root || tab !== 'flame' || width <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawFlame(ctx, profile, root, width, height, match, hover?.node ?? null);
    }, [profile, root, tab, width, height, match, hover]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') {
        if (/\.jfr$/i.test(filename) && JFR_SUMMARY_FALLBACK.has(state.code)) {
            return (
                <React.Suspense fallback={<StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>}>
                    <DevForensicPreview fileUuid={fileUuid} filename={filename} shareToken={shareToken} />
                </React.Suspense>
            );
        }
        return <StatusPane tone="error">{t(`preview.devArtifact.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    }
    if (!set || !profile || !root) return null;

    const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const box = boxAt(root, width, x, y);
        setHover(box ? { x, y, node: box.node } : null);
    };
    const onClick = () => { if (hover) setFocus(hover.node === profile.root ? null : hover.node); };
    const fnOf = (n: FNode) => (n.fn >= 0 ? profile.funcs[n.fn] : null);
    const pctOf = (v: number) => (profile.total > 0 ? `${((v / profile.total) * 100).toFixed(1)}%` : '');
    const hoverFn = hover ? fnOf(hover.node) : null;

    return (
        <div ref={rootRef} className="vw-shell">
            <div className="vw-bar">
                <Flame size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.devArtifact.profileTotal', { total: formatValue(profile.total, profile.unit, profile.unitName), count: profile.funcs.length })}
                </span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs<Tab>
                        active={tab}
                        onChange={setTab}
                        items={[{ key: 'flame', label: t('preview.devArtifact.tabFlame') }, { key: 'table', label: t('preview.devArtifact.tabFunctions') }]}
                    />
                </div>
            </div>
            <div className={`vw-note vw-note--ruled ${styles.toolbar}`}>
                {set.profiles.length > 1 && (
                    <select
                        className="vw-field"
                        value={set.profiles.indexOf(profile)}
                        onChange={e => { setPicked(Number(e.target.value)); setFocus(null); }}
                        aria-label={t('preview.devArtifact.sampleType')}
                    >
                        {set.profiles.map((p, i) => <option key={i} value={i}>{p.label}</option>)}
                    </select>
                )}
                <input
                    type="search" value={query} onChange={e => setQuery(e.target.value)}
                    placeholder={t('preview.devArtifact.searchFunctions')} className={`vw-field ${styles.search}`}
                    aria-label={t('preview.devArtifact.searchFunctions')}
                />
                {tab === 'flame' && root !== profile.root && (
                    <>
                        <span className={`ui-text-ellipsis ${styles.focusNote}`}>{t('preview.devArtifact.zoomedTo', { name: fnOf(root)?.name ?? '' })}</span>
                        <button type="button" className="ui-pill-action" onClick={() => setFocus(null)}>{t('preview.devArtifact.resetZoom')}</button>
                    </>
                )}
                {tab === 'flame' && root === profile.root && <span className={`ui-text-ellipsis ${styles.focusNote}`}>{t('preview.devArtifact.zoomHint')}</span>}
            </div>
            {set.notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.devArtifact.note.${n}`)}</div>)}
            <div className={styles.body}>
                {tab === 'flame' ? (
                    <div ref={scrollRef} className={styles.flameScroll}>
                        <canvas
                            ref={canvasRef}
                            className={styles.canvas}
                            style={{ width, height }}
                            onPointerMove={onMove}
                            onPointerLeave={() => setHover(null)}
                            onClick={onClick}
                            tabIndex={0}
                            onKeyDown={e => { if (e.key === 'Enter') onClick(); else if (e.key === 'Escape') setFocus(null); }}
                            aria-label={t('preview.devArtifact.tabFlame')}
                            role="button"
                        />
                        {hover && (
                            <div className={`vw-plate ${styles.tip}`} style={{ left: Math.min(hover.x + 12, Math.max(0, width - 260)), top: hover.y + 18 }}>
                                <div className={styles.tipName}>{hoverFn?.name || t('preview.devArtifact.allSamples')}</div>
                                {hoverFn?.file && <div className={styles.tipFile}>{hoverFn.file}{hoverFn.line ? `:${hoverFn.line}` : ''}</div>}
                                <div>{t('preview.devArtifact.colTotal')}: {formatValue(hover.node.total, profile.unit, profile.unitName)} ({pctOf(hover.node.total)})</div>
                                <div>{t('preview.devArtifact.colSelf')}: {formatValue(hover.node.self, profile.unit, profile.unitName)} ({pctOf(hover.node.self)})</div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className="vw-table">
                            <thead>
                                <tr>
                                    <th>{t('preview.devArtifact.colFunction')}</th>
                                    <th><button type="button" className="ui-plain-button" aria-pressed={sortBy === 'self'} onClick={() => setSortBy('self')}>{t('preview.devArtifact.colSelf')}</button></th>
                                    <th>%</th>
                                    <th><button type="button" className="ui-plain-button" aria-pressed={sortBy === 'total'} onClick={() => setSortBy('total')}>{t('preview.devArtifact.colTotal')}</button></th>
                                    <th>%</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.slice(0, TABLE_LIMIT).map(s => {
                                    const f = profile.funcs[s.fn];
                                    return (
                                        <tr
                                            key={s.fn}
                                            className="ui-state-row"
                                        >
                                            <td>
                                                <button type="button" className={`ui-plain-button ${styles.fnName}`} onClick={() => { setQuery(f.name); setTab('flame'); }}>{f.name}</button>
                                                {f.file && <div className={styles.fnFile}>{f.file}{f.line ? `:${f.line}` : ''}</div>}
                                            </td>
                                            <td className={styles.num}>{formatValue(s.self, profile.unit, profile.unitName)}</td>
                                            <td className={styles.num}>{pctOf(s.self)}</td>
                                            <td className={styles.num}>{formatValue(s.total, profile.unit, profile.unitName)}</td>
                                            <td className={styles.num}>{pctOf(s.total)}</td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {rows.length > TABLE_LIMIT && <div className="vw-note">{t('preview.devArtifact.rowsShown', { shown: TABLE_LIMIT, total: rows.length })}</div>}
                    </div>
                )}
            </div>
        </div>
    );
};

/** Whether `needle` is somewhere under `root` (a zoom is kept only inside the tree it was made in). */
function containsNode(root: FNode, needle: FNode): boolean {
    const stack = [root];
    while (stack.length) {
        const n = stack.pop()!;
        if (n === needle) return true;
        for (const k of n.kids) stack.push(k);
    }
    return false;
}

export default ProfilePreview;
