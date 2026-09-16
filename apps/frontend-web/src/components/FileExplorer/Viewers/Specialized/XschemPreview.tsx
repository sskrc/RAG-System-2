import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CircuitBoard, Maximize2, PanelRight } from 'lucide-react';
import { buildChildrenUrl, buildContentUrl } from '../Common/fileUrls';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { drawSch, symDisplayName } from './ic/icDraw';
import { baseName, bboxSch, looksLikeXschem, parseXschem, xcol, type SymbolLibrary, type XschemDoc } from './ic/xschemParser';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';

// xschem schematic (.sch) / symbol (.sym) viewer. Symbols referenced by the
// schematic are resolved from sibling files in the same directory when the
// directory listing is available; otherwise built-in fallback symbols are used.

interface XschemPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    parentIno?: number;
    /** Already-fetched bytes, handed over by the .sch/.sym/.lib dispatcher. */
    initialText?: string;
    compact?: boolean;
}

interface Loaded {
    doc: XschemDoc;
    lib: SymbolLibrary;
    raw: string;
}

const XschemPreview: React.FC<XschemPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid, parentIno, initialText, compact = false }) => {
    const { t } = useTranslation();
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [notXschem, setNotXschem] = useState<string | null>(null);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [showLabels, setShowLabels] = useState(true);
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);
    const [missing, setMissing] = useState<string[]>([]);
    const [status, setStatus] = useState<{ x: number; y: number; k: number } | null>(null);

    const loadedRef = useRef<Loaded | null>(null);
    const showLabelsRef = useRef(showLabels);

    const { canvasRef, viewRef, fit, requestDraw, zoomCenter } = useCanvasViewport({
        yUp: false,
        draw: useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            const l = loadedRef.current;
            drawSch(ctx, v, l ? { doc: l.doc, lib: l.lib, showLabels: showLabelsRef.current } : null);
        }, []),
        onViewChange: useCallback((v: Viewport2D) => {
            if (!v.mouse) { setStatus(s => (s ? null : s)); return; }
            setStatus({ x: v.mouse[0], y: v.mouse[1], k: v.k });
        }, []),
    });

    useEffect(() => { showLabelsRef.current = showLabels; requestDraw(); }, [showLabels, requestDraw]);

    // Reset the per-file state during render when the load target changes
    // (React's "storing information from previous renders" pattern) rather than
    // from inside the load effect, so the previous file's schematic, error or
    // missing-symbol list is never committed for one frame under the new file.
    const [prevSource, setPrevSource] = useState({ fileUuid, shareToken, shareParentUuid, parentIno, initialText });
    if (prevSource.fileUuid !== fileUuid || prevSource.shareToken !== shareToken || prevSource.shareParentUuid !== shareParentUuid || prevSource.parentIno !== parentIno || prevSource.initialText !== initialText) {
        setPrevSource({ fileUuid, shareToken, shareParentUuid, parentIno, initialText });
        setLoading(true);
        setError(null);
        setNotXschem(null);
        setLoaded(null);
        setMissing([]);
    }

    useEffect(() => {
        let cancelled = false;
        loadedRef.current = null;

        (async () => {
            try {
                let text = initialText;
                if (text === undefined) {
                    const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                    text = await res.text();
                }
                if (cancelled) return;
                if (!looksLikeXschem(text)) {
                    setNotXschem(text.slice(0, 20000));
                    setLoading(false);
                    return;
                }
                const doc = parseXschem(text);
                const lib: SymbolLibrary = { syms: new Map(), missing: new Set() };
                const next: Loaded = { doc, lib, raw: text };
                loadedRef.current = next;
                setLoaded(next);
                viewRef.current.touched = false;
                fit(bboxSch(doc, lib));
                setMissing([...lib.missing]);
                setLoading(false);

                // Best-effort: pull referenced .sym files from the same directory.
                if (!lib.missing.size) return;
                const listUrl = buildChildrenUrl(parentIno, shareToken, shareParentUuid);
                if (!listUrl) return;
                const listRes = await apiFetchOptional(listUrl);
                if (!listRes || cancelled) return;
                const siblings = await listRes.json();
                if (!Array.isArray(siblings)) return;
                const byName = new Map<string, string>();
                for (const s of siblings) {
                    if (s?.kind === 'File' && s?.file_uuid && s?.name) byName.set(String(s.name).toLowerCase(), String(s.file_uuid));
                }
                let changed = false;
                for (const want of [...lib.missing]) {
                    const uuid = byName.get(want.toLowerCase());
                    if (!uuid) continue;
                    try {
                        const r = await apiFetchOptional(buildContentUrl(uuid, shareToken));
                        if (!r) continue;
                        const symText = await r.text();
                        if (cancelled) return;
                        lib.syms.set(baseName(want).toLowerCase(), parseXschem(symText));
                        changed = true;
                    } catch { /* ignore individual failures */ }
                }
                if (changed && !cancelled) {
                    lib.missing.clear();
                    bboxSch(doc, lib); // repopulates lib.missing for the still-unresolved ones
                    setMissing([...lib.missing]);
                    fit(bboxSch(doc, lib));
                }
            } catch (e) {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : String(e));
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [fileUuid, shareToken, shareParentUuid, parentIno, initialText, fit, viewRef]);

    const nets = React.useMemo(() => {
        const m = new Map<string, number>();
        if (loaded) for (const w of loaded.doc.wires) if (w.lab) m.set(w.lab, (m.get(w.lab) || 0) + 1);
        return [...m].sort((a, b) => a[0].localeCompare(b[0]));
    }, [loaded]);

    const fitNow = () => { const l = loadedRef.current; if (l) { viewRef.current.touched = false; fit(bboxSch(l.doc, l.lib)); } };

    if (notXschem !== null) {
        return (
            <div className="vw-shell">
                {/* The viewer apologising for the file rather than titling it. */}
                <div className="vw-bar" style={{ color: 'var(--warning)' }}>
                    <AlertCircle size={15} /> {t('preview.ic.notXschem')}
                </div>
                <pre className="vw-code vw-scroll" style={{ flex: 1, margin: 0, padding: 'var(--space-5) var(--space-6)', overflow: 'auto', lineHeight: 'var(--leading-normal)', whiteSpace: 'pre' }}>{notXschem}</pre>
            </div>
        );
    }

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                    <CircuitBoard size={15} />
                    <span className="vw-bar-title">{filename}</span>
                    {loaded && !narrow && <span className="vw-bar-note">xschem {loaded.doc.version}</span>}
                    <div className="vw-bar-actions">
                    <button onClick={fitNow} title={t('preview.fitToScreen')} className="ui-tab-btn">
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                    <button onClick={panel.toggle} title={t('preview.ic.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                        <PanelRight size={13} />
                    </button>
                    </div>
                </div>
            )}
            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                {/* The schematic is drawn in xschem's own colours, so the
                    rectangle it occupies is a media stage: its ground and
                    everything floating on it stay fixed across themes. */}
                <div className="vw-stage">
                    <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab', touchAction: 'none' }} />
                    {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.loadingPreview')}</StatusPane>}
                    {error && <StatusPane tone="error" overlay onMedia>{error}</StatusPane>}
                    {!loading && !error && loaded && !compact && !narrow && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim" style={{ pointerEvents: 'none' }}>
                            <span>{t('preview.ic.wires', { count: loaded.doc.wires.length })}</span>
                            <span>{t('preview.ic.components', { count: loaded.doc.comps.length })}</span>
                            {status && <span>X {status.x.toFixed(1)}</span>}
                            {status && <span>Y {status.y.toFixed(1)}</span>}
                        </div>
                    )}
                    {!loading && !error && !narrow && <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.ic.panZoomHint')}</div>}
                    {!compact && !loading && !error && (
                        <div className="vw-plate" style={{ position: 'absolute', bottom: '40px', right: '12px', flexDirection: 'column', padding: 'var(--space-2)' }}>
                            <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>+</button>
                            <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} className="vw-media-btn" style={{ width: '30px', height: '30px' }}>−</button>
                        </div>
                    )}
                </div>

                {panel.open && loaded && (
                    <>
                    {narrow && <div className="vw-scrim" onClick={panel.close} />}
                    <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                        <div className="vw-section">{t('preview.ic.display')}</div>
                        <label className="vw-row">
                            <input type="checkbox" checked={showLabels} onChange={e => setShowLabels(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                            {t('preview.ic.showNetLabels')}
                        </label>

                        <div className="vw-section">{t('preview.ic.instances')}<span style={{ flex: 1 }} /><span>{loaded.doc.comps.length}</span></div>
                        {loaded.doc.comps.map((c, i) => (
                            <div key={i} className="vw-row" style={{ cursor: 'default' }}>
                                <span className="vw-row-name">
                                    {c.p.name || '?'} <span style={{ color: 'var(--text-muted)' }}>{symDisplayName(c.sym)}</span>
                                </span>
                                <span className="vw-row-count">{c.p.w ? `W=${c.p.w}` : (c.p.lab || '')}</span>
                            </div>
                        ))}

                        {nets.length > 0 && (
                            <>
                                <div className="vw-section">{t('preview.ic.nets')}<span style={{ flex: 1 }} /><span>{nets.length}</span></div>
                                {nets.map(([n, ct]) => (
                                    <div key={n} className="vw-row" style={{ cursor: 'default' }}>
                                        {/* Drawing data: xschem colour 11 is the
                                            one the canvas paints net labels in,
                                            so the chip has to say the same thing
                                            the picture does. */}
                                        <span className="vw-swatch" style={{ background: xcol(11) }} />
                                        <span className="vw-row-name">{n}</span>
                                        <span className="vw-row-count">{ct}</span>
                                    </div>
                                ))}
                            </>
                        )}

                        {missing.length > 0 && (
                            <>
                                <div className="vw-section">{t('preview.ic.missingSymbols')}</div>
                                <div className="vw-note">
                                    {t('preview.ic.missingSymbolsNote')}
                                    <div style={{ color: 'var(--warning)', marginTop: 'var(--space-2)' }}>
                                        {missing.map(m => <div key={m}>{m}</div>)}
                                    </div>
                                </div>
                            </>
                        )}
                    </aside>
                    </>
                )}
            </div>
        </div>
    );
};

export default XschemPreview;
