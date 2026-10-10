import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, CircuitBoard, Layers, Maximize2, PanelRight } from 'lucide-react';
import { buildChildrenUrl, buildContentUrl } from '../Common/fileUrls';
import { createAssetResolver, normalizeChildrenListing } from '../Common/siblings';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useCanvasViewport, type Viewport2D } from '../Common/useCanvasViewport';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { baseName, bbOk, fmt, parseSexpr, type BB } from './ic/kicadSexpr';
import { footprintBoard, parseFootprintFile, parsePCB, pcbHit, type Footprint, type PcbDoc, type PcbHit } from './ic/kicadPcb';
import { newSymbolIndex, parseLibLegacy, parseSymLib, symFind, type KiSymbol, type SymbolIndex } from './ic/kicadSym';
import { compBB, parseSchematic, schBBox, schHit, type SchDoc } from './ic/kicadSch';
import { parseNetlistText, type NetlistDoc } from './ic/kicadNetlist';
import { parseProject, type ProjectSummary } from './ic/kicadProject';
import { sniffKicad, looksBinary, looksLikeEagle, looksLikeEagleBin, type KicadKind } from './ic/ecadSniff';
import { parseEagle, parseEagleTree, type EagleDoc, type EaglePackage } from './ic/eagleXml';
import { parseEagleBin } from './ic/eagleBin';
import {
    defaultPcbOptions, defaultSchOptions, drawLib, drawPcb, drawSch, layerRows, libBBox,
    type LibSelection, type PcbOptions, type SchOptions,
} from './ic/kicadDraw';
import { apiFetch, apiFetchOptional } from '../../../../lib/api';

// Electronic CAD viewer.
//
// KiCad: board (.kicad_pcb), schematic (.kicad_sch and the legacy EESchema
// .sch), symbol library (.kicad_sym / legacy .lib), footprint (.kicad_mod),
// netlist (.net) and project (.kicad_pro).
//
// EAGLE (XML, file format v6+): board (.brd), schematic (.sch) and library
// (.lbr). `ic/eagleXml.ts` converts those into the same board/sheet/symbol
// models, so everything below — layers, nets, hit-testing, the panel — is
// shared rather than duplicated.
//
// Everything is parsed in the browser from the file bytes. Files a KiCad
// schematic depends on — sub-sheets and legacy symbol libraries — are resolved
// best-effort from the sibling listing of the same directory, the same way
// XschemPreview resolves .sym files. EAGLE keeps every sheet in one file, so
// its sheet list switches locally instead.

interface EcadPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
    parentIno?: number;
    /** Already-fetched text, handed over by the .sch/.sym/.lib dispatcher. */
    initialText?: string;
    /** The same, for a pre-v6 EAGLE file, which is binary and has no text form. */
    initialBytes?: Uint8Array;
    compact?: boolean;
}

type DrawPayload =
    | { t: 'pcb'; st: Parameters<typeof drawPcb>[2] }
    | { t: 'sch'; st: Parameters<typeof drawSch>[2] }
    | { t: 'lib'; st: Parameters<typeof drawLib>[2] };

interface SelInfo { bb: BB | null; rows: Array<[string, string]>; title: string }

/** Sibling files are only fetched once per directory. */
interface Sibling { uuid: string; name: string }

const MAX_SIDE_LIST = 400;

