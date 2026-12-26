import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CircuitBoard, Maximize2 } from 'lucide-react';
import gerberToSvg from 'gerber-to-svg';
import whatsThatGerber from 'whats-that-gerber';
import { replaceWithSvgMarkup, sanitizeSvgMarkup } from '../../../../utils/svgSanitize';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { attachCanvasGestures } from '../Common/canvasGestures';
import { useContentUrl } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { layerRoleKey, looksLikeExcellon, looksLikeGerberText, stepRepeatFits } from './gerber/gerberStack';
import { roleColor } from './gerber/pcbColors';
import { isDrillName } from './circuitFab/gerberSniff';
import styles from './GerberLayerPreview.module.css';

// One Gerber or Excellon file drawn on its own, in the colour of its role
// (copper, mask, silkscreen, drill, outline). GerberViewer takes the zip of a
// whole board; this takes a single `.gbr` / `.gtl` / `.drl` file.

interface GerberLayerPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 24 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 30_000;
const SVG_ID = 'gbl';

interface Drawn { markup: string; viewBox: string; units: string; width: number; height: number }

type Loaded = { key: string; drawn?: Drawn; error?: 'TOO_BIG' | 'NOT_GERBER' | 'REPEATS' | 'EMPTY' | 'PARSE' };

/** The part of a generated `<svg>` that is geometry, and the numbers on its root. */
function splitSvg(svg: string): { inner: string; viewBox: number[] } {
    const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
    const vb = /viewBox="([^"]+)"/.exec(root)?.[1].split(/[\s,]+/).map(Number) ?? [];
    const inner = svg.replace(/<\?xml[^>]*\?>/g, '').replace(/<svg\b[^>]*>/i, '').replace(/<\/svg>\s*$/i, '');
    return { inner, viewBox: vb };
}

function drawLayer(text: string, drill: boolean): Promise<Drawn> {
    const run = new Promise<Drawn>((resolve, reject) => {
        const options: gerberToSvg.Options<string> = { id: SVG_ID, ...(drill ? { filetype: 'drill' as const } : {}) };
        const converter = gerberToSvg<string>(text, options, (error: Error | null, svg: string) => {
            if (error) { reject(error); return; }
            const { inner, viewBox } = splitSvg(svg);
            if (viewBox.length !== 4 || viewBox.some(n => !Number.isFinite(n)) || viewBox[2] <= 0 || viewBox[3] <= 0) { reject(new Error('empty')); return; }
            const units = (converter as unknown as { units?: string }).units || 'mm';
            resolve({ markup: sanitizeSvgMarkup(inner), viewBox: viewBox.join(' '), units, width: viewBox[2] / 1000, height: viewBox[3] / 1000 });
        });
    });
    // A malformed file can make the parser throw out of its stream, where nothing rejects.
    return Promise.race([run, new Promise<never>((_, reject) => { setTimeout(() => reject(new Error('timed out')), PARSE_TIMEOUT_MS); })]);
}

