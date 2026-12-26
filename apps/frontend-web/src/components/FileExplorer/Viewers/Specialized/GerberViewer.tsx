import React, { useEffect, useLayoutEffect, useState, useMemo, useCallback, useRef } from 'react';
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
import { attachCanvasGestures } from '../Common/canvasGestures';
import {
    type ColorSilkscreenRole,
    type GerberUnits,
    DEFAULT_HIDDEN_ROLES,
    canRenderBoard,
    closeOutlineLayer,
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
import styles from './GerberViewer.module.css';
import type { RichMetadata } from '../../richMetadata';

interface GerberViewerProps {
    fileUuid: string;
    filename: string;
    richMetadata?: RichMetadata | null;
    shareToken?: string;
    /** The side shown first (`PreviewOpenAt.view`: `top`, `bottom`). */
    initialSide?: Side;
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

/**
 * What gerber-to-svg and pcb-stackup put on the root `<svg>` that `innerSvg`
 * strips, given back on the `<svg>` the geometry is re-parented into.
 *
 * They are not cosmetic. The board is clipped to its outline and a cutout is
 * a loop inside that outline, which only comes out as a hole under the
 * even-odd clip rule; SVG's default (nonzero) leaves it board whenever the
 * two loops run the same way round, which is the norm for EasyEDA Pro. The
 * same goes for a copper region with a hole in it, and a trace without round
 * caps ends square (gerber-outline-loose-ends-2026-11-25.md).
 */
const GERBER_ROOT_ATTRS = {
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    strokeWidth: 0,
    fillRule: 'evenodd',
    clipRule: 'evenodd',
} as const;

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

const GerberViewer: React.FC<GerberViewerProps> = ({ fileUuid, richMetadata, shareToken, initialSide = 'top' }) => {
    const { t } = useTranslation();
    const [stack, setStack] = useState<Stack | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [mode, setMode] = useState<Mode>('board');
    const [side, setSide] = useState<Side>(initialSide);
    const [mask, setMask] = useState<PcbMaskColor>('green');
    const [finish, setFinish] = useState<PcbFinish>('hasl');
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

    const { gerberFiles, colorFiles } = useMemo(() => {
        const all = (richMetadata?.gerber_files ?? []).filter((p) => !isIgnoredEntry(p));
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
        const controller = new AbortController();
        const { signal } = controller;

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
                        const res = await apiFetch(resolveUrl(path), { signal });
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
                if (signal.aborted) return;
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
                if (signal.aborted) return;

                // The board is clipped to its outline, and an outline that
                // comes as loose pieces clips away most of the board. When
                // its ends need joining, stack again on the joined copy: the
                // converters are reused, so nothing is parsed twice
                // (gerber-outline-loose-ends-2026-11-25.md).
                const outline = stackup.layers.find((l) => l.type === 'outline' && isRenderable(l));
                const closedOutline = outline ? closeOutlineLayer(outline.converter) : null;
                const board = outline && closedOutline
                    ? await pcbStackup(
                        stackup.layers.map((l) => (l === outline
                            ? { ...l, converter: { ...l.converter, layer: closedOutline } }
                            : l)),
                        { id: STACKUP_ID },
                    )
                    : stackup;
                if (signal.aborted) return;

                const box = board.top.viewBox;
                const units = (board.top.units || 'mm') as GerberUnits;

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
                    top: board.top.svg,
                    bottom: board.bottom.svg,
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
                if (signal.aborted) return;
                console.error('Gerber load error:', e);
                setError(t('preview.gerberLoadError'));
            } finally {
                if (!signal.aborted) setLoading(false);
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

        return () => controller.abort();
    }, [gerberFiles, colorSilkscreen, resolveUrl, t]);

    /* ---- pan and zoom ------------------------------------------------ */

    const [view, setView] = useState<number[] | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);

    const box = view ?? stack?.box ?? null;
    const resetView = useCallback(() => setView(null), []);
    useEffect(() => { setView(null); }, [stack, mode, side]);

    // The gestures come from the shared input layer (canvasGestures.ts): drag,
    // wheel, pinch, double click to reset. The view stays this viewer's: an
    // SVG viewBox. Each step starts from the latest box (the updater), so
    // quick moves between renders are not lost.
    const fittedBoxRef = useRef(stack?.box ?? null);
    useEffect(() => { fittedBoxRef.current = stack?.box ?? null; });
    useEffect(() => {
        const stage = stageRef.current;
        if (!stage) return;
        // The board is letterboxed inside the stage, so one screen pixel is
        // worth the same amount on both axes: use the tighter fit.
        const perPx = (b: number[]) => {
            const rect = stage.getBoundingClientRect();
            return Math.max(b[2] / rect.width, b[3] / rect.height);
        };
        const step = (change: (b: number[]) => number[]) =>
            setView((current) => {
                const b = current ?? fittedBoxRef.current;
                return b ? change(b) : current;
            });
        // Zoom in by `factor`, keeping the point at `at` (in stage pixels) where it is.
        const zoomAround = (b: number[], factor: number, at: [number, number]) => {
            const rect = stage.getBoundingClientRect();
            const fx = at[0] / rect.width;
            const fy = at[1] / rect.height;
            const nw = b[2] / factor;
            const nh = b[3] / factor;
            return [b[0] + (b[2] - nw) * fx, b[1] + (b[3] - nh) * fy, nw, nh];
        };
        return attachCanvasGestures(stage, () => ({
            onPan: (dx, dy) => step((b) => [b[0] - dx * perPx(b), b[1] - dy * perPx(b), b[2], b[3]]),
            onPinch: (factor, center, dx, dy) => step((b) => {
                const moved = [b[0] - dx * perPx(b), b[1] - dy * perPx(b), b[2], b[3]];
                return zoomAround(moved, factor, center);
            }),
            onWheel: (factor, at) => step((b) => zoomAround(b, factor, at)),
            onDoubleClick: () => setView(null),
        }));
    }, [stack]);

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
                <div className={styles.loadingBody}>
                    <motion.div
                        animate={{ rotate: 360 }}
                        transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}
                        className={styles.loadingSpinner}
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
            <div className={`status-pane status-pane--filled status-pane--error ${styles.errorPane}`}>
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
        <div className={styles.colorSilkscreenSection}>
            <p className={`vw-note ${styles.colorSilkscreenHeading}`}>
                <Lock size={12} />
                {t('preview.gerberColorSilkscreen')}
            </p>
            {stack.colorSilkscreen.map((layer) => (
                <div
                    key={layer.filename}
                    className={`vw-row is-off ${styles.colorLayerRow}`}
                    title={layer.filename}
                >
                    <Lock size={14} />
                    <span className={`vw-row-name ${styles.colorLayerName}`}>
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
    const svgSize = { width: '100%', height: '100%', ...GERBER_ROOT_ATTRS } as const;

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
                className={`vw-stage vw-stage--grab ${styles.boardStage}`}
            >
                <div className={styles.boardFrame}>
                    {mode === 'board' ? (
                        /* `preserveAspectRatio` and the real-world width and
                           height are not decoration: an SVG carrying only a
                           viewBox defaults to 100% of its parent on both axes,
                           so inside a flex stage it stretches and a tall board
                           overflows. */
                        <SvgMarkupBoard
                            markup={boardMarkup}
                            className={`pcb-board ${styles.boardSvg}`}
                            viewBox={box.join(' ')}
                            {...svgSize}
                            preserveAspectRatio="xMidYMid meet"
                            style={boardColorVars(mask, finish)}
                        />
                    ) : (
                        <svg
                            viewBox={box.join(' ')}
                            {...svgSize}
                            preserveAspectRatio="xMidYMid meet"
                            className={styles.boardSvg}
                        >
                            {visible.map((layer) => (
                                <SvgMarkupGroup
                                    key={layer.filename}
                                    markup={layer.markup}
                                    transform={layer.transform || undefined}
                                    className={styles.layerGroup}
                                    style={{ color: roleColor(layer.roleKey) }}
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
                        className={`vw-bar-title ${styles.panelTitle}`}
                    >
                        {t('preview.gerberBoard')}
                    </h4>
                </div>

                <div className={`vw-scroll ${styles.panelScroll}`}>
                    <ViewModeTabs<Mode>
                        active={mode}
                        stretch
                        onChange={setMode}
                        items={[
                            ...(stack.hasBoard ? [{ key: 'board' as const, label: t('preview.gerberModeBoard') }] : []),
                            { key: 'layers' as const, label: t('preview.gerberModeLayers') },
                        ]}
                    />

                    <div className={styles.modeTabsSpacer} />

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
                            <div className={styles.maskSwatches}>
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
                            <div className={styles.finishOptions}>
                                {PCB_FINISHES.map((f) => (
                                    <button
                                        key={f}
                                        type="button"
                                        aria-pressed={finish === f}
                                        onClick={() => setFinish(f)}
                                        className={`vw-row ${finish === f ? 'is-active' : ''} ${styles.finishButton}`}
                                    >
                                        <div className="vw-swatch" style={{ background: finishSwatch(f) }} />
                                        <span className={`vw-row-name ${styles.finishName}`}>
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
                                <button type="button" aria-pressed={shown}
                                    key={layer.filename}
                                    onClick={() => toggleLayer(layer.filename)}
                                    className={`vw-row ${shown ? 'is-active' : 'is-off'} ${styles.layerRow}`}
                                >
                                    {/* The chip's fill and the glow around it
                                        are the layer's own colour - drawing
                                        data - so they are passed in inline and
                                        `.vw-swatch` contributes only the
                                        theme-following frame. */}
                                    <span
                                        className="vw-swatch"
                                        style={{
                                            background: roleColor(layer.roleKey),
                                            boxShadow: `0 0 10px ${roleColor(layer.roleKey)}88`,
                                        }}
                                    />
                                    <span className={`vw-row-name ${styles.layerName} ${shown ? styles.layerNameShown : styles.layerNameHidden}`}>
                                        {t(`preview.gerberLayer.${layer.roleKey}`, {
                                            defaultValue: layer.filename.split('/').pop() ?? layer.filename,
                                        })}
                                    </span>
                                    {shown ? <Eye size={16} /> : <EyeOff size={16} />}
                                </button>
                            );
                        })
                    )}

                    {mode === 'layers' && colorSilkscreenRows}

                    {/* Named rather than folded into the skipped count: the
                        file is a real layer the viewer chose not to draw. */}
                    {stack.tooManyRepeats.length > 0 && (
                        <p className={`vw-note ${styles.tooManyRepeatsNote}`}>
                            {t('preview.gerberTooManyRepeats', { files: stack.tooManyRepeats.map(baseName).join(', ') })}
                        </p>
                    )}
                </div>

                {/* 描画エンジンと寸法: the viewer talking about itself, which is
                    what `.vw-note` is for. */}
                <div className={`vw-note vw-note--ruled-top ${styles.panelFooter}`}>
                    <Settings2 size={12} />
                    <span>
                        {(box[2] / 1000).toFixed(1)} x {(box[3] / 1000).toFixed(1)} {stack.units}
                        {stack.skipped.length > 0 && ` / ${t('preview.gerberSkipped', { count: stack.skipped.length })}`}
                    </span>
                    {view && (
                        <button
                            type="button"
                            onClick={resetView}
                            className={`ui-tab-btn ${styles.resetViewButton}`}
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