const EcadPreview: React.FC<EcadPreviewProps> = ({
    fileUuid, filename, shareToken, shareParentUuid, parentIno, initialText, initialBytes,
    compact = false,
}) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow, compact);

    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [fallback, setFallback] = useState<{ text: string; binary: boolean } | null>(null);
    const [kind, setKind] = useState<KicadKind | null>(null);

    const [pcb, setPcb] = useState<PcbDoc | null>(null);
    const [sch, setSch] = useState<SchDoc | null>(null);
    const [symbols, setSymbols] = useState<KiSymbol[]>([]);
    const [libSel, setLibSel] = useState<LibSelection | null>(null);
    const [libUnit, setLibUnit] = useState(1);
    const [netlist, setNetlist] = useState<NetlistDoc | null>(null);
    const [project, setProject] = useState<ProjectSummary | null>(null);
    /** Set for an EAGLE file; labels the header and switches the sheet list to in-file sheets. */
    const [eagle, setEagle] = useState<{ version: string; sheets: SchDoc[]; packages: EaglePackage[] } | null>(null);
    const [sheetIdx, setSheetIdx] = useState(0);

    const [pcbOpt, setPcbOpt] = useState<PcbOptions>(defaultPcbOptions);
    const [schOpt, setSchOpt] = useState<SchOptions>(defaultSchOptions);
    const [hlNet, setHlNet] = useState(0);
    const [sel, setSel] = useState<SelInfo | null>(null);
    const [netQuery, setNetQuery] = useState('');
    const [fpQuery, setFpQuery] = useState('');
    const [netTab, setNetTab] = useState<'nets' | 'comps'>('nets');
    const [missing, setMissing] = useState<string[]>([]);
    const [clipped, setClipped] = useState(false);
    const [sheetBusy, setSheetBusy] = useState('');
    const [layerVer, setLayerVer] = useState(0);
    const [status, setStatus] = useState<{ x: number; y: number } | null>(null);

    // The symbol index and layer visibility live in refs: the renderer reads them
    // every frame and React state would force a copy on every toggle.
    const indexRef = useRef<SymbolIndex>(newSymbolIndex());
    const visRef = useRef<Map<string, boolean>>(new Map());
    const drawRef = useRef<DrawPayload | null>(null);
    const siblingsRef = useRef<Sibling[] | null>(null);
    const clickRef = useRef<(world: [number, number]) => void>(() => { /* set once the document is parsed */ });

    const isCanvasKind = kind === 'pcb' || kind === 'sch' || kind === 'symlib' || kind === 'footprint';

    const { canvasRef, viewRef, fit, requestDraw, centerOn } = useCanvasViewport({
        yUp: false,
        draw: useCallback((ctx: CanvasRenderingContext2D, v: Viewport2D) => {
            const d = drawRef.current;
            if (!d) { drawPcb(ctx, v, null); return; }
            if (d.t === 'pcb') drawPcb(ctx, v, d.st);
            else if (d.t === 'sch') drawSch(ctx, v, d.st);
            else drawLib(ctx, v, d.st);
        }, []),
        onClick: useCallback((world: [number, number]) => clickRef.current(world), []),
        onViewChange: useCallback((v: Viewport2D) => {
            if (!v.mouse) { setStatus(s => (s ? null : s)); return; }
            setStatus({ x: v.mouse[0], y: v.mouse[1] });
        }, []),
    });

    /** Frame a bounding box without zooming past 40x the current scale. */
    const zoomToBox = useCallback((b: BB | null, pad = 0.3) => {
        if (!bbOk(b)) return;
        const v = viewRef.current;
        const bw = Math.max(b[2] - b[0], 0.4);
        const bh = Math.max(b[3] - b[1], 0.4);
        const k = Math.min(v.w / (bw * (1 + pad * 2)), v.h / (bh * (1 + pad * 2)), v.k * 40);
        centerOn((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, k);
    }, [centerOn, viewRef]);

    /* ------------------------------------------------------------------ loading */

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError(null);
        setFallback(null);
        setKind(null);
        setPcb(null); setSch(null); setSymbols([]); setLibSel(null); setNetlist(null); setProject(null);
        setEagle(null); setSheetIdx(0);
        setSel(null); setHlNet(0); setMissing([]); setClipped(false); setNetQuery(''); setFpQuery(''); setLibUnit(1);
        indexRef.current = newSymbolIndex();
        visRef.current = new Map();
        siblingsRef.current = null;
        drawRef.current = null;

        (async () => {
            try {
                let text = initialText;
                let bytes = initialBytes;
                if (text === undefined && bytes === undefined) {
                    const res = await apiFetch(buildContentUrl(fileUuid, shareToken));
                    // Pre-v6 EAGLE is binary, so the bytes are kept whole and only
                    // decoded once they turn out to be one of the text formats.
                    const raw = new Uint8Array(await res.arrayBuffer());
                    if (looksLikeEagleBin(raw)) bytes = raw;
                    else text = new TextDecoder().decode(raw);
                }
                if (cancelled) return;

                if (bytes !== undefined || (text !== undefined && looksLikeEagle(text))) {
                    const doc: EagleDoc = bytes !== undefined
                        ? parseEagleTree(parseEagleBin(bytes), filename)
                        : parseEagle(text as string, filename);
                    indexRef.current = doc.index;
                    setEagle({ version: doc.version, sheets: doc.sheets ?? [], packages: doc.packages ?? [] });
                    if (doc.kind === 'board' && doc.pcb) {
                        const P = doc.pcb;
                        applyLayerVisibility(P, visRef.current);
                        setKind('pcb');
                        setPcb(P);
                        drawRef.current = { t: 'pcb', st: { pcb: P, vis: visRef.current, net: 0, sel: null, opt: defaultPcbOptions() } };
                        viewRef.current.touched = false;
                        fit(bbOk(P.gbox) ? P.gbox : P.bbox);
                    } else if (doc.kind === 'schematic') {
                        setKind('sch');
                        const D = (doc.sheets ?? [])[0];
                        if (D) {
                            setSch(D);
                            drawRef.current = { t: 'sch', st: { doc: D, index: doc.index, opt: defaultSchOptions(), sel: null } };
                            viewRef.current.touched = false;
                            fit(schBBox(D));
                        }
                    } else {
                        setKind('symlib');
                        const list = doc.symbols ?? [];
                        const packages = doc.packages ?? [];
                        setSymbols(list);
                        const first: LibSelection | null = list.length
                            ? { kind: 'sym', sym: list[0], name: list[0].name, src: list[0].src }
                            : packages.length
                                ? { kind: 'fp', pcb: packages[0].pcb, name: packages[0].name, src: filename }
                                : null;
                        if (first) {
                            if (first.kind === 'fp') for (const n of first.pcb.order) visRef.current.set(n, true);
                            setLibSel(first);
                            drawRef.current = { t: 'lib', st: { sel: first, unit: 1, conv: 1, vis: visRef.current, opt: pcbOpt } };
                            viewRef.current.touched = false;
                            fit(libBBox(first, 1, 1));
                        }
                    }
                    setLoading(false);
                    return;
                }

                const k = sniffKicad(filename, text ?? '');
                if (!k) {
                    const body = text ?? '';
                    setFallback({ text: body.slice(0, 20000), binary: looksBinary(body) });
                    setKind(null);
                    setLoading(false);
                    return;
                }
                setKind(k);

                if (k === 'pcb' || k === 'footprint') {
                    const src = text ?? '';
                    const P = k === 'pcb' ? parsePCB(src, filename) : parseFootprintFile(src, filename);
                    applyLayerVisibility(P, visRef.current);
                    setPcb(P);
                    drawRef.current = { t: 'pcb', st: { pcb: P, vis: visRef.current, net: 0, sel: null, opt: defaultPcbOptions() } };
                    viewRef.current.touched = false;
                    fit(bbOk(P.gbox) ? P.gbox : P.bbox);
                } else if (k === 'sch') {
                    const D = parseSchematic(text ?? '', filename, indexRef.current);
                    setSch(D);
                    drawRef.current = { t: 'sch', st: { doc: D, index: indexRef.current, opt: defaultSchOptions(), sel: null } };
                    viewRef.current.touched = false;
                    fit(schBBox(D));
                } else if (k === 'symlib') {
                    const src = text ?? '';
                    const list = /EESchema-LIBRARY/.test(src.slice(0, 400))
                        ? parseLibLegacy(src, filename, indexRef.current)
                        : parseSymLib(parseSexpr(src), filename, indexRef.current);
                    setSymbols(list);
                    if (list.length) {
                        const s: LibSelection = { kind: 'sym', sym: list[0], name: list[0].name, src: list[0].src };
                        setLibSel(s);
                        drawRef.current = { t: 'lib', st: { sel: s, unit: 1, conv: 1, vis: visRef.current, opt: pcbOpt } };
                        viewRef.current.touched = false;
                        fit(libBBox(s, 1, 1));
                    }
                } else if (k === 'netlist') {
                    setNetlist(parseNetlistText(text ?? '', filename));
                } else if (k === 'project') {
                    setProject(parseProject(text ?? ''));
                }
                setLoading(false);
            } catch (e) {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : String(e));
                setLoading(false);
            }
        })();
        return () => { cancelled = true; };
        // `pcbOpt` is read only to seed the first draw state; the upkeep effect
        // below keeps it current, so it is deliberately not a dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileUuid, filename, shareToken, initialText, initialBytes, fit, viewRef]);

    /* -------------------------------------------------- sibling files (schematic) */

    // The one place a listing is still the right API: the libraries are found
    // by *pattern* (`<project>-cache.lib`), not named by the schematic, so
    // there is no path to resolve. It goes through `normalizeChildrenListing`
    // because the share listing reports `is_dir` where the authenticated one
    // reports `kind` - reading only the latter is why this found nothing at all
    // on a share link (viewer-relative-asset-resolution-2026-09-21.md).
    const listSiblings = useCallback(async (): Promise<Sibling[]> => {
        if (siblingsRef.current) return siblingsRef.current;
        const url = buildChildrenUrl(parentIno, shareToken, shareParentUuid);
        if (!url) { siblingsRef.current = []; return []; }
        try {
            const res = await apiFetchOptional(url);
            if (!res) { siblingsRef.current = []; return []; }
            const out: Sibling[] = normalizeChildrenListing(await res.json())
                .filter(entry => !entry.isDir && entry.fileUuid)
                .map(entry => ({ uuid: entry.fileUuid, name: entry.name }));
            siblingsRef.current = out;
            return out;
        } catch {
            siblingsRef.current = [];
            return [];
        }
    }, [parentIno, shareToken, shareParentUuid]);

    // A legacy schematic carries no symbol graphics: pull the project's .lib
    // files (usually `<project>-cache.lib`) out of the same directory.
    useEffect(() => {
        if (!sch || sch.fmt !== 'legacy') return;
        let cancelled = false;
        (async () => {
            const siblings = await listSiblings();
            if (cancelled || !siblings.length) return;
            const libs = siblings.filter(s => /\.lib$/i.test(s.name))
                .sort((a, b) => Number(/-cache\.lib$/i.test(b.name)) - Number(/-cache\.lib$/i.test(a.name)))
                .slice(0, 12);
            let changed = false;
            for (const l of libs) {
                try {
                    const r = await apiFetchOptional(buildContentUrl(l.uuid, shareToken));
                    if (!r) continue;
                    const txt = await r.text();
                    if (cancelled) return;
                    if (!/EESchema-LIBRARY/.test(txt.slice(0, 400))) continue;
                    parseLibLegacy(txt, l.name, indexRef.current);
                    changed = true;
                } catch { /* one unreadable library must not stop the rest */ }
            }
            if (changed && !cancelled) {
                sch.missing.clear();
                requestDraw();
                // `missing` is repopulated while drawing, so read it on the next frame.
                requestAnimationFrame(() => { if (!cancelled) { setMissing([...sch.missing]); setClipped(!!sch.clipped); } });
            }
        })();
        return () => { cancelled = true; };
    }, [sch, listSiblings, shareToken, requestDraw]);

    /**
     * Follow a hierarchical sheet into the file it names. The name is a path
     * relative to this schematic (`sub/power.kicad_sch`), so it is resolved as
     * one rather than reduced to a basename and looked up in a listing.
     */
    const openSheet = useCallback(async (file: string) => {
        const want = baseName(file).toLowerCase();
        if (!want) return;
        setSheetBusy(want);
        try {
            const resolveAsset = createAssetResolver({ baseFileUuid: fileUuid, shareToken });
            const sheetUrl = resolveAsset(file);
            const res = sheetUrl === file ? null : await apiFetchOptional(sheetUrl);
            if (!res) { setError(t('preview.kicad.sheetNotFound', { name: baseName(file) })); return; }
            const txt = await res.text();
            const D = parseSchematic(txt, baseName(file), indexRef.current);
            setSch(D);
            setSel(null);
            setError(null);
            drawRef.current = { t: 'sch', st: { doc: D, index: indexRef.current, opt: schOpt, sel: null } };
            viewRef.current.touched = false;
            fit(schBBox(D));
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setSheetBusy('');
        }
    }, [fileUuid, shareToken, schOpt, fit, viewRef, t]);

    /** EAGLE keeps every sheet in the one file, so switching is local. */
    const showEagleSheet = useCallback((i: number) => {
        const D = eagle?.sheets[i];
        if (!D) return;
        setSheetIdx(i);
        setSch(D);
        setSel(null);
        drawRef.current = { t: 'sch', st: { doc: D, index: indexRef.current, opt: schOpt, sel: null } };
        viewRef.current.touched = false;
        fit(schBBox(D));
    }, [eagle, schOpt, fit, viewRef]);

    /** Show one EAGLE package on its own, through the board renderer. */
    const showPackage = useCallback((pkg: EaglePackage) => {
        for (const n of pkg.pcb.order) if (!visRef.current.has(n)) visRef.current.set(n, true);
        const sel2: LibSelection = { kind: 'fp', pcb: pkg.pcb, name: pkg.name, src: filename };
        setLibSel(sel2);
        drawRef.current = { t: 'lib', st: { sel: sel2, unit: 1, conv: 1, vis: visRef.current, opt: pcbOpt } };
        viewRef.current.touched = false;
        fit(libBBox(sel2, 1, 1));
    }, [filename, pcbOpt, fit, viewRef]);

    /* ---------------------------------------------------------- draw state upkeep */

    useEffect(() => {
        const d = drawRef.current;
        if (!d) return;
        if (d.t === 'pcb' && d.st) { d.st.opt = pcbOpt; d.st.net = hlNet; d.st.sel = sel?.bb ?? null; }
        else if (d.t === 'sch' && d.st) { d.st.opt = schOpt; d.st.sel = sel?.bb ?? null; }
        else if (d.t === 'lib' && d.st) d.st.opt = pcbOpt;
        requestDraw();
    }, [pcbOpt, schOpt, hlNet, sel, layerVer, requestDraw]);

    // The renderer discovers unresolved symbols as it paints, so collect them after a frame.
    useEffect(() => {
        if (!sch) return;
        const id = requestAnimationFrame(() => { setMissing([...sch.missing]); setClipped(!!sch.clipped); });
        return () => cancelAnimationFrame(id);
    }, [sch]);

    const selectSymbol = useCallback((sym: KiSymbol) => {
        const s: LibSelection = { kind: 'sym', sym, name: sym.name, src: sym.src };
        setLibSel(s);
        setLibUnit(1);
        drawRef.current = { t: 'lib', st: { sel: s, unit: 1, conv: 1, vis: visRef.current, opt: pcbOpt } };
        viewRef.current.touched = false;
        fit(libBBox(s, 1, 1));
    }, [pcbOpt, fit, viewRef]);

    useEffect(() => {
        const d = drawRef.current;
        if (!d || d.t !== 'lib' || !d.st || d.st.sel.kind !== 'sym') return;
        d.st.unit = libUnit;
        viewRef.current.touched = false;
        fit(libBBox(d.st.sel, libUnit, 1));
    }, [libUnit, fit, viewRef]);

    /** Show one footprint of the board on its own, reusing the board renderer. */
    const showFootprint = useCallback((fp: Footprint) => {
        if (!pcb) return;
        const node = pcb.fpNodes.get(fp.name);
        if (!node) { zoomToBox(fp.bb); return; }
        try {
            const board = footprintBoard(node, fp.name);
            for (const name of board.order) if (!visRef.current.has(name)) visRef.current.set(name, true);
            const s: LibSelection = { kind: 'fp', pcb: board, name: fp.name, src: filename };
            setLibSel(s);
            drawRef.current = { t: 'lib', st: { sel: s, unit: 1, conv: 1, vis: visRef.current, opt: pcbOpt } };
            viewRef.current.touched = false;
            fit(libBBox(s, 1, 1));
        } catch {
            zoomToBox(fp.bb);
        }
    }, [pcb, filename, pcbOpt, fit, viewRef, zoomToBox]);

    /** Back to the whole board after inspecting one footprint. */
    const showBoard = useCallback(() => {
        if (!pcb) return;
        setLibSel(null);
        drawRef.current = { t: 'pcb', st: { pcb, vis: visRef.current, net: hlNet, sel: sel?.bb ?? null, opt: pcbOpt } };
        viewRef.current.touched = false;
        fit(bbOk(pcb.gbox) ? pcb.gbox : pcb.bbox);
    }, [pcb, hlNet, sel, pcbOpt, fit, viewRef]);

    /* --------------------------------------------------------------- interactions */

    const onCanvasClick = useCallback((world: [number, number]) => {
        const tol = 7 / viewRef.current.k;
        if (kind === 'pcb' && pcb && !libSel) {
            const hit = pcbHit(pcb, visRef.current, world[0], world[1], tol);
            setSel(hit ? describePcbHit(hit, t) : null);
            if (hit && 'net' in hit && hit.net) setHlNet(hit.net);
            return;
        }
        if (kind === 'sch' && sch) {
            const hit = schHit(sch, indexRef.current, world[0], world[1], tol);
            if (!hit) { setSel(null); return; }
            if (hit.kind === 'sheet') {
                setSel({ title: t('preview.kicad.sheet'), bb: hit.bb, rows: [[hit.sheet.name || '-', hit.sheet.file]] });
                if (hit.sheet.file) void openSheet(hit.sheet.file);
                return;
            }
            if (hit.kind === 'comp') {
                setSel({
                    title: hit.comp.ref || '?',
                    bb: hit.bb,
                    rows: [
                        [t('preview.kicad.value'), hit.comp.val || '-'],
                        [t('preview.kicad.symbol'), hit.comp.lib || '-'],
                        [t('preview.kicad.unit'), String(hit.comp.unit || 1)],
                    ],
                });
                return;
            }
            setSel({ title: t('preview.kicad.label'), bb: hit.bb, rows: [[hit.text, '']] });
        }
    }, [kind, pcb, sch, libSel, openSheet, viewRef, t]);

    useEffect(() => { clickRef.current = onCanvasClick; }, [onCanvasClick]);

    const fitNow = useCallback(() => {
        viewRef.current.touched = false;
        if (kind === 'sch' && sch) fit(schBBox(sch));
        else if (libSel) fit(libBBox(libSel, libUnit, 1));
        else if (pcb) fit(bbOk(pcb.gbox) ? pcb.gbox : pcb.bbox);
    }, [kind, sch, pcb, libSel, libUnit, fit, viewRef]);

    const toggleLayer = (name: string) => {
        visRef.current.set(name, visRef.current.get(name) === false);
        setLayerVer(v => v + 1);
    };
    const setAllLayers = (on: boolean) => {
        for (const k of visRef.current.keys()) visRef.current.set(k, on);
        setLayerVer(v => v + 1);
    };

    /* ---------------------------------------------------------------- derived data */

    const layers = useMemo(() => {
        const source = libSel?.kind === 'fp' ? libSel.pcb : pcb;
        return source ? layerRows(source).filter(l => l.count > 0) : [];
    }, [pcb, libSel]);

    const nets = useMemo(() => {
        if (!pcb) return [];
        const q = netQuery.trim().toLowerCase();
        return [...pcb.nets]
            .filter(([code, name]) => code > 0 && (!q || name.toLowerCase().includes(q)))
            .sort((a, b) => (pcb.netUse.get(b[0]) || 0) - (pcb.netUse.get(a[0]) || 0))
            .slice(0, MAX_SIDE_LIST);
    }, [pcb, netQuery]);

    const footprints = useMemo(() => {
        if (!pcb) return [];
        const q = fpQuery.trim().toLowerCase();
        return pcb.fps
            .filter(f => !q || f.ref.toLowerCase().includes(q) || f.value.toLowerCase().includes(q) || f.name.toLowerCase().includes(q))
            .slice(0, MAX_SIDE_LIST);
    }, [pcb, fpQuery]);

    const symbolList = useMemo(() => {
        const q = fpQuery.trim().toLowerCase();
        return symbols.filter(s => !q || s.name.toLowerCase().includes(q)).slice(0, MAX_SIDE_LIST);
    }, [symbols, fpQuery]);

    // Nothing to hang a side panel on for a project file, and an empty overlay
    // badge is just a floating pill.
    const hasPanel = isCanvasKind || !!netlist;
    const badges = useMemo(() => {
        const out: string[] = [];
        if (pcb && !libSel && kind === 'pcb') {
            out.push(t('preview.kicad.footprintCount', { count: pcb.fps.length }));
            out.push(t('preview.kicad.padCount', { count: pcb.pads.length }));
            out.push(t('preview.kicad.trackCount', { count: pcb.tracks.length }));
        } else if (pcb && kind === 'footprint') {
            out.push(t('preview.kicad.padCount', { count: pcb.pads.length }));
        }
        if (sch) {
            out.push(t('preview.kicad.componentCount', { count: sch.comps.length }));
            out.push(t('preview.kicad.wireCount', { count: sch.wires.length }));
        }
        return out;
    }, [pcb, sch, libSel, kind, t]);

    const schComps = useMemo(() => {
        if (!sch) return [];
        const q = fpQuery.trim().toLowerCase();
        return sch.comps
            .filter(c => !q || c.ref.toLowerCase().includes(q) || c.val.toLowerCase().includes(q) || c.lib.toLowerCase().includes(q))
            .slice(0, MAX_SIDE_LIST);
    }, [sch, fpQuery]);

    /* -------------------------------------------------------------------- render */

    if (fallback) {
        return (
            <div className="vw-shell">
                {/* The viewer apologising for the file rather than titling it. */}
                <div className="vw-bar" style={{ color: 'var(--warning)' }}>
                    <AlertCircle size={15} /> {fallback.binary ? t('preview.kicad.notKicadBinary') : t('preview.kicad.notKicad')}
                </div>
                {!fallback.binary && (
                    <pre className="vw-code vw-scroll" style={{
                        flex: 1, margin: 0, padding: 'var(--space-5) var(--space-6)', overflow: 'auto',
                        lineHeight: 'var(--leading-normal)', whiteSpace: 'pre',
                    }}>{fallback.text}</pre>
                )}
            </div>
        );
    }

    const header = (
        <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
            <CircuitBoard size={15} />
            <span className="vw-bar-title">
                {sch ? sch.name : filename}
            </span>
            {!narrow && kind && (
                <span className="vw-bar-note">
                    {eagle ? `EAGLE ${eagle.version} · ` : ''}{t(`preview.kicad.kind_${kind}`)}
                </span>
            )}
            {kind === 'netlist' && (
                <div className="vw-bar-tabs">
                    <ViewModeTabs
                        active={netTab}
                        stretch={narrow}
                        onChange={setNetTab}
                        items={[
                            { key: 'nets' as const, label: t('preview.kicad.nets') },
                            { key: 'comps' as const, label: t('preview.kicad.components') },
                        ]}
                    />
                </div>
            )}
            <div className="vw-bar-actions">
                {libSel?.kind === 'fp' && (
                    <button onClick={showBoard} className="ui-tab-btn">
                        <Layers size={13} />{!narrow && <> {t('preview.kicad.backToBoard')}</>}
                    </button>
                )}
                {isCanvasKind && (
                    <button onClick={fitNow} title={t('preview.fitToScreen')} className="ui-tab-btn">
                        <Maximize2 size={13} />{!narrow && <> {t('preview.fitToScreen')}</>}
                    </button>
                )}
                {hasPanel && (
                    <button onClick={panel.toggle} title={t('preview.ic.togglePanel')} className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}>
                        <PanelRight size={13} />
                    </button>
                )}
            </div>
        </div>
    );

    return (
        <div ref={rootRef} className="vw-shell" style={{ minHeight: compact ? '250px' : '400px' }}>
            {!compact && header}
            <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
                <div style={{ flex: 1, position: 'relative', minWidth: 0, overflow: isCanvasKind ? 'hidden' : 'auto' }}>
                    {/* The canvas stays mounted whatever the file turns out to be: the
                        viewport hook binds its listeners once, on mount. */}
                    <canvas
                        ref={canvasRef}
                        style={{
                            width: '100%', height: '100%', cursor: 'grab', touchAction: 'none',
                            display: isCanvasKind ? 'block' : 'none',
                        }}
                    />
                    {!isCanvasKind && (
                        <div style={{ padding: narrow ? 'var(--space-4)' : 'var(--space-6)' }}>
                            {netlist && <NetlistTables doc={netlist} tab={netTab} t={t} />}
                            {project && <ProjectInfo summary={project} t={t} />}
                        </div>
                    )}

                    {loading && <StatusPane tone="loading" overlay>{t('preview.loadingPreview')}</StatusPane>}
                    {error && !loading && <StatusPane tone="error" overlay>{error}</StatusPane>}

                    {isCanvasKind && !loading && !error && !compact && !narrow && (badges.length > 0 || clipped || !!pcb?.clipped) && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim" style={{ pointerEvents: 'none' }}>
                            {badges.map((b, i) => <span key={i}>{b}</span>)}
                            {(clipped || !!pcb?.clipped) && <span className="vw-plate-warning">{t('preview.kicad.clipped')}</span>}
                            {status && <span>X {fmt(status.x, 2)}</span>}
                            {status && <span>Y {fmt(status.y, 2)}</span>}
                        </div>
                    )}
                    {isCanvasKind && !loading && !error && !narrow && <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.ic.panZoomHint')}</div>}
                </div>

                {hasPanel && panel.open && !loading && (
                    <>
                        {narrow && <div className="vw-scrim" onClick={panel.close} />}
                        <aside className={narrow ? 'vw-panel vw-panel--drawer vw-scroll' : 'vw-panel vw-scroll'}>
                            {sel && (
                                <>
                                    <div className="vw-section">{t('preview.kicad.selection')}</div>
                                    <div style={{ padding: '0 var(--space-3)', fontWeight: 'var(--weight-semibold)' }}>{sel.title}</div>
                                    <KV rows={sel.rows} />
                                </>
                            )}

                            {layers.length > 0 && (
                                <>
                                    <div className="vw-section">
                                        {t('preview.kicad.layers')}
                                        <span style={{ flex: 1 }} />
                                        <button onClick={() => setAllLayers(true)} className="ui-tab-btn" style={{ padding: 'var(--space-1) var(--space-3)', fontSize: 'var(--text-1)' }}>{t('preview.ic.showAll')}</button>
                                        <button onClick={() => setAllLayers(false)} className="ui-tab-btn" style={{ padding: 'var(--space-1) var(--space-3)', fontSize: 'var(--text-1)' }}>{t('preview.ic.hideAll')}</button>
                                    </div>
                                    {layers.map(l => {
                                        const on = visRef.current.get(l.name) !== false;
                                        return (
                                            // `.is-off` dims the whole row, which is
                                            // what the hand-written pair of opacities
                                            // on the swatch and the name was doing.
                                            <div key={l.name} className={`vw-row${on ? '' : ' is-off'}`} onClick={() => toggleLayer(l.name)}>
                                                {/* The layer's own colour, as the board is painted. */}
                                                <span className="vw-swatch" style={{ background: l.color }} />
                                                <span className="vw-row-name">{l.name}</span>
                                                <span className="vw-row-count">{l.count}</span>
                                            </div>
                                        );
                                    })}
                                </>
                            )}

                            {pcb && (
                                <>
                                    <div className="vw-section">{t('preview.ic.display')}</div>
                                    {(['tracks', 'pads', 'zones', 'text', 'holes'] as const).map(key => (
                                        <label key={key} className="vw-row">
                                            <input
                                                type="checkbox"
                                                checked={pcbOpt[key]}
                                                onChange={e => setPcbOpt(o => ({ ...o, [key]: e.target.checked }))}
                                                style={{ accentColor: 'var(--accent-primary)' }}
                                            />
                                            {t(`preview.kicad.show_${key}`)}
                                        </label>
                                    ))}

                                </>
                            )}

                            {kind === 'pcb' && pcb && !libSel && (
                                <>
                                    <div className="vw-section">
                                        {t('preview.kicad.nets')}<span style={{ flex: 1 }} /><span>{pcb.nets.size}</span>
                                    </div>
                                    <input
                                        className="glass-input"
                                        style={{ marginBottom: 'var(--space-2)' }}
                                        value={netQuery}
                                        placeholder={t('preview.kicad.searchNet')}
                                        onChange={e => setNetQuery(e.target.value)}
                                    />
                                    {hlNet > 0 && (
                                        <button onClick={() => setHlNet(0)} className="ui-tab-btn" style={{ margin: 'var(--space-1) 0 var(--space-2)' }}>
                                            {t('preview.kicad.clearHighlight')}
                                        </button>
                                    )}
                                    {nets.map(([code, name]) => (
                                        <div
                                            key={code}
                                            className={`vw-row${hlNet === code ? ' is-active' : ''}`}
                                            onClick={() => setHlNet(hlNet === code ? 0 : code)}
                                        >
                                            <span className="vw-row-name">{name || t('preview.kicad.unnamedNet')}</span>
                                            <span className="vw-row-count">{pcb.netUse.get(code) || 0}</span>
                                        </div>
                                    ))}

                                    <div className="vw-section">
                                        {t('preview.kicad.footprints')}<span style={{ flex: 1 }} /><span>{pcb.fps.length}</span>
                                    </div>
                                    <input
                                        className="glass-input"
                                        style={{ marginBottom: 'var(--space-2)' }}
                                        value={fpQuery}
                                        placeholder={t('preview.kicad.searchPart')}
                                        onChange={e => setFpQuery(e.target.value)}
                                    />
                                    {footprints.map(f => (
                                        <div key={f.i} className="vw-row" onClick={() => showFootprint(f)} title={f.name}>
                                            <span className="vw-row-name">
                                                {f.ref || '?'} <span style={{ color: 'var(--text-muted)' }}>{f.value}</span>
                                            </span>
                                            <span className="vw-row-count">{f.layer === 'B.Cu' ? 'B' : 'F'}</span>
                                        </div>
                                    ))}

                                    <div className="vw-section">{t('preview.ic.info')}</div>
                                    <KV rows={boardInfoRows(pcb, t)} />
                                </>
                            )}

                            {sch && (
                                <>
                                    <div className="vw-section">{t('preview.ic.display')}</div>
                                    {(['frame', 'fields', 'allFields', 'hidden'] as const).map(key => (
                                        <label key={key} className="vw-row">
                                            <input
                                                type="checkbox"
                                                checked={schOpt[key]}
                                                onChange={e => setSchOpt(o => ({ ...o, [key]: e.target.checked }))}
                                                style={{ accentColor: 'var(--accent-primary)' }}
                                            />
                                            {t(`preview.kicad.sch_${key}`)}
                                        </label>
                                    ))}

                                    {eagle && eagle.sheets.length > 1 && (
                                        <>
                                            <div className="vw-section">
                                                {t('preview.kicad.sheets')}<span style={{ flex: 1 }} /><span>{eagle.sheets.length}</span>
                                            </div>
                                            {eagle.sheets.map((s2, i) => (
                                                <div
                                                    key={i}
                                                    className={`vw-row${i === sheetIdx ? ' is-active' : ''}`}
                                                    onClick={() => showEagleSheet(i)}
                                                >
                                                    <span className="vw-row-name">{s2.title.title || t('preview.kicad.sheetNumber', { n: i + 1 })}</span>
                                                    <span className="vw-row-count">{s2.comps.length}</span>
                                                </div>
                                            ))}
                                        </>
                                    )}

                                    {!eagle && sch.sheets.length > 0 && (
                                        <>
                                            <div className="vw-section">
                                                {t('preview.kicad.sheets')}<span style={{ flex: 1 }} /><span>{sch.sheets.length}</span>
                                            </div>
                                            {sch.sheets.map(s => (
                                                <div key={s.i} className="vw-row" onClick={() => void openSheet(s.file)} title={s.file}>
                                                    <span className="vw-row-name">{s.name || s.file}</span>
                                                    <span className="vw-row-count">{sheetBusy === baseName(s.file).toLowerCase() ? '…' : '→'}</span>
                                                </div>
                                            ))}
                                            <div className="vw-note">{t('preview.kicad.sheetHint')}</div>
                                        </>
                                    )}

                                    <div className="vw-section">
                                        {t('preview.kicad.components')}<span style={{ flex: 1 }} /><span>{sch.comps.length}</span>
                                    </div>
                                    <input
                                        className="glass-input"
                                        style={{ marginBottom: 'var(--space-2)' }}
                                        value={fpQuery}
                                        placeholder={t('preview.kicad.searchPart')}
                                        onChange={e => setFpQuery(e.target.value)}
                                    />
                                    {schComps.map(c => (
                                        <div
                                            key={c.i}
                                            className="vw-row"
                                            title={c.lib}
                                            onClick={() => {
                                                const bb = compBB(c, symFind(indexRef.current, c.lib));
                                                setSel({
                                                    title: c.ref || '?', bb,
                                                    rows: [
                                                        [t('preview.kicad.value'), c.val || '-'],
                                                        [t('preview.kicad.symbol'), c.lib || '-'],
                                                    ],
                                                });
                                                zoomToBox(bb);
                                            }}
                                        >
                                            <span className="vw-row-name">
                                                {c.ref || '?'} <span style={{ color: 'var(--text-muted)' }}>{c.val}</span>
                                            </span>
                                        </div>
                                    ))}

                                    {missing.length > 0 && (
                                        <>
                                            <div className="vw-section">{t('preview.kicad.missingSymbols')}</div>
                                            <div className="vw-note">
                                                {t('preview.kicad.missingSymbolsNote')}
                                                <div style={{ color: 'var(--warning)', marginTop: 'var(--space-2)' }}>
                                                    {missing.slice(0, 40).map(m => <div key={m}>{m}</div>)}
                                                </div>
                                            </div>
                                        </>
                                    )}

                                    <div className="vw-section">{t('preview.ic.info')}</div>
                                    <KV rows={schInfoRows(sch, t, eagle?.version)} />
                                </>
                            )}

                            {kind === 'symlib' && (
                                <>
                                    <div className="vw-section">
                                        {t('preview.kicad.symbols')}<span style={{ flex: 1 }} /><span>{symbols.length}</span>
                                    </div>
                                    <input
                                        className="glass-input"
                                        style={{ marginBottom: 'var(--space-2)' }}
                                        value={fpQuery}
                                        placeholder={t('preview.kicad.searchPart')}
                                        onChange={e => setFpQuery(e.target.value)}
                                    />
                                    {symbolList.map(s => (
                                        <div
                                            key={s.name}
                                            className={`vw-row${libSel?.name === s.name ? ' is-active' : ''}`}
                                            onClick={() => selectSymbol(s)}
                                        >
                                            <span className="vw-row-name">{s.name}</span>
                                            <span className="vw-row-count">{s.pins.length}</span>
                                        </div>
                                    ))}
                                    {libSel?.kind === 'sym' && libSel.sym.units > 1 && (
                                        <>
                                            <div className="vw-section">{t('preview.kicad.unit')}</div>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', padding: '0 var(--space-2)' }}>
                                                {Array.from({ length: libSel.sym.units }, (_, i) => i + 1).map(u => (
                                                    <button
                                                        key={u}
                                                        onClick={() => setLibUnit(u)}
                                                        className={`ui-tab-btn${libUnit === u ? ' is-active' : ''}`}
                                                    >{u}</button>
                                                ))}
                                            </div>
                                        </>
                                    )}
                                    {libSel?.kind === 'sym' && (
                                        <>
                                            <div className="vw-section">{t('preview.ic.info')}</div>
                                            <KV rows={symbolInfoRows(libSel.sym, t)} />
                                        </>
                                    )}
                                    {!symbols.length && <div className="vw-note">{t('preview.kicad.noSymbols')}</div>}

                                    {eagle && eagle.packages.length > 0 && (
                                        <>
                                            <div className="vw-section">
                                                {t('preview.kicad.footprints')}<span style={{ flex: 1 }} /><span>{eagle.packages.length}</span>
                                            </div>
                                            {eagle.packages.map(pkg => (
                                                <div
                                                    key={pkg.name}
                                                    className={`vw-row${libSel?.kind === 'fp' && libSel.name === pkg.name ? ' is-active' : ''}`}
                                                    onClick={() => showPackage(pkg)}
                                                >
                                                    <span className="vw-row-name">{pkg.name}</span>
                                                    <span className="vw-row-count">{pkg.pcb.pads.length}</span>
                                                </div>
                                            ))}
                                        </>
                                    )}
                                </>
                            )}

                            {kind === 'footprint' && pcb && (
                                <>
                                    <div className="vw-section">{t('preview.ic.info')}</div>
                                    <KV rows={footprintInfoRows(pcb, t)} />
                                </>
                            )}

                            {netlist && (
                                <>
                                    <div className="vw-section">{t('preview.ic.info')}</div>
                                    <KV
                                        rows={[
                                            [t('preview.kicad.source'), netlist.design.source || '-'],
                                            [t('preview.kicad.tool'), netlist.design.tool || '-'],
                                            [t('preview.kicad.date'), netlist.design.date || '-'],
                                            [t('preview.kicad.nets'), String(netlist.nets.length)],
                                            [t('preview.kicad.components'), String(netlist.comps.length)],
                                        ]}
                                    />
                                </>
                            )}
                        </aside>
                    </>
                )}
            </div>
        </div>
    );
};

