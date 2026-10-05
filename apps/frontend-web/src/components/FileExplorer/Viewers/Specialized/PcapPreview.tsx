import React, { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ChevronDown, ChevronRight, Clock, Filter, Network, Palette, X } from 'lucide-react';
import { buildContentUrl } from '../Common/fileUrls';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import { BREAKPOINT } from '../../../../theme/breakpoints';
import StatusPane from '../../../common/StatusPane';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { CaptureError, linktypeName, MAX_PACKETS, parseCapture } from './pcap/capture';
import type { Field, Layer } from './pcap/dissect';
import { evalFilter, FilterError, parseFilter, type FilterNode } from './pcap/filter';
import { colorRule, RULE_COLORS, rowTint } from './pcap/palette';
import {
    CaptureSession, deepestAt, fmtBytes, fmtInt, nodeAt, pathKey, scanChunked, type TreePath,
} from './pcap/session';
import { addPacket, flattenHierarchy, newStats, protocolLabel, topConversations, type ConvRow, type Stats } from './pcap/stats';

// Packet-capture viewer (.pcap / .pcapng / .cap): a Wireshark-style packet
// list (virtualised — only the rows on screen are dissected), a display
// filter, the protocol tree of the selected packet with its bytes, and a
// statistics tab filled by a chunked background pass.

interface PcapPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    compact?: boolean;
}

type Loaded = { key: string; session: CaptureSession; headOnly: boolean } | { key: string; error: string };

/** Bytes of a capture read at most; the packets after that are not listed. */
const MAX_CAPTURE_BYTES = 256 * 1024 * 1024;

