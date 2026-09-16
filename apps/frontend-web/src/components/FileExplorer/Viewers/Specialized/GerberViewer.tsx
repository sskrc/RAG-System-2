import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { Layers, Eye, EyeOff, Settings2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import gerberToSvg from 'gerber-to-svg';
import { sanitizeSvgMarkup } from '../../../../utils/svgSanitize';
import { buildArchiveExtractUrl, buildArchiveListUrl } from '../Common/fileUrls';
import { apiFetch } from '../../../../lib/api';

interface GerberViewerProps {
    fileUuid: string;
    filename: string;
    richMetadata?: any;
    shareToken?: string;
    shareSubPath?: string;
}

interface GerberLayer {
    id: string;
    name: string;
    svg: string;
    visible: boolean;
    color: string;
    viewBox?: { x: number; y: number; width: number; height: number };
}

/**
 * レイヤーごとの描画色.
 *
 * These are CONTENT, not chrome: the composite below draws each layer in its
 * own colour so copper, silk and drill stay tellable apart, and the same value
 * is what the swatch in the sidebar shows. A gerber file carries no colours of
 * its own, so this palette is the viewer's stand-in for them - it is still the
 * drawing rather than the application, so it is not tokenized and does not move
 * with the theme.
 */
const LAYER_COLORS = [
    '#FF5733', // Orange
    '#33FF57', // Green
    '#3357FF', // Blue
    '#F333FF', // Pink
    '#33FFF3', // Cyan
    '#F3FF33', // Yellow
    '#FF3333', // Red
    '#33FFB5', // Teal
];

const parseSvgViewBox = (svg: string): GerberLayer['viewBox'] => {
    const match = svg.match(/viewBox\s*=\s*["']([^"']+)["']/);
    if (!match) return undefined;

    const values = match[1].trim().split(/[\s,]+/).map(Number);
    if (values.length !== 4 || values.some(value => !Number.isFinite(value))) {
        return undefined;
    }

    const [x, y, width, height] = values;
    return { x, y, width, height };
};

const getLayerCompositeTransform = (
    layerViewBox: GerberLayer['viewBox'],
    combinedViewBox: { minY: number; width: number; height: number },
) => {
    if (!layerViewBox || combinedViewBox.width <= 0 || combinedViewBox.height <= 0) {
        return undefined;
    }

    const combinedYTranslate = combinedViewBox.minY * 2 + combinedViewBox.height;
    const layerYTranslate = layerViewBox.y * 2 + layerViewBox.height;
    const yOffset = combinedYTranslate - layerYTranslate;

    return Math.abs(yOffset) < 0.000001 ? undefined : `translate(0 ${yOffset})`;
};

const GerberViewer: React.FC<GerberViewerProps> = ({ fileUuid, richMetadata, shareToken }) => {
    const { t } = useTranslation();
    const [layers, setLayers] = useState<GerberLayer[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [viewBox, setViewBox] = useState<string>("0 0 100 100");
    const [combinedViewBox, setCombinedViewBox] = useState<{ minX: number; minY: number; width: number; height: number }>({
        minX: 0,
        minY: 0,
        width: 100,
        height: 100,
    });

    const gerberFiles = useMemo(() => {
        return (richMetadata?.gerber_files || []) as string[];
    }, [richMetadata]);

    const resolveUrl = useCallback((entryPath: string, type: 'extract' | 'list' = 'extract') => (
        type === 'extract'
            ? buildArchiveExtractUrl(fileUuid, entryPath, shareToken)
            : buildArchiveListUrl(fileUuid, shareToken)
    ), [fileUuid, shareToken]);

    useEffect(() => {
        const loadLayers = async () => {
            setLoading(true);
            setError(null);
            try {
                const loadedLayers: GerberLayer[] = [];
                const combinedViewBox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };

                for (let i = 0; i < gerberFiles.length; i++) {
                    const filePath = gerberFiles[i];

                    if (filePath.toLowerCase().endsWith('.pcbdoc')) continue;

                    try {
                        const res = await apiFetch(resolveUrl(filePath, 'extract'));
                        if (!res.ok) {
                            console.warn(`Failed to fetch layer ${filePath}: ${res.status}`);
                            continue;
                        }
                        const text = await res.text();
                        console.log(`Layer ${filePath}: fetched ${text.length} bytes.`);

                        if (!text || text.trim().length === 0) {
                            console.warn(`Layer ${filePath} is empty`);
                            continue;
                        }

                        // Sanitize input (remove BOM, normalize line endings)
                        const sanitizedText = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

                        const isDrill = filePath.toLowerCase().endsWith('.drl') ||
                                        filePath.toLowerCase().endsWith('.xln') ||
                                        filePath.toLowerCase().endsWith('.txt') ||
                                        filePath.toLowerCase().endsWith('.drill');
                        const converterOptions = isDrill ? { filetype: 'drill' } : {};

                        const svgStr: string = await new Promise((resolve, reject) => {
                            try {
                                const parser = (gerberToSvg as any)(sanitizedText, converterOptions, (err: any, result: string) => {
                                    if (err) {
                                        console.error(`gerber-to-svg callback error for ${filePath}:`, err);
                                        reject(err);
                                    } else {
                                        resolve(result);
                                    }
                                });

                                // In some versions, it might throw or emit errors on the returned stream-like object
                                if (parser && typeof parser.on === 'function') {
                                    parser.on('error', (err: any) => {
                                        console.error(`gerber-to-svg stream error for ${filePath}:`, err);
                                        reject(err);
                                    });
                                }
                            } catch (err) {
                                console.error(`Sync error in gerber-to-svg for ${filePath}:`, err);
                                reject(err);
                            }
                        });

                        if (!svgStr) {
                            console.warn(`Layer ${filePath} produced no SVG`);
                            continue;
                        }

                        const layerViewBox = parseSvgViewBox(svgStr);
                        if (layerViewBox) {
                            combinedViewBox.minX = Math.min(combinedViewBox.minX, layerViewBox.x);
                            combinedViewBox.minY = Math.min(combinedViewBox.minY, layerViewBox.y);
                            combinedViewBox.maxX = Math.max(combinedViewBox.maxX, layerViewBox.x + layerViewBox.width);
                            combinedViewBox.maxY = Math.max(combinedViewBox.maxY, layerViewBox.y + layerViewBox.height);
                        }

                        // gerber-to-svg output is injected with dangerouslySetInnerHTML;
                        // strip anything that is not plain geometry first.
                        const cleanSvg = sanitizeSvgMarkup(
                            svgStr
                                .replace(/<\?xml[^>]*\?>/g, '')
                                // Root svg は取り外し、合成時に Y 反転の基準だけ全体 viewBox へ合わせる
                                .replace(/<svg\b[^>]*>/i, '')
                                .replace(/<\/svg>/i, '')
                        );

                        loadedLayers.push({
                            id: filePath,
                            name: filePath.split('/').pop() || filePath,
                            svg: cleanSvg,
                            color: LAYER_COLORS[loadedLayers.length % LAYER_COLORS.length],
                            visible: true,
                            viewBox: layerViewBox,
                        });
                    } catch (e) {
                        console.error(`Failed to process layer ${filePath}:`, e);
                    }
                }

                if (loadedLayers.length === 0) {
                    setError(t('preview.gerberNoLayers', "有効なガーバーレイヤーが見つかりませんでした。"));
                } else {
                    setLayers(loadedLayers);
                    if (combinedViewBox.minX !== Infinity) {
                        const minX = combinedViewBox.minX;
                        const minY = combinedViewBox.minY;
                        const width = combinedViewBox.maxX - combinedViewBox.minX;
                        const height = combinedViewBox.maxY - combinedViewBox.minY;
                        setCombinedViewBox({ minX, minY, width, height });
                        setViewBox(`${minX} ${minY} ${width} ${height}`);
                    }
                }
            } catch (e) {
                console.error("Gerber load error:", e);
                setError(t('preview.gerberLoadError', "ガーバーデータの読み込みに失敗しました。"));
            } finally {
                setLoading(false);
            }
        };

        if (gerberFiles.length > 0) {
            loadLayers();
        } else {
            setLoading(false);
            setError(t('preview.gerberNoMetadata', "ガーバー情報が見つかりません。"));
        }
    }, [gerberFiles, fileUuid, shareToken, resolveUrl, t]);

    const toggleLayer = (id: string) => {
        setLayers(prev => prev.map(l => l.id === id ? { ...l, visible: !l.visible } : l));
    };

    if (loading) {
        return (
            <div className="status-pane status-pane--filled">
                <div style={{ textAlign: 'center' }}>
                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }} style={{ marginBottom: 'var(--space-5)' }}>
                        <Play size={32} color="var(--accent-primary)" />
                    </motion.div>
                    <p>{t('preview.loadingGerber', "ガーバーデータを解析中...")}</p>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--filled status-pane--error" style={{ padding: 'var(--space-7)' }}>
                <p>{error}</p>
            </div>
        );
    }

    return (
        <div className="vw-shell vw-shell--row">
            {/* 基板の描画面.

                A media stage rather than the theme-following viewer canvas,
                and deliberately so: the layers are composited with
                `mix-blend-mode: screen`, which only ever ADDS light, so on a
                pale ground every trace washes out to white and the board
                disappears. `--media-ground` is fixed in both themes for the
                same reason a light box is, which is exactly what this needs. */}
            <div className="vw-stage" style={{ padding: 'var(--space-10)' }}>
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
                    filter: 'drop-shadow(0 0 30px rgba(0,0,0,0.6))'
                }}>
                    <svg
                        viewBox={viewBox}
                        style={{
                            maxWidth: '100%',
                            maxHeight: '100%',
                            transition: 'all var(--duration-slow) var(--ease-standard)',
                        }}
                    >
                        {layers.map((layer, idx) => (
                            <g
                                key={idx}
                                style={{
                                    display: layer.visible ? 'block' : 'none',
                                    mixBlendMode: 'screen',
                                    opacity: 0.85,
                                    color: layer.color,
                                }}
                                transform={getLayerCompositeTransform(layer.viewBox, combinedViewBox)}
                                dangerouslySetInnerHTML={{
                                    __html: layer.svg
                                }}
                            />
                        ))}
                    </svg>
                </div>
            </div>

            {/* レイヤーパネル.

                This sits BESIDE the board rather than on it, so it is
                application chrome and follows the theme - which is the whole
                reason the stage next to it does not. It stays lighter than
                that near-black stage in either theme, so it still reads as a
                surface laid next to the artwork and not as a hole. A
                three-band column (header, scrolling list, footer), so the
                middle band owns the scroll rather than the panel. */}
            <div className="vw-panel vw-panel--wide vw-panel--stack">
                <div className="vw-bar">
                    <Layers size={20} color="var(--accent-primary)" />
                    <h4 className="vw-bar-title" style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>{t('preview.layers', "基板レイヤー")}</h4>
                </div>

                <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-5)' }}>
                    {layers.map((layer, idx) => (
                        <div
                            key={idx}
                            onClick={() => toggleLayer(layer.id)}
                            className={`vw-row ${layer.visible ? 'is-active' : 'is-off'}`}
                            style={{ marginBottom: 'var(--space-3)' }}
                        >
                            {/* The chip's fill and the glow around it are the
                                layer's own colour - drawing data - so they are
                                passed in inline and `.vw-swatch` contributes
                                only the theme-following frame. */}
                            <div
                                className="vw-swatch"
                                style={{ background: layer.color, boxShadow: `0 0 10px ${layer.color}88` }}
                            />
                            <span className="vw-row-name" style={{
                                fontSize: 'var(--text-3)',
                                fontWeight: layer.visible ? 'var(--weight-medium)' : 'var(--weight-normal)',
                            }}>{layer.name}</span>
                            {layer.visible ? <Eye size={16} /> : <EyeOff size={16} />}
                        </div>
                    ))}
                </div>

                {/* 描画エンジンの表示: the viewer talking about itself, which
                    is what `.vw-note` is for. The wrapper this replaces only
                    existed to carry the rule and the padding the class already
                    has, and the extra `opacity: 0.7` on top of `--text-muted`
                    went with it - dark ink faded on a light panel costs far
                    more legibility than light ink faded on a dark one. */}
                <div className="vw-note vw-note--ruled-top" style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    <Settings2 size={12} />
                    <span>{t('preview.renderingEngine')}: gerber-to-svg</span>
                </div>
            </div>
        </div>
    );
};

export default GerberViewer;
