import React, { useEffect, useEffectEvent, useLayoutEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Layers, Eye, EyeOff, Settings2, CircuitBoard, RotateCcw, Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import gerberToSvg from 'gerber-to-svg';
import pcbStackup from 'pcb-stackup';
import type { GerberSide, GerberType } from 'whats-that-gerber';
import { replaceWithSvgMarkup, sanitizeSvgMarkup } from '../../../../utils/svgSanitize';
import { buildArchiveExtractUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';
import ViewModeTabs from '../Common/ViewModeTabs';
import {
    type ColorSilkscreenRole,
    type GerberUnits,
    DEFAULT_HIDDEN_ROLES,
    canRenderBoard,
    colorSilkscreenRole,
    isEncryptedColorLayer,
    isIgnoredEntry,
    isRenderable,
    layerRoleKey,
    looksLikeExcellon,
    looksLikeGerberText,
    needsExcellonSniff,
    overlayTransform,
    sortForOverlay,
    stepRepeatFits,
} from './gerber/gerberStack';
import {
    type PcbFinish,
    type PcbMaskColor,
    PCB_FINISHES,
    PCB_MASK_COLORS,
    boardColorVars,
    finishSwatch,
    maskSwatch,
    roleColor,
} from './gerber/pcbColors';

interface GerberViewerProps {
    fileUuid: string;
    filename: string;
    richMetadata?: any;
    shareToken?: string;
    shareSubPath?: string;
}

/**
 * The id handed to pcb-stackup.
 *
 * Fixed rather than random, because it is the prefix of the class names the
 * `.pcb-board` rules in viewers.css colour. The cost is that only one board
 * may be in the document at a time - the same prefix is on the `url(#...)`
 * masks and clips, and a second copy would steal the references. The two
 * modes below therefore render one stage, never both.
 */
const STACKUP_ID = 'pcbv';

/**
 * Ceiling on one parse.
 *
 * gerber-parser reports a malformed file by THROWING from inside its stream,
 * which does not reject the promise pcb-stackup handed us - it escapes as an
 * unhandled error and the await never settles. Everything known to do that is
 * screened out before it gets here, but the failure mode is a spinner that
 * turns for ever, so the last word belongs to a clock rather than to a list.
 * A real board of this size parses in well under a second.
 */
const PARSE_TIMEOUT_MS = 30_000;

const baseName = (entryPath: string) => entryPath.split('/').pop() ?? entryPath;

/** Strip a generated root `<svg>` so the geometry can be re-parented. */
const innerSvg = (svg: string): string => svg
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<svg\b[^>]*>/i, '')
    .replace(/<\/svg>\s*$/i, '');

interface ParsedLayer {
    filename: string;
    type: GerberType;
    side: GerberSide;
    roleKey: string;
    /** Geometry, sanitized, already wrapped in its alignment transform. */
    markup: string;
    transform: string;
}

interface Stack {
    /** `[xMin, yMin, width, height]`, 1000x real, in `units`. */
    box: number[];
    units: GerberUnits;
    top: string | null;
    bottom: string | null;
    layers: ParsedLayer[];
    hasBoard: boolean;
    /** Files fetched but dropped because they plotted nothing. */
    skipped: string[];
    /** JLCPCB colour-silkscreen layers: present, named, but not renderable. */
    colorSilkscreen: { filename: string; role: ColorSilkscreenRole }[];
    /** Layers left out because their step-and-repeat asks for too many copies. */
    tooManyRepeats: string[];
}

type Mode = 'board' | 'layers';
type Side = 'top' | 'bottom';

/**
 * Sanitized SVG markup goes in as nodes (svgSanitize.ts `replaceWithSvgMarkup`),
 * not through `dangerouslySetInnerHTML`: the HTML parser reads XML markup
 * differently and could let parts of it out of the SVG (SC-69). The element
 * takes the markup when it mounts and whenever the markup changes.
 */
function useSvgMarkup<T extends Element>(markup: string) {
    const ref = useRef<T>(null);
    useLayoutEffect(() => {
        if (ref.current) replaceWithSvgMarkup(ref.current, markup);
    }, [markup]);
    return ref;
}

type SvgMarkupProps<T> = { markup: string } & Omit<React.SVGProps<T>, 'ref' | 'children' | 'dangerouslySetInnerHTML'>;

const SvgMarkupGroup: React.FC<SvgMarkupProps<SVGGElement>> = ({ markup, ...props }) => {
    const ref = useSvgMarkup<SVGGElement>(markup);
    return <g ref={ref} {...props} />;
};

const SvgMarkupBoard: React.FC<SvgMarkupProps<SVGSVGElement>> = ({ markup, ...props }) => {
    const ref = useSvgMarkup<SVGSVGElement>(markup);
    return <svg ref={ref} {...props} />;
};

const GerberViewer: React.FC<GerberViewerProps> = ({ fileUuid, richMetadata, shareToken }) => {
    const { t } = useTranslation();
    const [stack, setStack] = useState<Stack | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [mode, setMode] = useState<Mode>('board');
    const [side, setSide] = useState<Side>('top');
    const [mask, setMask] = useState<PcbMaskColor>('green');
    const [finish, setFinish] = useState<PcbFinish>('hasl');
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

    const { gerberFiles, colorFiles } = useMemo(() => {
        const all = ((richMetadata?.gerber_files as string[] | undefined) ?? []).filter((p) => !isIgnoredEntry(p));
        return {
            // JLCPCB's colour artwork is encrypted to the fab, so there is
            // nothing to gain by downloading it - and on this board that is
            // 2.6 MB of the 2.8 MB archive.
            gerberFiles: all.filter((p) => !isEncryptedColorLayer(p)),
            colorFiles: all.filter(isEncryptedColorLayer),
        };
    }, [richMetadata]);

    const colorSilkscreen = useMemo(
        () => colorFiles
            .map((filename) => ({ filename, role: colorSilkscreenRole(filename) }))
            .filter((l): l is { filename: string; role: ColorSilkscreenRole } => l.role !== null),
        [colorFiles],
    );

    const resolveUrl = useCallback(
        (entryPath: string) => buildArchiveExtractUrl(fileUuid, entryPath, shareToken),
        [fileUuid, shareToken],
    );

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            setLoading(true);
            setError(null);
            try {
                // One request per layer, all in flight together. The previous
                // version awaited them in a for loop, so a ten layer board
                // paid ten round trips end to end.
                const tooManyRepeats: string[] = [];
                const fetched = await Promise.all(gerberFiles.map(async (path) => {
                    try {
                        const res = await apiFetch(resolveUrl(path));
                        if (!res.ok) return null;
                        const text = await res.text();
                        if (!text.trim()) return null;
                        // `.txt` is Altium's name for its Excellon output and
                        // also what the fab notes are called; only the bytes
                        // tell them apart.
                        // Anything that is not the parsers' ASCII can throw
                        // from inside their stream and hang the load.
                        if (!looksLikeGerberText(text)) return null;
                        if (needsExcellonSniff(path) && !looksLikeExcellon(text)) return null;
                        // Step-and-repeat expands synchronously inside the
                        // parser, out of reach of the timeout below, so a
                        // layer that asks for too many copies is left out
                        // and named instead (PA-227).
                        if (!stepRepeatFits(text)) {
                            tooManyRepeats.push(path);
                            return null;
                        }
                        return { filename: path, gerber: text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') };
                    } catch {
                        return null;
                    }
                }));

                const inputs = fetched.filter((f): f is { filename: string; gerber: string } => f !== null);
                if (cancelled) return;
                if (inputs.length === 0) {
                    setError(tooManyRepeats.length > 0
                        ? t('preview.gerberTooManyRepeats', { files: tooManyRepeats.map(baseName).join(', ') })
                        : t('preview.gerberNoLayers'));
                    return;
                }

                const stackup = await Promise.race([
                    pcbStackup(inputs, { id: STACKUP_ID }),
                    new Promise<never>((_, reject) => {
                        setTimeout(() => reject(new Error('gerber parse timed out')), PARSE_TIMEOUT_MS);
                    }),
                ]);
                if (cancelled) return;

                const box = stackup.top.viewBox;
                const units = (stackup.top.units || 'mm') as GerberUnits;

                const drawable = stackup.layers.filter(isRenderable);
                const skipped = stackup.layers
                    .filter((l) => !isRenderable(l))
                    .map((l) => l.filename ?? '')
                    .filter(Boolean);

                const layers: ParsedLayer[] = sortForOverlay(drawable).map((layer) => {
                    const converter = layer.converter;
                    // Re-render each layer on its own so the overlay can
                    // colour and hide them one at a time. This reuses the
                    // converter the stackup already built - nothing is parsed
                    // twice.
                    const markup = sanitizeSvgMarkup(
                        innerSvg(gerberToSvg.render(converter, { id: converter.id })),
                    );
                    return {
                        filename: layer.filename ?? '',
                        type: layer.type,
                        side: layer.side,
                        roleKey: layerRoleKey(layer.type, layer.side, layer.filename),
                        markup,
                        transform: overlayTransform(converter, units, box) ?? '',
                    };
                });

                const hasBoard = canRenderBoard(drawable);
                setStack({
                    box,
                    units,
                    top: stackup.top.svg,
                    bottom: stackup.bottom.svg,
                    layers,
                    hasBoard,
                    skipped,
                    colorSilkscreen,
                    tooManyRepeats,
                });
                // Fabrication paperwork starts off; the board itself starts on.
                setHidden(new Set(
                    layers.filter((l) => DEFAULT_HIDDEN_ROLES.has(l.roleKey)).map((l) => l.filename),
                ));
                // A board with no solder mask cannot be rendered as one;
                // land on the overlay instead of on an empty stage.
                setMode(hasBoard ? 'board' : 'layers');
                if (layers.length === 0) setError(t('preview.gerberNoLayers'));
            } catch (e) {
                console.error('Gerber load error:', e);
                if (!cancelled) setError(t('preview.gerberLoadError'));
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        if (gerberFiles.length > 0) {
            load();
        } else {
            setLoading(false);
            // An export can be nothing but encrypted colour artwork, which
            // is a different thing from having no Gerber at all.
            setError(colorSilkscreen.length > 0
                ? t('preview.gerberOnlyColorSilkscreen')
                : t('preview.gerberNoMetadata'));
        }

        return () => { cancelled = true; };
    }, [gerberFiles, colorSilkscreen, resolveUrl, t]);

    /* ---- pan and zoom ------------------------------------------------ */

    const [view, setView] = useState<number[] | null>(null);
    const drag = useRef<{ x: number; y: number; box: number[] } | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);

    const box = view ?? stack?.box ?? null;
    const resetView = useCallback(() => setView(null), []);
    useEffect(() => { setView(null); }, [stack, mode, side]);

    // Listened for on the stage itself, not through `onWheel`: React attaches
    // that passive, so `preventDefault()` in it did nothing but log "Unable to
    // preventDefault inside passive event listener" on every notch.
    const onWheel = useEffectEvent((e: WheelEvent) => {
        if (!box) return;
        e.preventDefault();
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        // Anchor on the pointer so the board zooms where you are looking.
        const fx = (e.clientX - rect.left) / rect.width;
        const fy = (e.clientY - rect.top) / rect.height;
        const k = e.deltaY > 0 ? 1.15 : 1 / 1.15;
        const [x, y, w, h] = box;
        const nw = w * k;
        const nh = h * k;
        setView([x + (w - nw) * fx, y + (h - nh) * fy, nw, nh]);
    });
    // The stage is rendered once the stack is (the states before return early).
    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        const listener = (e: WheelEvent) => onWheel(e);
        stage.addEventListener('wheel', listener, { passive: false });
        return () => stage.removeEventListener('wheel', listener);
    }, [stack]);

    const onPointerDown = useCallback((e: React.PointerEvent) => {
        if (!box) return;
        drag.current = { x: e.clientX, y: e.clientY, box };
        e.currentTarget.setPointerCapture(e.pointerId);
    }, [box]);

    const onPointerMove = useCallback((e: React.PointerEvent) => {
        const start = drag.current;
        if (!start) return;
        const rect = stageRef.current?.getBoundingClientRect();
        if (!rect) return;
        // The board is letterboxed inside the stage, so one screen pixel is
        // worth the same amount on both axes: use the tighter fit.
        const perPx = Math.max(start.box[2] / rect.width, start.box[3] / rect.height);
        setView([
            start.box[0] - (e.clientX - start.x) * perPx,
            start.box[1] - (e.clientY - start.y) * perPx,
            start.box[2],
            start.box[3],
        ]);
    }, []);

    const endDrag = useCallback(() => { drag.current = null; }, []);

    /* ---- render ------------------------------------------------------ */

    const toggleLayer = (filename: string) => {
        setHidden((prev) => {
            const next = new Set(prev);
            if (next.has(filename)) next.delete(filename); else next.add(filename);
            return next;
        });
    };

    const boardMarkup = useMemo(() => {
        if (!stack || mode !== 'board') return '';
        const svg = side === 'top' ? stack.top : stack.bottom;
        return svg ? sanitizeSvgMarkup(innerSvg(svg)) : '';
    }, [stack, mode, side]);

    if (loading) {
        return (
            <div className="status-pane status-pane--filled">
                <div style={{ textAlign: 'center' }}>
                    <motion.div
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}
                        style={{ marginBottom: 'var(--space-5)' }}
                    >
                        <CircuitBoard size={32} color="var(--accent-primary)" />
                    </motion.div>
                    <p>{t('preview.loadingGerber')}</p>
                </div>
            </div>
        );
    }

    if (error || !stack || !box) {
        return (
            <div className="status-pane status-pane--filled status-pane--error" style={{ padding: 'var(--space-7)' }}>
                <p>{error ?? t('preview.gerberLoadError')}</p>
            </div>
        );
    }

    const visible = stack.layers.filter((l) => !hidden.has(l.filename));

    /**
     * The colour artwork, named but not drawable.
     *
     * Saying nothing here would be the wrong kind of quiet: someone who
     * ordered a multi-colour board and sees a plain green render needs to
     * know the artwork exists and why it is not on screen, rather than
     * concluding the export is broken.
     */
    const colorSilkscreenRows = stack.colorSilkscreen.length > 0 && (
        <div style={{ marginTop: 'var(--space-5)' }}>
            <p className="vw-note" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <Lock size={12} />
                {t('preview.gerberColorSilkscreen')}
            </p>
            {stack.colorSilkscreen.map((layer) => (
                <div
                    key={layer.filename}
                    className="vw-row is-off"
                    style={{ marginBottom: 'var(--space-3)', cursor: 'default' }}
                    title={layer.filename}
                >
                    <Lock size={14} />
                    <span className="vw-row-name" style={{ fontSize: 'var(--text-3)' }}>
                        {t(`preview.gerberColorLayer.${layer.role}`)}
                    </span>
                </div>
            ))}
            <p className="vw-note">{t('preview.gerberColorSilkscreenWhy')}</p>
        </div>
    );
    /**
     * Fill the stage and let `preserveAspectRatio` letterbox the board inside
     * it.
     *
     * The obvious alternative - the board's real size, which is what
     * pcb-stackup hands back - makes a 40 x 25 mm board render 151 px wide on
     * a 1500 px stage, because `max-width` caps an intrinsic size but never
     * grows it. Leaving the size off entirely is worse again: an SVG with
     * only a viewBox defaults to 100% on both axes with no aspect ratio kept,
     * so the board stretches to the shape of the stage.
     */
    const svgSize = { width: '100%', height: '100%' } as const;
    const svgFit: React.CSSProperties = { width: '100%', height: '100%' };

    return (
        <div className="vw-shell vw-shell--row">
            {/* 基板の描画面.

                A media stage rather than the theme-following viewer canvas,
                and deliberately so. In the layer overlay the layers are
                composited with `mix-blend-mode: screen`, which only ever ADDS
                light, so on a pale ground every trace washes out to white and
                the board disappears. The board render has the same need for a
                different reason: a solder mask colour is judged against a
                constant, the way a photograph is. `--media-ground` is fixed in
                both themes, which is exactly what both modes want. */}
            <div
                ref={stageRef}
                className="vw-stage vw-stage--grab"
                style={{ padding: 'var(--space-10)', touchAction: 'none' }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onDoubleClick={resetView}
            >
                <div style={{
                    width: '100%',
                    height: '100%',
                    position: 'relative',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    /* Kept as a literal black: this shadow lies ON the stage,
                       whose ground never lightens, whereas `--shadow-ambient`
                       softens to a faint slate tint for the light theme and
                       would be invisible here. */
                    filter: 'drop-shadow(0 0 30px rgba(0,0,0,0.6))',
                }}>
                    {mode === 'board' ? (
                        /* `preserveAspectRatio` and the real-world width and
                           height are not decoration: an SVG carrying only a
                           viewBox defaults to 100% of its parent on both axes,
                           so inside a flex stage it stretches and a tall board
                           overflows. */
                        <SvgMarkupBoard
                            markup={boardMarkup}
                            className="pcb-board"
                            viewBox={box.join(' ')}
                            {...svgSize}
                            preserveAspectRatio="xMidYMid meet"
                            style={{ ...svgFit, ...boardColorVars(mask, finish) }}
                        />
                    ) : (
                        <svg
                            viewBox={box.join(' ')}
                            {...svgSize}
                            preserveAspectRatio="xMidYMid meet"
                            style={svgFit}
                        >
                            {visible.map((layer) => (
                                <SvgMarkupGroup
                                    key={layer.filename}
                                    markup={layer.markup}
                                    transform={layer.transform || undefined}
                                    style={{
                                        mixBlendMode: 'screen',
                                        opacity: 0.85,
                                        color: roleColor(layer.roleKey),
                                    }}
                                />
                            ))}
                        </svg>
                    )}
                </div>
            </div>

            {/* レイヤーパネル.

                This sits BESIDE the board rather than on it, so it is
                application chrome and follows the theme - which is the whole
                reason the stage next to it does not. A three-band column
                (header, scrolling middle, footer), so the middle band owns the
                scroll rather than the panel. */}
            <div className="vw-panel vw-panel--wide vw-panel--stack">
                <div className="vw-bar">
                    <Layers size={20} color="var(--accent-primary)" />
                    <h4
                        className="vw-bar-title"
                        style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}
                    >
                        {t('preview.gerberBoard')}
                    </h4>
                </div>

                <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-5)' }}>
                    <ViewModeTabs<Mode>
                        active={mode}
                        stretch
                        onChange={setMode}
                        items={[
                            ...(stack.hasBoard ? [{ key: 'board' as const, label: t('preview.gerberModeBoard') }] : []),
                            { key: 'layers' as const, label: t('preview.gerberModeLayers') },
                        ]}
                    />

                    <div style={{ height: 'var(--space-5)' }} />

                    {mode === 'board' ? (
                        <>
                            <ViewModeTabs<Side>
                                active={side}
                                stretch
                                onChange={setSide}
                                items={[
                                    { key: 'top', label: t('preview.gerberSideTop') },
                                    { key: 'bottom', label: t('preview.gerberSideBottom') },
                                ]}
                            />

                            <p className="vw-note">{t('preview.gerberMaskColor')}</p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                                {PCB_MASK_COLORS.map((color) => (
                                    <button
                                        key={color}
                                        type="button"
                                        title={t(`preview.gerberMask.${color}`)}
                                        aria-label={t(`preview.gerberMask.${color}`)}
                                        aria-pressed={mask === color}
                                        onClick={() => setMask(color)}
                                        className={`pcb-swatch ${mask === color ? 'is-active' : ''}`}
                                        /* The chip has to be the colour it
                                           selects, so the fill is data. */
                                        style={{ background: maskSwatch(color) }}
                                    />
                                ))}
                            </div>

                            <p className="vw-note">{t('preview.gerberFinish')}</p>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)', alignItems: 'center' }}>
                                {PCB_FINISHES.map((f) => (
                                    <button
                                        key={f}
                                        type="button"
                                        aria-pressed={finish === f}
                                        onClick={() => setFinish(f)}
                                        className={`vw-row ${finish === f ? 'is-active' : ''}`}
                                        style={{ flex: '1 1 0', minWidth: 0 }}
                                    >
                                        <div className="vw-swatch" style={{ background: finishSwatch(f) }} />
                                        <span className="vw-row-name" style={{ fontSize: 'var(--text-3)' }}>
                                            {t(`preview.gerberFinishName.${f}`)}
                                        </span>
                                    </button>
                                ))}
                            </div>

                            {colorSilkscreenRows}
                        </>
                    ) : (
                        stack.layers.map((layer) => {
                            const shown = !hidden.has(layer.filename);
                            return (
                                <div
                                    key={layer.filename}
                                    onClick={() => toggleLayer(layer.filename)}
                                    className={`vw-row ${shown ? 'is-active' : 'is-off'}`}
                                    style={{ marginBottom: 'var(--space-3)' }}
                                >
                                    {/* The chip's fill and the glow around it
                                        are the layer's own colour - drawing
                                        data - so they are passed in inline and
                                        `.vw-swatch` contributes only the
                                        theme-following frame. */}
                                    <div
                                        className="vw-swatch"
                                        style={{
                                            background: roleColor(layer.roleKey),
                                            boxShadow: `0 0 10px ${roleColor(layer.roleKey)}88`,
                                        }}
                                    />
                                    <span className="vw-row-name" style={{
                                        fontSize: 'var(--text-3)',
                                        fontWeight: shown ? 'var(--weight-medium)' : 'var(--weight-normal)',
                                    }}>
                                        {t(`preview.gerberLayer.${layer.roleKey}`, {
                                            defaultValue: layer.filename.split('/').pop() ?? layer.filename,
                                        })}
                                    </span>
                                    {shown ? <Eye size={16} /> : <EyeOff size={16} />}
                                </div>
                            );
                        })
                    )}

                    {mode === 'layers' && colorSilkscreenRows}

                    {/* Named rather than folded into the skipped count: the
                        file is a real layer the viewer chose not to draw. */}
                    {stack.tooManyRepeats.length > 0 && (
                        <p className="vw-note" style={{ marginTop: 'var(--space-5)' }}>
                            {t('preview.gerberTooManyRepeats', { files: stack.tooManyRepeats.map(baseName).join(', ') })}
                        </p>
                    )}
                </div>

                {/* 描画エンジンと寸法: the viewer talking about itself, which is
                    what `.vw-note` is for. */}
                <div className="vw-note vw-note--ruled-top" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Settings2 size={12} />
                    <span>
                        {(box[2] / 1000).toFixed(1)} x {(box[3] / 1000).toFixed(1)} {stack.units}
                        {stack.skipped.length > 0 && ` / ${t('preview.gerberSkipped', { count: stack.skipped.length })}`}
                    </span>
                    {view && (
                        <button
                            type="button"
                            onClick={resetView}
                            className="ui-tab-btn"
                            style={{ marginLeft: 'auto', padding: 'var(--space-1) var(--space-3)' }}
                            title={t('preview.gerberResetView')}
                        >
                            <RotateCcw size={12} />
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

export default GerberViewer;