const PcapPreview: React.FC<PcapPreviewProps> = ({ fileUuid, filename, shareToken, compact = false }) => {
    const { t } = useTranslation();
    const key = `${fileUuid}|${shareToken ?? ''}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const current = loaded && loaded.key === key ? loaded : null;

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                // Only the head is downloaded: MAX_PACKETS used to be applied
                // after a multi-GB capture was already in memory (PA-211).
                const head = await fetchHead(buildContentUrl(fileUuid, shareToken), MAX_CAPTURE_BYTES);
                if (cancelled) return;
                const cap = parseCapture(head.bytes);
                if (head.truncated) {
                    // The cut is ours, not the file's: say so, and show the real size.
                    if (cap.truncated === 'cut') cap.truncated = null;
                    if (head.totalBytes !== null) cap.totalBytes = head.totalBytes;
                }
                if (!cancelled) setLoaded({ key, session: new CaptureSession(cap, head.bytes), headOnly: head.truncated });
            } catch (e) {
                if (cancelled) return;
                setLoaded({ key, error: e instanceof CaptureError ? e.code : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => { cancelled = true; };
    }, [key, fileUuid, shareToken]);

    if (!current) return <StatusPane tone="loading">{t('preview.pcap.loading')}</StatusPane>;
    if ('error' in current) {
        const msg = current.error === 'NOT_CAPTURE' ? t('preview.pcap.notCapture')
            : current.error === 'EMPTY' ? t('preview.pcap.empty')
                : current.error === 'BAD_HEADER' ? t('preview.pcap.badHeader')
                    : current.error;
        return <StatusPane tone="error">{msg}</StatusPane>;
    }
    return <PcapView key={key} session={current.session} headOnly={current.headOnly} filename={filename} compact={compact} />;
};

// ───────────────────────── helpers ─────────────────────────

function useElementHeight<T extends HTMLElement>(ref: RefObject<T | null>): number {
    const [h, setH] = useState(0);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => { for (const e of entries) setH(e.contentRect.height); });
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return h;
}

/** Position of packet `pkt` in the (ascending) visible list, or -1. */
const rowOf = (visible: Int32Array | null, pkt: number): number => {
    if (!visible) return pkt;
    let lo = 0, hi = visible.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (visible[mid] === pkt) return mid;
        if (visible[mid] < pkt) lo = mid + 1; else hi = mid - 1;
    }
    return -1;
};

const HEX_LIMIT = 8192;
const hexDigits = (n: number) => n.toString(16).padStart(2, '0');

type Tab = 'packets' | 'stats';
type TimeMode = 'rel' | 'abs';

interface FilterRun { node: FilterNode; visible: Int32Array | null; progress: number | null }

// ───────────────────────── main view ─────────────────────────

interface ViewProps { session: CaptureSession; headOnly: boolean; filename: string; compact: boolean }

const PcapView: React.FC<ViewProps> = ({ session, headOnly, filename, compact }) => {
    const { t } = useTranslation();
    const cap = session.cap;
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const wide = width >= BREAKPOINT.WIDE;

    const [tab, setTab] = useState<Tab>('packets');
    const [timeMode, setTimeMode] = useState<TimeMode>('rel');
    const [colorize, setColorize] = useState(true);
    const [filterText, setFilterText] = useState('');
    const [applied, setApplied] = useState<FilterNode | null>(null);
    const [filterError, setFilterError] = useState<FilterError | null>(null);
    const [run, setRun] = useState<FilterRun | null>(null);
    const [stats, setStats] = useState<Stats | null>(null);
    const [statsProgress, setStatsProgress] = useState(0);
    const [selected, setSelected] = useState<number | null>(null);
    const [selPath, setSelPath] = useState<TreePath | null>(null);
    const [collapsedLayers, setCollapsedLayers] = useState<Set<string>>(() => new Set(['frame']));
    const [openFields, setOpenFields] = useState<Set<string>>(() => new Set());
    const [detailOpen, setDetailOpen] = useState(false);

    // ── statistics: one chunked pass over every packet ──
    useEffect(() => {
        const st = newStats();
        return scanChunked(cap.count, i => addPacket(st, session.summaryUncached(i), cap.origlen[i], session.rel(i)), {
            onProgress: (d, n) => setStatsProgress(n ? d / n : 1),
            onDone: () => setStats(st),
        });
    }, [session, cap]);

    // ── display filter: a chunked pass per applied expression ──
    useEffect(() => {
        if (!applied) return;
        const out = new Int32Array(cap.count);
        let n = 0;
        return scanChunked(cap.count, i => { if (evalFilter(applied, session.summaryUncached(i))) out[n++] = i; }, {
            onProgress: (d, total) => setRun(prev => ({ node: applied, visible: prev?.visible ?? null, progress: total ? d / total : 1 })),
            onDone: () => setRun({ node: applied, visible: out.slice(0, n), progress: null }),
        });
    }, [applied, session, cap]);

    const filtering = applied !== null && (run?.node !== applied || run.progress !== null);
    const visible: Int32Array | null = applied ? (run?.visible ?? null) : null;
    const rows = visible ? visible.length : cap.count;

    const applyFilter = () => {
        try {
            const node = parseFilter(filterText);
            setFilterError(null);
            setApplied(node);
        } catch (e) {
            if (e instanceof FilterError) setFilterError(e);
            else throw e;
        }
    };
    const filterErrorText = (e: FilterError): string => {
        switch (e.code) {
            case 'UNKNOWN_FIELD': return t('preview.pcap.filterErrorUnknownField', { token: e.token });
            case 'UNEXPECTED': return t('preview.pcap.filterErrorUnexpected', { token: e.token });
            case 'MISSING_VALUE': return t('preview.pcap.filterErrorMissingValue');
            case 'UNCLOSED': return t('preview.pcap.filterErrorUnclosed');
            case 'BAD_VALUE': return t('preview.pcap.filterErrorBadValue', { token: e.token });
        }
    };
    const clearFilter = () => { setFilterText(''); setFilterError(null); setApplied(null); };

    // ── selection / detail ──
    const detail = useMemo(() => (selected !== null ? session.detail(selected) : null), [session, selected]);
    const selRange = detail && selPath ? nodeAt(detail.layers, selPath) : null;

    const select = useCallback((pkt: number) => {
        setSelected(pkt);
        setSelPath(null);
    }, []);

    const selectPath = (p: TreePath) => {
        setSelPath(p);
        if (!detail) return;
        // Open everything on the way down so the node is visible.
        setCollapsedLayers(prev => {
            const key = detail.layers[p[0]]?.key;
            if (!key || !prev.has(key)) return prev;
            const next = new Set(prev); next.delete(key); return next;
        });
        if (p.length > 2) setOpenFields(prev => {
            const next = new Set(prev);
            for (let k = 2; k < p.length; k++) next.add(pathKey(p.slice(0, k)));
            return next;
        });
    };

    // ── list virtualisation ──
    const listRef = useRef<HTMLDivElement>(null);
    const listH = useElementHeight(listRef);
    const [scrollTop, setScrollTop] = useState(0);
    const rowH = narrow ? 42 : 22;
    const first = Math.max(0, Math.floor(scrollTop / rowH) - 10);
    const last = Math.min(rows, Math.ceil((scrollTop + Math.max(listH, 200)) / rowH) + 10);

    const scrollRowIntoView = (r: number) => {
        const el = listRef.current;
        if (!el) return;
        const top = r * rowH;
        if (top < el.scrollTop) el.scrollTop = top;
        else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight;
    };

    const onListKey = (e: React.KeyboardEvent) => {
        if (rows === 0) return;
        const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 400) / rowH) - 1);
        const cur = selected === null ? -1 : rowOf(visible, selected);
        let r: number | null = null;
        if (e.key === 'ArrowDown') r = Math.min(rows - 1, cur + 1);
        else if (e.key === 'ArrowUp') r = Math.max(0, cur < 0 ? 0 : cur - 1);
        else if (e.key === 'PageDown') r = Math.min(rows - 1, Math.max(0, cur) + page);
        else if (e.key === 'PageUp') r = Math.max(0, cur - page);
        else if (e.key === 'Home') r = 0;
        else if (e.key === 'End') r = rows - 1;
        else if (e.key === 'Enter' && narrow && selected !== null) { setDetailOpen(true); e.preventDefault(); return; }
        if (r === null) return;
        e.preventDefault();
        e.stopPropagation();
        select(visible ? visible[r] : r);
        scrollRowIntoView(r);
    };

    const cols = narrow
        ? '4px minmax(0, 1fr)'
        : `4px 60px ${timeMode === 'abs' ? (session.nsPrecision ? '232px' : '208px') : (session.nsPrecision ? '118px' : '96px')} minmax(0, 1fr) minmax(0, 1fr) 76px 60px minmax(0, 2.6fr)`;

    const cell: React.CSSProperties = { padding: '0 var(--space-3)', lineHeight: `${rowH}px` };

    const renderRow = (r: number) => {
        const pkt = visible ? visible[r] : r;
        const s = session.summary(pkt);
        const color = RULE_COLORS[colorRule(s)];
        const isSel = pkt === selected;
        // Selection is a stronger accent wash plus a hairline frame, so it
        // still reads on top of a protocol tint in either theme.
        const selFill = 'color-mix(in srgb, var(--accent-solid) 28%, transparent)';
        const base = isSel ? selFill : colorize ? rowTint(color) : 'transparent';
        const style = {
            position: 'absolute', top: r * rowH, left: 0, right: 0, height: rowH,
            display: 'grid', gridTemplateColumns: cols, alignItems: 'stretch', cursor: 'default',
            boxShadow: isSel ? 'inset 0 0 0 1px var(--accent-border)' : undefined,
            '--row-base': base, '--row-hover': isSel ? selFill : 'var(--surface-active)',
        } as React.CSSProperties;
        const onClick = () => { select(pkt); if (narrow) setDetailOpen(true); };
        // The stripe is the rule colour itself: data, like Wireshark's row fill.
        const stripe = <span style={{ background: colorize ? color : 'transparent' }} />;
        if (narrow) {
            return (
                <div key={pkt} className="ui-state-row" style={style} onClick={onClick} role="row" aria-selected={isSel}>
                    {stripe}
                    <div style={{ minWidth: 0, padding: 'var(--space-1) var(--space-3)', display: 'flex', flexDirection: 'column', justifyContent: 'center', borderBottom: '1px solid var(--border-hairline)' }}>
                        <div style={{ display: 'flex', gap: 'var(--space-3)', minWidth: 0, fontSize: 'var(--text-2)' }}>
                            <span style={{ color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{pkt + 1}</span>
                            <span className="ui-text-ellipsis" style={{ flex: 1 }}>{s.src || '—'} → {s.dst || '—'}</span>
                            <span style={{ fontWeight: 'var(--weight-semibold)' }}>{s.proto}</span>
                        </div>
                        <div className="ui-text-ellipsis" style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-1)' }}>{s.info}</div>
                    </div>
                </div>
            );
        }
        return (
            <div key={pkt} className="ui-state-row" style={style} onClick={onClick} role="row" aria-selected={isSel}>
                {stripe}
                <span className="ui-text-ellipsis" style={{ ...cell, textAlign: 'right', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>{pkt + 1}</span>
                <span className="ui-text-ellipsis" style={{ ...cell, fontVariantNumeric: 'tabular-nums' }}>{session.timeText(pkt, timeMode)}</span>
                <span className="ui-text-ellipsis" style={cell} title={s.src}>{s.src}</span>
                <span className="ui-text-ellipsis" style={cell} title={s.dst}>{s.dst}</span>
                <span className="ui-text-ellipsis" style={{ ...cell, fontWeight: 'var(--weight-semibold)' }}>{s.proto}</span>
                <span className="ui-text-ellipsis" style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{cap.origlen[pkt]}</span>
                <span className="ui-text-ellipsis" style={cell} title={s.info}>{s.info}</span>
            </div>
        );
    };

    const listRows: React.ReactNode[] = [];
    for (let r = first; r < last; r++) listRows.push(renderRow(r));

    const header = !narrow && (
        // off-scale: the trailing pad matches `.vw-scroll`'s 10px scrollbar so the head's columns line up with the rows'.
        <div style={{ display: 'grid', gridTemplateColumns: cols, flex: '0 0 auto', background: 'var(--bar-sunken)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-semibold)', paddingRight: '10px' }}>
            <span />
            <span className="ui-text-ellipsis" style={{ ...cell, textAlign: 'right' }}>{t('preview.pcap.colNo')}</span>
            <span className="ui-text-ellipsis" style={cell}>{t('preview.pcap.colTime')}</span>
            <span className="ui-text-ellipsis" style={cell}>{t('preview.pcap.colSource')}</span>
            <span className="ui-text-ellipsis" style={cell}>{t('preview.pcap.colDest')}</span>
            <span className="ui-text-ellipsis" style={cell}>{t('preview.pcap.colProto')}</span>
            <span className="ui-text-ellipsis" style={{ ...cell, textAlign: 'right' }}>{t('preview.pcap.colLength')}</span>
            <span className="ui-text-ellipsis" style={cell}>{t('preview.pcap.colInfo')}</span>
        </div>
    );

    const list = (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', fontSize: 'var(--text-2)' }}>
            {header}
            <div
                ref={listRef}
                className="vw-scroll"
                tabIndex={0}
                role="grid"
                aria-rowcount={rows}
                onKeyDown={onListKey}
                onScroll={e => setScrollTop(e.currentTarget.scrollTop)}
                style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', position: 'relative' }}
            >
                <div style={{ height: rows * rowH, position: 'relative' }}>{listRows}</div>
                {rows === 0 && !filtering && (
                    <StatusPane tone="info" filled={false} overlay>{applied ? t('preview.pcap.noMatch') : t('preview.pcap.noPackets')}</StatusPane>
                )}
            </div>
        </div>
    );

    // ── protocol tree ──
    const renderFields = (fields: Field[], prefix: TreePath, depth: number): React.ReactNode =>
        fields.map((f, i) => {
            const p = [...prefix, i];
            const k = pathKey(p);
            const open = openFields.has(k);
            const isSel = selPath !== null && pathKey(selPath) === k;
            return (
                <React.Fragment key={k}>
                    <button
                        type="button"
                        className={`vw-row${isSel ? ' is-active' : ''}`}
                        style={{ paddingLeft: `calc(${depth} * 14px + var(--space-3))`, alignItems: 'flex-start' }}
                        onClick={() => {
                            selectPath(p);
                            if (f.children?.length) setOpenFields(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n; });
                        }}
                    >
                        <span style={{ width: 12, flex: '0 0 12px', display: 'inline-flex', paddingTop: 'var(--space-1)' }}>
                            {f.children?.length ? (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : null}
                        </span>
                        <span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{f.label}</span>
                    </button>
                    {open && f.children && renderFields(f.children, p, depth + 1)}
                </React.Fragment>
            );
        });

    const renderLayer = (l: Layer, li: number) => {
        const open = !collapsedLayers.has(l.key);
        const isSel = selPath !== null && selPath.length === 1 && selPath[0] === li;
        return (
            <React.Fragment key={`${li}-${l.key}`}>
                <button
                    type="button"
                    className={`vw-row${isSel ? ' is-active' : ''}`}
                    style={{ fontWeight: 'var(--weight-semibold)', alignItems: 'flex-start' }}
                    onClick={() => {
                        setSelPath([li]);
                        setCollapsedLayers(prev => { const n = new Set(prev); if (n.has(l.key)) n.delete(l.key); else n.add(l.key); return n; });
                    }}
                >
                    <span style={{ width: 12, flex: '0 0 12px', display: 'inline-flex', paddingTop: 'var(--space-1)' }}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
                    <span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{l.title}</span>
                </button>
                {open && renderFields(l.fields, [li], 1)}
            </React.Fragment>
        );
    };

    const treeRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!selPath) return;
        treeRef.current?.querySelector('.vw-row.is-active')?.scrollIntoView({ block: 'nearest' });
    }, [selPath]);

    const comments = selected !== null ? cap.comments.get(selected) : undefined;
    const treePane = detail && (
        <div ref={treeRef} className="vw-scroll" style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto', padding: 'var(--space-3)', fontSize: 'var(--text-2)' }} aria-label={t('preview.pcap.tree')}>
            {comments?.map((c, i) => (
                <div key={i} className="vw-note" style={{ padding: 'var(--space-2) var(--space-3)' }}>{t('preview.pcap.comment')}: {c}</div>
            ))}
            {detail.layers.map(renderLayer)}
        </div>
    );

    // ── hex dump ──
    const hexRef = useRef<HTMLDivElement>(null);
    // A phone cannot fit 16 columns of hex plus their ASCII; halve the row.
    const bytesPerRow = narrow ? 8 : 16;
    const half = bytesPerRow / 2;
    useEffect(() => {
        if (!selRange || !hexRef.current) return;
        const row = hexRef.current.querySelector(`[data-row="${Math.floor(selRange.off / bytesPerRow)}"]`);
        row?.scrollIntoView({ block: 'nearest' });
    }, [selRange, bytesPerRow]);

    const onHexClick = (e: React.MouseEvent) => {
        const el = (e.target as HTMLElement).closest('[data-off]');
        if (!el || !detail) return;
        const off = Number(el.getAttribute('data-off'));
        const p = deepestAt(detail.layers, off);
        if (p) selectPath(p);
    };

    const hexPane = detail && (() => {
        const d = detail.data;
        const n = Math.min(d.length, HEX_LIMIT);
        const hl = selRange && selRange.len > 0 ? selRange : null;
        const inHl = (o: number) => hl !== null && o >= hl.off && o < hl.off + hl.len;
        const hlStyle: React.CSSProperties = { background: 'var(--accent-soft)', color: 'var(--accent-on-soft)' };
        const lines: React.ReactNode[] = [];
        for (let r = 0; r * bytesPerRow < n; r++) {
            const hexCells: React.ReactNode[] = [];
            const asciiCells: React.ReactNode[] = [];
            for (let j = 0; j < bytesPerRow; j++) {
                const o = r * bytesPerRow + j;
                if (o >= n) { hexCells.push(<span key={j}>{j === half ? '    ' : '   '}</span>); continue; }
                const b = d[o];
                const on = inHl(o);
                const sep = j === half ? '  ' : ' ';
                hexCells.push(<React.Fragment key={j}>{sep}<span data-off={o} style={on ? hlStyle : undefined}>{hexDigits(b)}</span></React.Fragment>);
                asciiCells.push(<span key={j} data-off={o} style={on ? hlStyle : undefined}>{b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.'}</span>);
            }
            lines.push(
                <div key={r} data-row={r} style={{ whiteSpace: 'pre' }}>
                    <span style={{ color: 'var(--text-muted)' }}>{(r * bytesPerRow).toString(16).padStart(5, '0')}</span>
                    {hexCells}
                    <span>{'   '}</span>
                    {asciiCells}
                </div>,
            );
        }
        return (
            <div
                ref={hexRef}
                className="vw-scroll vw-code"
                onClick={onHexClick}
                style={{ flex: 1, minHeight: 0, minWidth: 0, overflow: 'auto', padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', cursor: 'default' }}
                aria-label={t('preview.pcap.bytes')}
            >
                {lines}
                {d.length > HEX_LIMIT && <div className="vw-note" style={{ padding: 'var(--space-3) 0' }}>{t('preview.pcap.bytesTruncated', { shown: fmtInt(HEX_LIMIT), total: fmtInt(d.length) })}</div>}
            </div>
        );
    })();

    const detailBody = detail ? (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: wide ? 'row' : 'column' }}>
            {treePane}
            <div style={{ [wide ? 'borderLeft' : 'borderTop']: '1px solid var(--border-color)', flex: wide ? '0 0 auto' : 1, width: wide ? 'min(46%, 600px)' : undefined, minHeight: 0, display: 'flex', background: 'var(--code-bg)' }}>
                {hexPane}
            </div>
        </div>
    ) : (
        <StatusPane tone="info" filled={false}>{t('preview.pcap.selectPacket')}</StatusPane>
    );

    // ── bar / filter row ──
    const pct = (x: number) => Math.floor(x * 100);
    const filterRow = (
        <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'} style={{ background: 'var(--bar-sunken)' }}>
            <Filter size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            <input
                className="vw-field"
                value={filterText}
                spellCheck={false}
                placeholder={t('preview.pcap.filterPlaceholder')}
                title={t('preview.pcap.filterHelp')}
                aria-invalid={filterError !== null}
                onChange={e => { setFilterText(e.target.value); if (filterError) setFilterError(null); }}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyFilter(); } else if (e.key === 'Escape' && filterText) { e.stopPropagation(); clearFilter(); } }}
                style={{ flex: '1 1 200px', minWidth: 0, fontFamily: 'var(--font-mono)', padding: 'var(--space-2) var(--space-3)', borderColor: filterError ? 'var(--danger)' : undefined }}
            />
            <div className="vw-bar-actions" style={{ marginLeft: 0 }}>
                <button className="ui-tab-btn" onClick={applyFilter}>{t('preview.pcap.filterApply')}</button>
                {(applied || filterText) && (
                    <button className="ui-tab-btn" onClick={clearFilter} title={t('preview.pcap.filterClear')}><X size={13} /></button>
                )}
                <span className="vw-bar-note" style={filterError ? { color: 'var(--danger)', whiteSpace: 'normal' } : undefined}>
                    {filterError
                        ? filterErrorText(filterError)
                        : filtering
                            ? t('preview.pcap.filtering', { percent: pct(run?.node === applied ? run?.progress ?? 0 : 0) })
                            : applied
                                ? t('preview.pcap.filterCount', { shown: fmtInt(rows), total: fmtInt(cap.count) })
                                : t('preview.pcap.packetCount', { n: fmtInt(cap.count) })}
                </span>
            </div>
        </div>
    );

    const notes: string[] = [];
    if (cap.truncated === 'limit') notes.push(t('preview.pcap.truncatedLimit', { n: fmtInt(MAX_PACKETS) }));
    if (cap.truncated === 'cut') notes.push(t('preview.pcap.truncatedCut'));
    if (headOnly) notes.push(t('preview.pcap.truncatedHead', { mb: MAX_CAPTURE_BYTES / 1048576 }));

    const tabItems = [
        { key: 'packets' as Tab, label: t('preview.pcap.tabPackets') },
        { key: 'stats' as Tab, label: t('preview.pcap.tabStats') },
    ];

    if (compact) {
        return (
            <div ref={rootRef} className="vw-shell" style={{ minHeight: '250px' }}>
                {list}
            </div>
        );
    }

    const showDetailOnly = narrow && detailOpen && detail !== null;

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: '400px' }}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Network size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && (
                    <span className="vw-bar-note">
                        {cap.format === 'pcapng' ? 'pcapng' : 'pcap'} · {[...new Set(cap.interfaces.map(i => linktypeName(i.linktype)))].join(', ')}
                    </span>
                )}
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} items={tabItems} onChange={setTab} stretch={narrow} />
                </div>
                {tab === 'packets' && (
                    <div className="vw-bar-actions">
                        <button
                            className="ui-tab-btn"
                            onClick={() => setTimeMode(m => (m === 'rel' ? 'abs' : 'rel'))}
                            title={t('preview.pcap.timeToggle')}
                        >
                            <Clock size={13} /> {timeMode === 'rel' ? t('preview.pcap.timeRel') : t('preview.pcap.timeAbs')}
                        </button>
                        <button
                            className={`ui-tab-btn${colorize ? ' is-active' : ''}`}
                            onClick={() => setColorize(c => !c)}
                            title={t('preview.pcap.coloring')}
                        >
                            <Palette size={13} />{!narrow && <> {t('preview.pcap.coloring')}</>}
                        </button>
                    </div>
                )}
            </div>

            {notes.map(n => <div key={n} className="vw-note vw-note--ruled">{n}</div>)}

            {tab === 'packets' ? (
                showDetailOnly ? (
                    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                        <div className="vw-bar" style={{ background: 'var(--bar-sunken)' }}>
                            <button className="ui-tab-btn" onClick={() => setDetailOpen(false)}>
                                <ArrowLeft size={13} /> {t('preview.pcap.back')}
                            </button>
                            <span className="vw-bar-note ui-text-ellipsis" style={{ flex: 1, minWidth: 0 }}>
                                #{(selected ?? 0) + 1} · {detail.summary.proto} · {detail.summary.info}
                            </span>
                        </div>
                        {detailBody}
                    </div>
                ) : (
                    <>
                        {filterRow}
                        {narrow ? list : (
                            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                                <div style={{ flex: '1 1 52%', minHeight: 120, display: 'flex' }}>{list}</div>
                                <div style={{ flex: '1 1 48%', minHeight: 140, display: 'flex', borderTop: '1px solid var(--border-color)' }}>
                                    {detailBody}
                                </div>
                            </div>
                        )}
                    </>
                )
            ) : (
                <StatsPane session={session} stats={stats} progress={statsProgress} />
            )}
        </div>
    );
};

// ───────────────────────── statistics tab ─────────────────────────

type ConvTab = 'ip' | 'tcp' | 'udp';

const StatsPane: React.FC<{ session: CaptureSession; stats: Stats | null; progress: number }> = ({ session, stats, progress }) => {
    const { t } = useTranslation();
    const cap = session.cap;
    const [convTab, setConvTab] = useState<ConvTab>('ip');
    const duration = session.duration();
    const totalBytes = useMemo(() => { let b = 0; for (let i = 0; i < cap.count; i++) b += cap.origlen[i]; return b; }, [cap]);
    const firstTs = session.t0 < cap.count ? session.timeText(session.t0, 'abs') : '—';
    let lastIdx = -1;
    for (let i = cap.count - 1; i >= 0; i--) if (!Number.isNaN(cap.tsSec[i])) { lastIdx = i; break; }
    const lastTs = lastIdx >= 0 ? session.timeText(lastIdx, 'abs') : '—';

    const res = cap.interfaces[0]?.tsresol;
    const resText = !res ? '—' : res.base === 10
        ? (res.exp === 6 ? t('preview.pcap.resMicro') : res.exp === 9 ? t('preview.pcap.resNano') : `10^-${res.exp} s`)
        : `2^-${res.exp} s`;

    const kv = (k: string, v: React.ReactNode) => (
        <React.Fragment key={k}><span className="vw-kv-key">{k}</span><span className="vw-kv-value">{v}</span></React.Fragment>
    );
    const sec = cap.sections[0];

    const convRows: ConvRow[] = stats ? topConversations(convTab === 'ip' ? stats.ipConvs : convTab === 'tcp' ? stats.tcpConvs : stats.udpConvs, 50) : [];
    const hier = stats ? flattenHierarchy(stats.hierarchy) : [];
    const num: React.CSSProperties = { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' };

    return (
        <div className="vw-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div className="vw-card">
                <div className="vw-card-label">{t('preview.pcap.captureInfo')}</div>
                <div className="vw-kv">
                    {kv(t('preview.pcap.fileFormat'), `${cap.format === 'pcapng' ? 'pcapng' : 'libpcap'} ${cap.version}`)}
                    {kv(t('preview.pcap.byteOrder'), cap.bigEndian ? t('preview.pcap.bigEndian') : t('preview.pcap.littleEndian'))}
                    {kv(t('preview.pcap.timeResolution'), resText)}
                    {kv(t('preview.pcap.fileSize'), fmtBytes(cap.totalBytes))}
                    {kv(t('preview.pcap.packets'), fmtInt(cap.count))}
                    {kv(t('preview.pcap.bytesTotal'), `${fmtBytes(totalBytes)} (${fmtInt(totalBytes)})`)}
                    {kv(t('preview.pcap.firstPacket'), firstTs)}
                    {kv(t('preview.pcap.lastPacket'), lastTs)}
                    {kv(t('preview.pcap.duration'), t('preview.pcap.seconds', { value: duration.toFixed(3) }))}
                    {duration > 0 && kv(t('preview.pcap.avgRate'), `${fmtBytes(totalBytes / duration)}/s · ${(cap.count / duration).toFixed(1)} pkt/s`)}
                    {sec?.hardware && kv(t('preview.pcap.hardware'), sec.hardware)}
                    {sec?.os && kv(t('preview.pcap.os'), sec.os)}
                    {sec?.application && kv(t('preview.pcap.application'), sec.application)}
                    {cap.sections.flatMap(s => s.comments).map((c, i) => kv(`${t('preview.pcap.comment')}${i ? ` ${i + 1}` : ''}`, c))}
                    {cap.skippedBlocks > 0 && kv(t('preview.pcap.skippedBlocks'), fmtInt(cap.skippedBlocks))}
                    {stats && stats.malformed > 0 && kv(t('preview.pcap.malformed'), fmtInt(stats.malformed))}
                </div>
            </div>

            <div className="vw-card">
                <div className="vw-card-label">{t('preview.pcap.interfaces')} ({cap.interfaces.length})</div>
                <div style={{ overflowX: 'auto' }} className="vw-scroll">
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>#</th><th>{t('preview.pcap.ifName')}</th><th>{t('preview.pcap.linkType')}</th><th style={num}>{t('preview.pcap.snaplen')}</th>
                        </tr></thead>
                        <tbody>
                            {cap.interfaces.map((itf, i) => (
                                <tr key={i}>
                                    <td>{i}</td>
                                    <td>{[itf.name, itf.description].filter(Boolean).join(' — ') || '—'}{itf.filter ? ` (${itf.filter})` : ''}</td>
                                    <td>{linktypeName(itf.linktype)} ({itf.linktype})</td>
                                    <td style={num}>{itf.snaplen || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {!stats && (
                <StatusPane tone="loading" filled={false}>{t('preview.pcap.statsScanning', { percent: Math.floor(progress * 100) })}</StatusPane>
            )}

            {stats && (
                <div className="vw-card">
                    <div className="vw-card-label">{t('preview.pcap.hierarchy')}</div>
                    <div style={{ overflowX: 'auto' }} className="vw-scroll">
                        <table className="vw-table vw-table--numeric">
                            <thead><tr>
                                <th>{t('preview.pcap.protocol')}</th><th style={num}>{t('preview.pcap.packets')}</th>
                                <th style={num}>{t('preview.pcap.percentPackets')}</th><th style={num}>{t('preview.pcap.bytesCol')}</th>
                                <th style={{ width: '30%' }} />
                            </tr></thead>
                            <tbody>
                                {hier.map(({ node, depth }, i) => {
                                    const share = stats.packets ? node.packets / stats.packets : 0;
                                    return (
                                        <tr key={i}>
                                            <td style={{ paddingLeft: `calc(${depth} * 16px + var(--space-4))`, whiteSpace: 'nowrap' }}>{protocolLabel(node.key)}</td>
                                            <td style={num}>{fmtInt(node.packets)}</td>
                                            <td style={num}>{(share * 100).toFixed(1)}%</td>
                                            <td style={num}>{fmtBytes(node.bytes)}</td>
                                            <td>
                                                <div style={{ height: 6, marginTop: 'var(--space-3)', background: 'var(--border-hairline)', borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                                                    <div style={{ width: `${share * 100}%`, height: '100%', background: 'var(--accent-solid)' }} />
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {stats && (
                <div className="vw-card">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}>
                        <div className="vw-card-label" style={{ marginBottom: 0 }}>{t('preview.pcap.conversations')}</div>
                        <ViewModeTabs
                            active={convTab}
                            onChange={setConvTab}
                            items={[
                                { key: 'ip', label: `IP (${fmtInt(stats.ipConvs.size)})` },
                                { key: 'tcp', label: `TCP (${fmtInt(stats.tcpConvs.size)})` },
                                { key: 'udp', label: `UDP (${fmtInt(stats.udpConvs.size)})` },
                            ]}
                        />
                    </div>
                    {convRows.length === 0 ? (
                        <div className="vw-note">{t('preview.pcap.convNone')}</div>
                    ) : (
                        <div style={{ overflowX: 'auto' }} className="vw-scroll">
                            <table className="vw-table vw-table--numeric">
                                <thead><tr>
                                    <th>{t('preview.pcap.addrA')}</th><th>{t('preview.pcap.addrB')}</th>
                                    <th style={num}>{t('preview.pcap.packets')}</th><th style={num}>{t('preview.pcap.bytesCol')}</th>
                                    <th style={num}>{t('preview.pcap.aToB')}</th><th style={num}>{t('preview.pcap.bToA')}</th>
                                    <th style={num}>{t('preview.pcap.convDuration')}</th>
                                </tr></thead>
                                <tbody>
                                    {convRows.map(r => (
                                        <tr key={`${r.a}|${r.b}`}>
                                            <td style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>{r.a}</td>
                                            <td style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap' }}>{r.b}</td>
                                            <td style={num}>{fmtInt(r.packets)}</td>
                                            <td style={num}>{fmtBytes(r.bytes)}</td>
                                            <td style={num}>{fmtInt(r.packetsAB)} / {fmtBytes(r.bytesAB)}</td>
                                            <td style={num}>{fmtInt(r.packets - r.packetsAB)} / {fmtBytes(r.bytes - r.bytesAB)}</td>
                                            <td style={num}>{Number.isFinite(r.last - r.first) ? (r.last - r.first).toFixed(3) : '—'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    <div className="vw-note" style={{ padding: 'var(--space-3) 0 0' }}>{t('preview.pcap.convTop', { n: 50 })}</div>
                </div>
            )}
        </div>
    );
};

export default PcapPreview;