/* -------------------------------------------------------------- panel fragments */

const KV: React.FC<{ rows: Array<[string, string]> }> = ({ rows }) => (
    <div className="vw-kv" style={{ padding: 'var(--space-1) var(--space-3)' }}>
        {rows.filter(r => r[1] !== '' && r[1] != null).map(([k, v], i) => (
            <React.Fragment key={`${k}-${i}`}>
                <div className="vw-kv-key">{k}</div>
                <div className="vw-kv-value">{v}</div>
            </React.Fragment>
        ))}
    </div>
);

type TFn = (key: string, opts?: Record<string, unknown>) => string;

/** Seed layer visibility from the file's own recorded state. */
function applyLayerVisibility(P: PcbDoc, vis: Map<string, boolean>): void {
    const hidden = new Set(P.layers.filter(l => l.hide).map(l => l.name));
    for (const name of P.order) vis.set(name, !hidden.has(name));
}

function describePcbHit(hit: PcbHit, t: TFn): SelInfo {
    if (hit.kind === 'pad') {
        const p = hit.pad;
        return {
            title: `${p.fp || '?'} · ${t('preview.kicad.pad')} ${p.num}`,
            bb: hit.bb,
            rows: [
                [t('preview.kicad.shape'), `${p.shape} ${fmt(p.w, 3)} × ${fmt(p.h, 3)} mm`],
                [t('preview.kicad.drill'), p.drill ? `${fmt(p.drill.w, 3)} mm` : '-'],
                [t('preview.kicad.layers'), p.layers.join(', ')],
                [t('preview.kicad.net'), hit.netName || '-'],
                [t('preview.kicad.pinFunction'), p.pinfn || '-'],
            ],
        };
    }
    if (hit.kind === 'via') {
        const v = hit.via;
        return {
            title: t('preview.kicad.via'),
            bb: hit.bb,
            rows: [
                [t('preview.kicad.size'), `${fmt(v.size, 3)} mm`],
                [t('preview.kicad.drill'), `${fmt(v.drill, 3)} mm`],
                [t('preview.kicad.layers'), v.layers.join(' – ')],
                [t('preview.kicad.net'), hit.netName || '-'],
            ],
        };
    }
    if (hit.kind === 'track') {
        const tr = hit.track;
        return {
            title: t('preview.kicad.track'),
            bb: hit.bb,
            rows: [
                [t('preview.kicad.layer'), tr.layer],
                [t('preview.kicad.width'), `${fmt(tr.w, 3)} mm`],
                [t('preview.kicad.length'), `${fmt(Math.hypot(tr.x2 - tr.x1, tr.y2 - tr.y1), 3)} mm`],
                [t('preview.kicad.net'), hit.netName || '-'],
            ],
        };
    }
    const f = hit.fp;
    return {
        title: f.ref || f.name,
        bb: hit.bb,
        rows: [
            [t('preview.kicad.value'), f.value || '-'],
            [t('preview.kicad.footprint'), f.name],
            [t('preview.kicad.layer'), f.layer],
            [t('preview.kicad.pads'), String(f.pads)],
            [t('preview.kicad.description'), f.descr || '-'],
            [t('preview.kicad.model3d'), f.models.join(', ') || '-'],
        ],
    };
}

