import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CircuitBoard, Loader2, Maximize2, PanelRight } from 'lucide-react';
import { buildChildrenUrl, buildContentUrl } from '../Common/fileUrls';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import {
    centerMessageStyle, checkLabelStyle, drawerPanelStyle, headerActionsStyle, headerBarStyle, hintStyle, hintTextStyle, narrowHeaderStyle, overlayBadgeStyle, scrimStyle,
    rowCountStyle, rowNameStyle, rowStyle, sectionTitleStyle, sidePanelStyle, smallButtonActiveStyle,
    smallButtonStyle, swatchStyle, TEXT_DIM,
} from '../Common/previewPanelStyles';
import { drawSch, IC_BG, symDisplayName } from './ic/icDraw';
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
            <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: IC_BG, color: '#e6edf3' }}>
                <div style={{ ...headerBarStyle, color: '#ffb74d' }}>
                    <AlertCircle size={15} /> {t('preview.ic.notXschem')}
                </div>
                <pre style={{ flex: 1, margin: 0, padding: 'var(--space-5) var(--space-6)', overflow: 'auto', fontFamily: 'var(--font-mono)', fontSize: 'var(--text-2)', lineHeight: 'var(--leading-normal)', color: TEXT_DIM, whiteSpace: 'pre' }}>{notXschem}</pre>
            </div>
        );
    }

    return (
        <div ref={rootRef} style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: IC_BG, color: '#e6edf3', position: 'relative', minHeight: compact ? '250px' : '400px' }}>
            {!compact && (
                <div style={narrow ? { ...headerBarStyle, ...narrowHeaderStyle } : headerBarStyle}>
                    <CircuitBoard size={15} color="#4fe07a" />
                    <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-semibold)', minWidth: 0 }}>{filename}</span>
                    {loaded && !narrow && <span style={{ color: TEXT_DIM, whiteSpace: 'nowrap' }}>xschem {loaded.doc.version}</span>}
                    <div style={{ flex: 1 }} />
                    <div style={headerActionsStyle}>
                    <button onClick={fitNow} title={t('preview.fitToScreen')} style={smallButtonStyle}>
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                    <button onClick={panel.toggle} title={t('preview.ic.togglePanel')} style={{ ...smallButtonStyle, ...(panel.open ? smallButtonActiveStyle : {}) }}>
                        <PanelRight size={13} />
                    </button>
                    </div>
                </div>
            )}
            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
                    <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block', cursor: 'grab', touchAction: 'none' }} />
                    {loading && (
                        <div style={{ ...centerMessageStyle, background: 'rgba(11,14,19,0.85)', color: 'rgba(255,255,255,0.7)' }}>
                            <Loader2 size={28} color="#4fe07a" className="animate-spin" />
                            <span>{t('preview.loadingPreview')}</span>
                        </div>
                    )}
                    {error && (
                        <div style={{ ...centerMessageStyle, background: 'rgba(11,14,19,0.92)', color: '#fca5a5' }}>
                            <AlertCircle size={32} color="#ef4444" />
                            <span>{error}</span>
                        </div>
                    )}
                    {!loading && !error && loaded && !compact && !narrow && (
                        <div style={{ ...overlayBadgeStyle, bottom: '12px', left: '12px' }}>
                            <span>{t('preview.ic.wires', { count: loaded.doc.wires.length })}</span>
                            <span>{t('preview.ic.components', { count: loaded.doc.comps.length })}</span>
                            {status && <span>X {status.x.toFixed(1)}</span>}
                            {status && <span>Y {status.y.toFixed(1)}</span>}
                        </div>
                    )}
                    {!loading && !error && !narrow && <div style={hintStyle}>{t('preview.ic.panZoomHint')}</div>}
                    {!compact && !loading && !error && (
                        <div style={{ position: 'absolute', bottom: '40px', right: '12px', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                            <button onClick={() => zoomCenter(1.3)} title={t('preview.zoomIn')} style={{ ...smallButtonStyle, width: '30px', height: '30px', justifyContent: 'center', padding: 0, background: 'rgba(0,0,0,0.5)' }}>+</button>
                            <button onClick={() => zoomCenter(1 / 1.3)} title={t('preview.zoomOut')} style={{ ...smallButtonStyle, width: '30px', height: '30px', justifyContent: 'center', padding: 0, background: 'rgba(0,0,0,0.5)' }}>−</button>
                        </div>
                    )}
                </div>

                {panel.open && loaded && (
                    <>
                    {narrow && <div style={scrimStyle} onClick={panel.close} />}
                    <aside style={narrow ? { ...sidePanelStyle, ...drawerPanelStyle } : sidePanelStyle}>
                        <div style={{ ...sectionTitleStyle, marginTop: 'var(--space-1)' }}>{t('preview.ic.display')}</div>
                        <label style={checkLabelStyle}>
                            <input type="checkbox" checked={showLabels} onChange={e => setShowLabels(e.target.checked)} style={{ accentColor: 'var(--accent-primary)' }} />
                            {t('preview.ic.showNetLabels')}
                        </label>

                        <div style={sectionTitleStyle}>{t('preview.ic.instances')}<span style={{ flex: 1 }} /><span>{loaded.doc.comps.length}</span></div>
                        {loaded.doc.comps.map((c, i) => (
                            <div key={i} style={{ ...rowStyle, cursor: 'default' }}>
                                <span style={rowNameStyle}>
                                    {c.p.name || '?'} <span style={{ color: TEXT_DIM }}>{symDisplayName(c.sym)}</span>
                                </span>
                                <span style={rowCountStyle}>{c.p.w ? `W=${c.p.w}` : (c.p.lab || '')}</span>
                            </div>
                        ))}

                        {nets.length > 0 && (
                            <>
                                <div style={sectionTitleStyle}>{t('preview.ic.nets')}<span style={{ flex: 1 }} /><span>{nets.length}</span></div>
                                {nets.map(([n, ct]) => (
                                    <div key={n} style={{ ...rowStyle, cursor: 'default' }}>
                                        <span style={swatchStyle(xcol(11))} />
                                        <span style={rowNameStyle}>{n}</span>
                                        <span style={rowCountStyle}>{ct}</span>
                                    </div>
                                ))}
                            </>
                        )}

                        {missing.length > 0 && (
                            <>
                                <div style={sectionTitleStyle}>{t('preview.ic.missingSymbols')}</div>
                                <div style={hintTextStyle}>
                                    {t('preview.ic.missingSymbolsNote')}
                                    <div style={{ color: '#ffb74d', marginTop: 'var(--space-2)' }}>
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
