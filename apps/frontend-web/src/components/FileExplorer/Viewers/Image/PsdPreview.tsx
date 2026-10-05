import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { Psd } from 'ag-psd';
import { readPsd } from 'ag-psd';
import { apiClient, isApiError } from '../../../../lib/api';
import { motion, AnimatePresence } from 'framer-motion';
import { Layers, Download, ZoomIn, ZoomOut, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LayerTree from './LayerTree';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { buildPsdLayerTree, composePsd, type PsdLayerNode as LayerNode } from './psdComposite';

interface PsdPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

export const PsdPreview: React.FC<PsdPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl, thumbnailUrl } = useFileUrls({ shareToken });
    // ag-psd cannot read every PSD (16-bit RLE image data throws "Invalid bit
    // depth"). The server draws those with ImageMagick, so show its flat
    // rendering rather than an error; only the layers are lost.
    const [flatOnly, setFlatOnly] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [psdData, setPsdData] = useState<Psd | null>(null);
    const [layerTree, setLayerTree] = useState<LayerNode[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [viewState, setViewState] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
    const [isWheeling, setIsWheeling] = useState(false);
    const wheelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const [expandedNodes, setExpandedNodes] = useState<Set<number>>(new Set());
    const [renderTrigger, setRenderTrigger] = useState(0);
    const [loadProgress, setLoadProgress] = useState(0);
    const [psdToolCompliant, setPsdToolCompliant] = useState(true);
    const [showTooltip, setShowTooltip] = useState(false);
    // One canvas per nesting depth of clipping groups, reused across renders.
    const groupCanvasesRef = useRef<HTMLCanvasElement[]>([]);

    const clearRenderBuffers = useCallback(() => {
        groupCanvasesRef.current = [];
    }, []);

    useEffect(() => {
        return () => {
            clearRenderBuffers();
        };
    }, [clearRenderBuffers]);

    // PSDデータの読み込み
    useEffect(() => {
        const fetchPsd = async () => {
            setLoading(true);
            try {
                const response = await apiClient.get(contentUrl(fileUuid), {
                    responseType: 'arraybuffer',
                    onDownloadProgress: (progressEvent) => {
                        if (progressEvent.total) {
                            const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
                            setLoadProgress(percent);
                        }
                    }
                });

                const psd = readPsd(response.data);
                setPsdData(psd);
                clearRenderBuffers();

                // レイヤーツリーの構築 (下から上。クリッピングは直下のレイヤーに付ける)
                let seqId = 0;
                const tree = buildPsdLayerTree(psd.children || [], () => seqId++);
                setLayerTree(tree);

                // 初期表示状態の計算 (表示中のレイヤーがあるフォルダを展開)
                const initialExpanded = new Set<number>();
                const checkExpansion = (nodes: LayerNode[]) => {
                    nodes.forEach(node => {
                        if (node.children) {
                            const hasVisibleLayer = (n: LayerNode): boolean => {
                                if (!n.hidden && !n.children) return true;
                                if (n.children) return n.children.some(c => hasVisibleLayer(c));
                                return false;
                            };

                            if (!node.hidden && hasVisibleLayer(node)) {
                                initialExpanded.add(node.id);
                            }
                            checkExpansion(node.children);
                        }
                    });
                };
                checkExpansion(tree);
                setExpandedNodes(initialExpanded);

            } catch (err) {
                console.error('Failed to load PSD:', err);
                // A file that arrived but would not parse: the server may
                // still draw it. A failed request has nothing to fall back to.
                if (isApiError(err)) setError(t('preview.contentLoadFailed'));
                else setFlatOnly(true);
            } finally {
                setLoading(false);
            }
        };

        fetchPsd();
    }, [fileUuid, t, clearRenderBuffers, contentUrl]);

    // 初期表示設定 (Fit to Screen)
    useEffect(() => {
        if (psdData && containerRef.current) {
            const containerWidth = containerRef.current.clientWidth;
            const containerHeight = containerRef.current.clientHeight;
            const psdWidth = psdData.width;
            const psdHeight = psdData.height;

            const scaleX = (containerWidth - 80) / psdWidth;
            const scaleY = (containerHeight - 80) / psdHeight;
            const initialScale = Math.min(scaleX, scaleY, 1);

            setViewState({
                zoom: initialScale,
                pan: { x: 0, y: 0 }
            });
        }
    }, [psdData]);

    const getGroupCanvas = useCallback((depth: number, width: number, height: number): HTMLCanvasElement => {
        const pool = groupCanvasesRef.current;
        const canvas = pool[depth] ?? document.createElement('canvas');
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        pool[depth] = canvas;
        return canvas;
    }, []);

    // レンダリングロジック
    const renderPsd = useCallback(() => {
        if (!psdData || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = psdData.width;
        canvas.height = psdData.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        composePsd(ctx, layerTree, {
            width: canvas.width,
            height: canvas.height,
            groupCanvas: depth => getGroupCanvas(depth, canvas.width, canvas.height),
        });
    }, [psdData, layerTree, getGroupCanvas]);

    useEffect(() => {
        renderPsd();
    }, [renderPsd, renderTrigger]);

    // インタラクション
    const handleToggleVisibility = (node: LayerNode) => {
        if (node.isForceVisible) return;

        const toggleRecursive = (nodes: LayerNode[]): LayerNode[] => {
            const targetIndex = nodes.findIndex(n => n.id === node.id);

            if (targetIndex !== -1) {
                const targetNode = nodes[targetIndex];
                const newHidden = !targetNode.hidden;

                return nodes.map((n, i) => {
                    if (i === targetIndex) {
                        return { ...n, hidden: newHidden };
                    }
                    // ラジオボタンの処理: 対象が可視になった場合、同じ階層の他のラジオボタンを非表示にする
                    if (psdToolCompliant && !newHidden && targetNode.isRadio && n.isRadio) {
                        return { ...n, hidden: true };
                    }
                    return n;
                });
            }

            return nodes.map(n => ({
                ...n,
                children: n.children ? toggleRecursive(n.children) : n.children
            }));
        };

        setLayerTree(prev => toggleRecursive(prev));
        setRenderTrigger(prev => prev + 1);
    };

    const toggleExpand = (id: number) => {
        setExpandedNodes(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    // マウスカーソル移動
    const handleMouseDown = (e: React.MouseEvent) => {
        if (e.button === 0 || e.button === 1) { // Left or Middle
            setIsDragging(true);
            setDragStart({ x: e.clientX - viewState.pan.x, y: e.clientY - viewState.pan.y });
        }
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (isDragging) {
            setViewState(prev => ({
                ...prev,
                pan: {
                    x: e.clientX - dragStart.x,
                    y: e.clientY - dragStart.y
                }
            }));
        }
    };

    const handleMouseUp = () => setIsDragging(false);

    const handleWheel = (e: React.WheelEvent) => {
        if (!containerRef.current) return;

        // Transitionを無効化
        setIsWheeling(true);
        if (wheelTimeoutRef.current) clearTimeout(wheelTimeoutRef.current);
        wheelTimeoutRef.current = setTimeout(() => setIsWheeling(false), 200);

        const factor = e.deltaY > 0 ? 0.9 : 1.1;
        const rect = containerRef.current.getBoundingClientRect();

        // マウスのコンテナ内座標
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;

        // コンテナ中心からの相対座標
        const relativeX = mouseX - rect.width / 2;
        const relativeY = mouseY - rect.height / 2;

        setViewState(prev => {
            const nextZoom = Math.max(0.1, Math.min(10, prev.zoom * factor));
            const actualFactor = nextZoom / prev.zoom;

            return {
                zoom: nextZoom,
                pan: {
                    x: relativeX - (relativeX - prev.pan.x) * actualFactor,
                    y: relativeY - (relativeY - prev.pan.y) * actualFactor
                }
            };
        });
    };

    const handleZoomAction = (factor: number) => {
        setViewState(prev => {
            const nextZoom = Math.max(0.1, Math.min(10, prev.zoom * factor));
            const actualFactor = nextZoom / prev.zoom;
            return {
                zoom: nextZoom,
                pan: {
                    x: prev.pan.x * actualFactor,
                    y: prev.pan.y * actualFactor
                }
            };
        });
    };

    if (loading) return (
        <div className="status-pane status-pane--filled status-pane--stacked">
            <div style={{ position: 'relative', width: '280px', height: '4px', background: 'var(--border-hairline)', borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${loadProgress}%` }}
                    style={{
                        height: '100%',
                        background: 'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
                        // The glow was the dark theme's --accent-primary written out at 0.5;
                        // --accent-border is that same halo strength in both themes.
                        boxShadow: '0 0 10px var(--accent-border)'
                    }}
                />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                <RefreshCw size={18} className="animate-spin" style={{ color: 'var(--accent-primary)' }} />
                <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', letterSpacing: '0.05em' }}>
                    {t('preview.loadingPreview')} ({loadProgress}%)
                </span>
            </div>
        </div>
    );

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (flatOnly) {
        return (
            <div className="vw-shell">
                <div className="vw-notice-bar" role="status">
                    <span>{t('preview.image.psdFlattened')}</span>
                </div>
                <img
                    src={thumbnailUrl(fileUuid)}
                    alt={filename}
                    onError={() => setError(t('preview.contentLoadFailed'))}
                    style={{ flex: 1, minHeight: 0, width: '100%', objectFit: 'contain' }}
                />
            </div>
        );
    }

    return (
        // The composite sits on the fixed media ground with the alpha checker
        // behind it: a PSD is judged against a constant, so the stage and the
        // controls floating on it stay put while the layer panel beside them
        // follows the theme. `.vw-stage--grab` owns the grab/grabbing cursor,
        // which is why no `cursor` is passed in - an inline one would beat the
        // class's own `:active` rule.
        <div className="vw-shell vw-shell--row">
            {/* メインプレビューエリア */}
            <div
                ref={containerRef}
                className="vw-stage vw-stage--checker vw-stage--grab"
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={handleWheel}
            >
                <div style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    transform: `translate(calc(-50% + ${viewState.pan.x}px), calc(-50% + ${viewState.pan.y}px)) scale(${viewState.zoom})`,
                    transition: (isDragging || isWheeling) ? 'none' : 'transform 0.1s ease-out'
                }}>
                    <canvas ref={canvasRef} style={{ boxShadow: 'var(--shadow-ambient)', maxWidth: 'none' }} />
                </div>

                {/* 操作パネル */}
                <div className="vw-plate vw-plate--bottom" style={{ zIndex: 10 }}>
                    <button onClick={() => handleZoomAction(1.2)} className="vw-media-btn"><ZoomIn size={18} /></button>
                    <button onClick={() => handleZoomAction(1 / 1.2)} className="vw-media-btn"><ZoomOut size={18} /></button>
                    <button onClick={() => setViewState({ zoom: 1, pan: { x: 0, y: 0 } })} className="vw-media-btn">1:1</button>
                    <span
                        className="vw-plate-dim"
                        style={{ display: 'flex', alignItems: 'center', padding: '0 var(--space-4)', borderLeft: '1px solid var(--on-media-border)' }}
                    >
                        {filename}
                    </span>
                </div>
            </div>

            {/* レイヤーパネル.

                This panel sits BESIDE the pixels rather than on them, so it is
                app chrome and follows the theme - which is the whole reason the
                stage next to it does not. `.vw-panel` owns its own vertical
                scroll and padding; this one is a three-band column (header,
                scrolling tree, footer) whose middle band scrolls instead, so
                only those two declarations are overridden. */}
            <div className="vw-panel vw-panel--wide vw-panel--stack" style={{ zIndex: 20 }}>
                <div className="vw-bar" style={{ justifyContent: 'space-between', position: 'relative' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                        <Layers size={18} style={{ color: 'var(--accent-primary)' }} />
                        <span style={{ fontWeight: 'var(--weight-bold)', letterSpacing: '0.05em', fontSize: 'var(--text-3)', textTransform: 'uppercase' }}>{t('preview.layers')}</span>
                    </div>

                    <div
                        onMouseEnter={() => setShowTooltip(true)}
                        onMouseLeave={() => setShowTooltip(false)}
                        style={{ display: 'flex', alignItems: 'center' }}
                    >
                        <label className="switch">
                            <input
                                type="checkbox"
                                checked={psdToolCompliant}
                                onChange={(e) => setPsdToolCompliant(e.target.checked)}
                            />
                            <span className="slider round"></span>
                        </label>
                    </div>

                    <AnimatePresence>
                        {showTooltip && (
                            <motion.div
                                initial={{ opacity: 0, x: 10, scale: 0.95 }}
                                animate={{ opacity: 1, x: 0, scale: 1 }}
                                exit={{ opacity: 0, x: 5, scale: 0.95 }}
                                style={{
                                    position: 'absolute',
                                    right: '64px',
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    width: '240px',
                                    padding: 'var(--space-5)',
                                    background: 'var(--panel-strong)',
                                    backdropFilter: 'blur(12px)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--radius-2)',
                                    boxShadow: 'var(--shadow-md)',
                                    zIndex: 100,
                                    pointerEvents: 'none',
                                    textAlign: 'left'
                                }}
                            >
                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-2)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    {t('preview.psdToolCompliant')}
                                </div>
                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-primary)', lineHeight: 'var(--leading-normal)', whiteSpace: 'pre-line' }}>
                                    {t('preview.psdToolCompliantDescription')}
                                </div>
                                <div style={{
                                    position: 'absolute',
                                    right: '-5px',
                                    top: '50%',
                                    transform: 'translateY(-50%) rotate(45deg)',
                                    width: '10px',
                                    height: '10px',
                                    background: 'var(--panel-strong)',
                                    borderRight: '1px solid var(--border-color)',
                                    borderTop: '1px solid var(--border-color)',
                                }} />
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-5)' }}>
                    <LayerTree
                        nodes={layerTree}
                        expandedNodes={expandedNodes}
                        getId={(node) => node.id}
                        getChildren={(node) => node.children}
                        getHidden={(node) => !!node.hidden}
                        getNameMeta={(node) => {
                            const label = psdToolCompliant && (node.isForceVisible || node.isRadio)
                                ? (node.name?.substring(1) || '')
                                : (node.name || '');
                            return {
                                label,
                                badge: node.clipping ? '(clipping)' : null,
                                // off-scale: LayerTreeNameMeta.fontWeight is a typed number in a data structure, not a style object.
                                fontWeight: psdToolCompliant && node.isRadio ? 600 : 400,
                                fontStyle: node.clipping ? 'italic' : 'normal',
                            };
                        }}
                        onToggleExpand={toggleExpand}
                        onToggleVisibility={handleToggleVisibility}
                        canToggleVisibility={(node) => !(psdToolCompliant && node.isForceVisible)}
                        isLocked={(node) => !!(psdToolCompliant && node.isForceVisible)}
                    />
                </div>

                <div style={{ padding: 'var(--space-7)', borderTop: '1px solid var(--border-hairline)', background: 'var(--bar-sunken)' }}>
                    <button
                        onClick={() => {
                            const link = document.createElement('a');
                            link.download = `rendered_${fileUuid}.png`;
                            link.href = canvasRef.current?.toDataURL('image/png') || '';
                            link.click();
                        }}
                        className="ui-primary-action ui-primary-action-block"
                    >
                        <Download size={18} />
                        {t('preview.saveAsPng')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default PsdPreview;