function boardInfoRows(P: PcbDoc, t: TFn): Array<[string, string]> {
    const size = bbOk(P.edge) ? `${fmt(P.edge[2] - P.edge[0], 2)} × ${fmt(P.edge[3] - P.edge[1], 2)} mm` : '-';
    return [
        [t('preview.kicad.title'), P.title.title || '-'],
        [t('preview.kicad.rev'), P.title.rev || '-'],
        [t('preview.kicad.generator'), P.host || '-'],
        [t('preview.kicad.boardSize'), size],
        [t('preview.kicad.copperLayers'), String(P.cu.length)],
        [t('preview.kicad.thickness'), `${fmt(P.thickness, 2)} mm`],
        [t('preview.kicad.tracks'), String(P.tracks.length)],
        [t('preview.kicad.vias'), String(P.vias.length)],
        [t('preview.kicad.pads'), String(P.pads.length)],
        [t('preview.kicad.zones'), String(P.zones.length)],
    ];
}

function footprintInfoRows(P: PcbDoc, t: TFn): Array<[string, string]> {
    const f = P.fps[0];
    if (!f) return [[t('preview.kicad.pads'), String(P.pads.length)]];
    return [
        [t('preview.kicad.footprint'), f.name],
        [t('preview.kicad.description'), f.descr || '-'],
        [t('preview.kicad.tags'), f.tags || '-'],
        [t('preview.kicad.pads'), String(P.pads.length)],
        [t('preview.kicad.attributes'), f.attr || '-'],
        [t('preview.kicad.model3d'), f.models.join(', ') || '-'],
    ];
}