const GerberLayerPreview: React.FC<GerberLayerPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const key = `${contentUrl}|${filename}`;
    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === key ? result : null;
    const drawn = current?.drawn ?? null;

    const role = useMemo(() => {
        const props = whatsThatGerber([filename])[filename];
        return layerRoleKey(props?.type ?? null, props?.side ?? null, filename);
    }, [filename]);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            const done = (r: Omit<Loaded, 'key'>) => { if (!signal.aborted) setResult({ key, ...r }); };
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (head.truncated) return done({ error: 'TOO_BIG' });
                const text = new TextDecoder().decode(head.bytes).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
                if (!text.trim() || !looksLikeGerberText(text)) return done({ error: 'NOT_GERBER' });
                if (!stepRepeatFits(text)) return done({ error: 'REPEATS' });
                const drill = /^\s*M48\b/m.test(text) || (isDrillName(filename) && looksLikeExcellon(text));
                done({ drawn: await drawLayer(text, drill) });
            } catch (e) {
                console.error('Gerber layer error:', e);
                done({ error: 'PARSE' });
            }
        })();
        return () => controller.abort();
    }, [key, contentUrl, filename]);

    // Pan and zoom move the frame with a transform, which the gestures write straight to it.
    const stageRef = useRef<HTMLDivElement>(null);
    const frameRef = useRef<HTMLDivElement>(null);
    const geomRef = useRef<SVGGElement>(null);
    const view = useRef({ k: 1, x: 0, y: 0 });
    const apply = useCallback(() => {
        const f = frameRef.current;
        if (f) f.style.transform = `translate(${view.current.x}px, ${view.current.y}px) scale(${view.current.k})`;
    }, []);
    const reset = useCallback(() => { view.current = { k: 1, x: 0, y: 0 }; apply(); }, [apply]);
    const zoomAt = useCallback((factor: number, sx: number, sy: number) => {
        const v = view.current;
        const k = Math.max(0.2, Math.min(400, v.k * factor));
        v.x = sx - (sx - v.x) * (k / v.k);
        v.y = sy - (sy - v.y) * (k / v.k);
        v.k = k;
        apply();
    }, [apply]);
    useLayoutEffect(() => { if (geomRef.current) replaceWithSvgMarkup(geomRef.current, drawn?.markup ?? ''); }, [drawn]);
    useEffect(() => {
        const el = stageRef.current;
        if (!el || !drawn) return;
        return attachCanvasGestures(el, () => ({
            onPan: (dx, dy) => { view.current.x += dx; view.current.y += dy; apply(); },
            onPinch: (factor, [cx, cy], dx, dy) => { view.current.x += dx; view.current.y += dy; zoomAt(factor, cx, cy); },
            onWheel: (factor, [cx, cy]) => zoomAt(factor, cx, cy),
            onDoubleClick: reset,
        }));
    }, [drawn, apply, reset, zoomAt]);

    const error = current?.error;
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <CircuitBoard size={15} />
                <span className="vw-bar-title">{filename}</span>
                {drawn && <span className="vw-bar-note ui-text-ellipsis">{t(`preview.gerberLayer.${role}`, { defaultValue: role })}</span>}
                {drawn && (
                    <div className="vw-bar-actions">
                        <button type="button" onClick={reset} className="ui-tab-btn" aria-label={t('preview.fitToScreen')} title={t('preview.fitToScreen')}>
                            <Maximize2 size={13} />
                        </button>
                    </div>
                )}
            </div>
            <div className="vw-stage">
                <div ref={stageRef} className={styles.stage}>
                    {drawn && (
                        <div ref={frameRef} className={styles.frame}>
                            <svg
                                className={styles.svg}
                                viewBox={drawn.viewBox}
                                preserveAspectRatio="xMidYMid meet"
                                style={{ color: roleColor(role) }}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={0}
                                fillRule="evenodd"
                                clipRule="evenodd"
                                role="img"
                                aria-label={filename}
                            >
                                <g ref={geomRef} />
                            </svg>
                        </div>
                    )}
                </div>
                {!current && <StatusPane tone="loading" overlay onMedia>{t('preview.loadingGerber')}</StatusPane>}
                {error && <StatusPane tone="error" overlay onMedia>{error === 'PARSE' ? t('preview.gerberLoadError') : t(`preview.circuitFab.gerber.${error}`)}</StatusPane>}
                {drawn && (
                    <div className="vw-plate vw-plate--bottom-left vw-plate-dim">
                        <span>{drawn.width.toPrecision(4)} × {drawn.height.toPrecision(4)} {drawn.units}</span>
                    </div>
                )}
                {drawn && <div className="vw-plate vw-plate--bottom-right vw-hint">{t('preview.circuitFab.panZoomHint')}</div>}
            </div>
        </div>
    );
};

export default GerberLayerPreview;
