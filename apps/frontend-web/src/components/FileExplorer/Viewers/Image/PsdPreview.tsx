import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { Psd, Layer } from 'ag-psd';
import { readPsd } from 'ag-psd';
import { apiClient } from '../../../../lib/api';
import { motion, AnimatePresence } from 'framer-motion';
import { Layers, Download, ZoomIn, ZoomOut, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LayerTree from './LayerTree';
import { useFileUrls } from '../Common/ShareContext';

interface PsdPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface LayerNode extends Layer {
    id: number;
    children?: LayerNode[];
    isForceVisible?: boolean;
    isRadio?: boolean;
    clippingLayers?: LayerNode[];
    parent?: LayerNode;
    stateHash?: string;
    buffer?: HTMLCanvasElement;
}

export const PsdPreview: React.FC<PsdPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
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
    const clippingLayerBufferCacheRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
    const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);

    const clearRenderBuffers = useCallback(() => {
        clippingLayerBufferCacheRef.current.clear();
        scratchCanvasRef.current = null;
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

                // レイヤーツリーの構築
                let seqId = 0;
                const buildTree = (layers: Layer[], parent?: LayerNode): LayerNode[] => {
                    const result: LayerNode[] = [];
                    let currentClippingTarget: LayerNode | null = null;

                    for (let i = layers.length - 1; i >= 0; i--) {
                        const l = layers[i];
                        const name = l.name || '';
                        const id = seqId++;

                        const node: LayerNode = {
                            ...l,
                            id,
                            parent,
                            children: undefined,
                            isForceVisible: name.startsWith('!'),
                            isRadio: name.startsWith('*'),
                            clippingLayers: []
                        };

                        if (l.children) {
                            node.children = buildTree(l.children, node);
                        }

                        if (l.clipping) {
                            if (currentClippingTarget) {
                                currentClippingTarget.clippingLayers?.push(node);
                            }
                        } else {
                            currentClippingTarget = node;
                            result.push(node);
                        }
                    }
                    return result.reverse(); // 表示順に合わせる（下から上）
                };

                const tree = buildTree(psd.children || []);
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
                setError(t('preview.contentLoadFailed'));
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

    const getScratchCanvas = useCallback((width: number, height: number): HTMLCanvasElement => {
        const scratch = scratchCanvasRef.current ?? document.createElement('canvas');
        if (scratch.width !== width) scratch.width = width;
        if (scratch.height !== height) scratch.height = height;
        scratchCanvasRef.current = scratch;
        return scratch;
    }, []);

    const getClippingLayerBuffer = useCallback((node: LayerNode, width: number, height: number): HTMLCanvasElement | null => {
        if (!node.canvas) return null;

        const cached = clippingLayerBufferCacheRef.current.get(node.id);
        if (cached && cached.width === width && cached.height === height) {
            return cached;
        }

        const buffer = document.createElement('canvas');
        buffer.width = width;
        buffer.height = height;
        const bctx = buffer.getContext('2d');
        if (!bctx) return null;
        bctx.clearRect(0, 0, width, height);
        bctx.drawImage(node.canvas, node.left || 0, node.top || 0);
        clippingLayerBufferCacheRef.current.set(node.id, buffer);
        return buffer;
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
        const scratchCanvas = getScratchCanvas(canvas.width, canvas.height);
        const scratchCtx = scratchCanvas.getContext('2d');
        if (!scratchCtx) return;

        // レイヤーを再帰的に描画
        const renderAll = (nodes: LayerNode[]) => {
            nodes.forEach(node => {
                if (node.hidden) return;

                if (node.canvas) {
                    ctx.save();
                    ctx.globalAlpha = (node.opacity ?? 1);
                    ctx.drawImage(node.canvas, node.left || 0, node.top || 0);
                    ctx.restore();
                }

                if (node.clippingLayers) {
                    node.clippingLayers.forEach(clip => {
                        if (clip.hidden || !clip.canvas) return;
                        ctx.save();
                        // Reuse a single scratch + per-layer buffer to reduce GC pressure.
                        scratchCtx.clearRect(0, 0, canvas.width, canvas.height);
                        const clipBuffer = getClippingLayerBuffer(clip, canvas.width, canvas.height);
                        if (!clipBuffer) {
                            ctx.restore();
                            return;
                        }
                        scratchCtx.drawImage(clipBuffer, 0, 0);
                        ctx.globalCompositeOperation = 'source-atop';
                        ctx.drawImage(scratchCanvas, 0, 0);
                        ctx.restore();
                    });
                }

                if (node.children) {
                    renderAll(node.children);
                }
            });
        };

        renderAll(layerTree);
    }, [psdData, layerTree, getScratchCanvas, getClippingLayerBuffer]);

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
            <div style={{ position: 'relative', width: '280px', height: '4px', background: 'rgba(255,255,255,0.05)', borderRadius: 'var(--radius-1)', overflow: 'hidden' }}>
                <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${loadProgress}%` }}
                    style={{
                        height: '100%',
                        background: 'linear-gradient(90deg, var(--accent-primary), var(--accent-secondary))',
                        boxShadow: '0 0 10px rgba(129, 140, 248, 0.5)'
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

    if (error) return (
        <div className="status-pane status-pane--filled status-pane--error">
            {error}
        </div>
    );

    return (
        <div style={{ display: 'flex', height: '100%', background: '#111', overflow: 'hidden', position: 'relative' }}>
            {/* メインプレビューエリア */}
            <div
                ref={containerRef}
                style={{
                    flex: 1,
                    position: 'relative',
                    overflow: 'hidden',
                    cursor: isDragging ? 'grabbing' : 'grab',
                    background: 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 50% / 20px 20px'
                }}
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
                    <canvas ref={canvasRef} style={{ boxShadow: '0 0 40px rgba(0,0,0,0.5)', maxWidth: 'none' }} />
                </div>

                {/* 操作パネル */}
                <div style={{
                    position: 'absolute',
                    bottom: '24px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    display: 'flex',
                    gap: 'var(--space-4)',
                    padding: 'var(--space-4)',
                    borderRadius: 'var(--radius-3)',
                    background: 'rgba(0,0,0,0.6)',
                    backdropFilter: 'blur(8px)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    zIndex: 10
                }}>
                    <button onClick={() => handleZoomAction(1.2)} className="glass-button" style={{ padding: 'var(--space-4)' }}><ZoomIn size={18} /></button>
                    <button onClick={() => handleZoomAction(1 / 1.2)} className="glass-button" style={{ padding: 'var(--space-4)' }}><ZoomOut size={18} /></button>
                    <button onClick={() => setViewState({ zoom: 1, pan: { x: 0, y: 0 } })} className="glass-button" style={{ padding: 'var(--space-4)', fontSize: 'var(--text-2)' }}>1:1</button>
                    <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: 'var(--text-2)', display: 'flex', alignItems: 'center', padding: '0 var(--space-4)', borderLeft: '1px solid rgba(255,255,255,0.1)' }}>
                        {filename}
                    </span>
                </div>
            </div>

            {/* レイヤーパネル */}
            <div style={{
                width: '300px',
                background: 'rgba(20, 20, 25, 0.95)',
                borderLeft: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexDirection: 'column',
                zIndex: 20
            }}>
                <div style={{
                    padding: 'var(--space-7) var(--space-8)',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: 'rgba(255,255,255,0.02)',
                    position: 'relative'
                }}>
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
                                    background: 'rgba(20, 20, 25, 0.95)',
                                    backdropFilter: 'blur(12px)',
                                    border: '1px solid rgba(255, 255, 255, 0.1)',
                                    borderRadius: 'var(--radius-2)',
                                    boxShadow: '0 10px 25px rgba(0,0,0,0.4)',
                                    zIndex: 100,
                                    pointerEvents: 'none',
                                    textAlign: 'left'
                                }}
                            >
                                <div style={{ fontSize: 'var(--text-2)', color: 'rgba(255,255,255,0.5)', marginBottom: 'var(--space-2)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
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
                                    background: 'rgba(20, 20, 25, 0.95)',
                                    borderRight: '1px solid rgba(255, 255, 255, 0.1)',
                                    borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                                }} />
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                <div style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-5)' }}>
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

                <div style={{ padding: 'var(--space-7)', borderTop: '1px solid rgba(255,255,255,0.05)', background: 'rgba(0,0,0,0.2)' }}>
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
