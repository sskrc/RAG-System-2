import React, { useEffect, useState, useMemo } from 'react';
import { Layers, Eye, EyeOff, Settings2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
// @ts-ignore
import gerberToSvg from 'gerber-to-svg';
import { sanitizeSvgMarkup } from '../../../../utils/svgSanitize';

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

    const resolveUrl = (entryPath: string, type: 'extract' | 'list' = 'extract') => {
        if (shareToken) {
            let url = `/api/v1/public/shares/${shareToken}/archive/${type === 'extract' ? 'extract' : 'contents'}?uuid=${encodeURIComponent(fileUuid)}`;
            if (type === 'extract') {
                url += `&entry=${encodeURIComponent(entryPath)}`;
            }
            return url;
        }
        return `/api/fs/files/${fileUuid}/archive/${type === 'extract' ? 'extract' : 'contents'}?path=${encodeURIComponent(entryPath)}`;
    };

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
                        const res = await fetch(resolveUrl(filePath, 'extract'));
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
    }, [gerberFiles, fileUuid, shareToken, t]);

    const toggleLayer = (id: string) => {
        setLayers(prev => prev.map(l => l.id === id ? { ...l, visible: !l.visible } : l));
    };

    if (loading) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                <div style={{ textAlign: 'center' }}>
                    <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: "linear" }} style={{ marginBottom: 12 }}>
                        <Play size={32} color="var(--accent-primary)" />
                    </motion.div>
                    <p>{t('preview.loadingGerber', "ガーバーデータを解析中...")}</p>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#ff4b2b', padding: 20 }}>
                <p>{error}</p>
            </div>
        );
    }

    return (
        <div style={{ width: '100%', height: '100%', display: 'flex', background: '#0a0a0f', overflow: 'hidden', position: 'relative' }}>
            {/* Main Viewer Area */}
            <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '40px' }}>
                <div style={{ 
                    width: '100%', 
                    height: '100%', 
                    position: 'relative', 
                    display: 'flex', 
                    alignItems: 'center', 
                    justifyContent: 'center',
                    filter: 'drop-shadow(0 0 30px rgba(0,0,0,0.6))'
                }}>
                    <svg 
                        viewBox={viewBox} 
                        style={{ 
                            maxWidth: '100%', 
                            maxHeight: '100%', 
                            transition: 'all 0.3s ease',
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

            {/* Sidebar Controls */}
            <div style={{ 
                width: '320px', 
                background: 'rgba(255,255,255,0.03)', 
                borderLeft: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexDirection: 'column',
                backdropFilter: 'blur(20px)'
            }}>
                <div style={{ padding: '24px', borderBottom: '1px solid rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <Layers size={20} color="var(--accent-primary)" />
                    <h4 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>{t('preview.layers', "基板レイヤー")}</h4>
                </div>

                <div style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
                    {layers.map((layer, idx) => (
                        <div 
                            key={idx}
                            onClick={() => toggleLayer(layer.id)}
                            style={{ 
                                padding: '12px 16px',
                                borderRadius: '10px',
                                marginBottom: '6px',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                background: layer.visible ? 'rgba(255,255,255,0.06)' : 'transparent',
                                transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                                border: '1px solid',
                                borderColor: layer.visible ? 'rgba(255,255,255,0.1)' : 'transparent'
                            }}
                            onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.1)'}
                            onMouseLeave={e => e.currentTarget.style.background = layer.visible ? 'rgba(255,255,255,0.06)' : 'transparent'}
                        >
                            <div style={{ 
                                width: '14px', 
                                height: '14px', 
                                borderRadius: '4px', 
                                background: layer.color,
                                boxShadow: `0 0 10px ${layer.color}88`
                            }} />
                            <span style={{ 
                                flex: 1, 
                                fontSize: '13px', 
                                color: layer.visible ? '#fff' : 'var(--text-muted)',
                                fontWeight: layer.visible ? 500 : 400,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis'
                            }}>{layer.name}</span>
                            {layer.visible ? <Eye size={16} color="var(--accent-primary)" /> : <EyeOff size={16} color="var(--text-muted)" />}
                        </div>
                    ))}
                </div>

                <div style={{ padding: '24px', borderTop: '1px solid rgba(255,255,255,0.1)', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '8px', opacity: 0.7 }}>
                        <Settings2 size={12} />
                        <span>{t('preview.renderingEngine')}: gerber-to-svg</span>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default GerberViewer;