function schInfoRows(D: SchDoc, t: TFn, eagleVersion?: string): Array<[string, string]> {
    if (D.paperless) {
        const f = D.frame;
        return [
            [t('preview.kicad.title'), D.title.title || '-'],
            [t('preview.kicad.paper'), f ? `${fmt(f[2] - f[0], 1)} × ${fmt(f[3] - f[1], 1)} mm` : '-'],
            [t('preview.kicad.format'), eagleVersion ? `EAGLE ${eagleVersion}` : '-'],
            [t('preview.kicad.components'), String(D.comps.length)],
            [t('preview.kicad.labels'), String(D.labels.length)],
            [t('preview.kicad.junctions'), String(D.junctions.length)],
        ];
    }
    return [
        [t('preview.kicad.title'), D.title.title || '-'],
        [t('preview.kicad.rev'), D.title.rev || '-'],
        [t('preview.kicad.company'), D.title.company || '-'],
        [t('preview.kicad.date'), D.title.date || '-'],
        [t('preview.kicad.paper'), `${D.paper.name} (${fmt(D.paper.w, 1)} × ${fmt(D.paper.h, 1)} mm)`],
        [t('preview.kicad.format'), D.fmt === 'legacy' ? 'EESchema (KiCad 4/5)' : `S-expr v${D.version || '?'}`],
        [t('preview.kicad.labels'), String(D.labels.length)],
        [t('preview.kicad.junctions'), String(D.junctions.length)],
    ];
}

function symbolInfoRows(s: KiSymbol, t: TFn): Array<[string, string]> {
    return [
        [t('preview.kicad.symbol'), s.name],
        [t('preview.kicad.reference'), s.ref],
        [t('preview.kicad.pins'), String(s.pins.length)],
        [t('preview.kicad.units'), String(s.units)],
        [t('preview.kicad.power'), s.power ? 'yes' : 'no'],
        [t('preview.kicad.source'), s.src],
        ...(s.alias ? [[t('preview.kicad.aliasOf'), s.alias] as [string, string]] : []),
    ];
}

/**
 * A netlist is a listing the file dictates, so the two columns that were
 * highlighted stay highlighted — but as syntax ROLES rather than as two
 * hand-picked blues. A reference designator and a net name are the identifiers
 * of this little language; neither of the literals they replace had a value
 * that stayed legible once the table sits on a light ground.
 */
const NetlistTables: React.FC<{ doc: NetlistDoc; tab: 'nets' | 'comps'; t: TFn }> = ({ doc, tab, t }) => {
    if (tab === 'comps') {
        return (
            <div style={{ overflowX: 'auto' }}>
                <table className="vw-table">
                    <thead>
                        <tr>
                            <th>{t('preview.kicad.reference')}</th>
                            <th>{t('preview.kicad.value')}</th>
                            <th>{t('preview.kicad.footprint')}</th>
                            <th>{t('preview.kicad.symbol')}</th>
                            <th>{t('preview.kicad.sheet')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {doc.comps.map(c => (
                            <tr key={c.tstamp || c.ref}>
                                <td className="vw-syn-type" style={{ whiteSpace: 'nowrap' }}>{c.ref}</td>
                                <td>{c.value}</td>
                                <td>{c.fp}</td>
                                <td>{c.lib}</td>
                                <td>{c.sheet}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        );
    }
    return (
        <div style={{ overflowX: 'auto' }}>
            <table className="vw-table">
                <thead>
                    <tr>
                        <th>#</th>
                        <th>{t('preview.kicad.net')}</th>
                        <th>{t('preview.kicad.nodes')}</th>
                    </tr>
                </thead>
                <tbody>
                    {doc.nets.map(n => (
                        <tr key={n.code}>
                            <td style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{n.code}</td>
                            <td className="vw-syn-function" style={{ whiteSpace: 'nowrap' }}>{n.name}</td>
                            <td>
                                {n.nodes.map(nd => `${nd.ref}.${nd.pin}${nd.fn ? ` (${nd.fn})` : ''}`).join('   ')}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const ProjectInfo: React.FC<{ summary: ProjectSummary; t: TFn }> = ({ summary, t }) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', maxWidth: '760px' }}>
        {Object.keys(summary.meta).length > 0 && (
            <section>
                <div className="vw-section">{t('preview.ic.info')}</div>
                <KV rows={Object.entries(summary.meta)} />
            </section>
        )}
        {summary.rules.length > 0 && (
            <section>
                <div className="vw-section">{t('preview.kicad.designRules')}</div>
                <KV rows={summary.rules} />
            </section>
        )}
        {summary.netClasses.length > 0 && (
            <section>
                <div className="vw-section">{t('preview.kicad.netClasses')}</div>
                <div style={{ overflowX: 'auto' }}>
                    <table className="vw-table vw-table--numeric">
                        <thead>
                            <tr>
                                <th>{t('preview.kicad.name')}</th>
                                <th>{t('preview.kicad.clearance')}</th>
                                <th>{t('preview.kicad.trackWidth')}</th>
                                <th>{t('preview.kicad.viaSize')}</th>
                                <th>{t('preview.kicad.nets')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {summary.netClasses.map(c => (
                                <tr key={c.name}>
                                    <td>{c.name}</td>
                                    <td>{c.clearance ?? '-'}</td>
                                    <td>{c.trackWidth ?? '-'}</td>
                                    <td>{c.viaDiameter ?? '-'}{c.viaDrill !== undefined ? ` / ${c.viaDrill}` : ''}</td>
                                    <td>{c.nets || '-'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>
        )}
        {summary.sheets.length > 0 && (
            <section>
                <div className="vw-section">{t('preview.kicad.sheets')}</div>
                <KV rows={summary.sheets.map(s => [s.name || '-', s.file] as [string, string])} />
            </section>
        )}
        {summary.textVars.length > 0 && (
            <section>
                <div className="vw-section">{t('preview.kicad.textVariables')}</div>
                <KV rows={summary.textVars} />
            </section>
        )}
    </div>
);

export default EcadPreview;
