import React, { useEffect, useRef, useState, useCallback } from 'react';
import { XCFParser, XCFDataImage } from '@theprogrammingiantpanda/xcfreader/browser';
import axios from 'axios';
import { motion } from 'framer-motion';
import { Layers, Download, ZoomIn, ZoomOut, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LayerTree from './LayerTree';
import { useFileUrls } from '../Common/ShareContext';

interface XcfPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface XcfLayerNode {
    id: number;
    name: string;
    isVisible: boolean;
    isGroup: boolean;
    children: XcfLayerNode[];
    layerIndex?: number; // Index in the flat layers array
    xcfLayer?: any; // Reference to the actual library layer object
}

export const XcfPreview: React.FC<XcfPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [parser, setParser] = useState<XCFParser | null>(null);
    const [layerTree, setLayerTree] = useState<XcfLayerNode[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [viewState, setViewState] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
    const [isWheeling, setIsWheeling] = useState(false);
    const wheelTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
    const [expandedNodes, setExpandedNodes] = useState<Set<number>>(new Set());
    const [loadProgress, setLoadProgress] = useState(0);

    // XCFデータの読み込み
    useEffect(() => {
        const fetchXcf = async () => {
            setLoading(true);
            try {
                const response = await axios.get(contentUrl(fileUuid), {
                    responseType: 'arraybuffer',
                    onDownloadProgress: (progressEvent) => {
                        if (progressEvent.total) {
                            const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
                            setLoadProgress(percent);
                        }
                    }
                });

                // xcfreader internally uses TextDecoder('utf-8') for everything.
                // If the XCF file contains Shift-JIS strings (e.g. from older GIMP on Windows),
                // they become mangled and irreversible. We temporarily patch TextDecoder
                // to gracefully fallback to Shift-JIS when invalid UTF-8 is encountered.
                const OriginalTextDecoder = window.TextDecoder;
                class PatchedTextDecoder {
                    private utf8Decoder = new OriginalTextDecoder('utf-8', { fatal: true });
                    private sjisDecoder = new OriginalTextDecoder('shift-jis');
                    private fallbackDecoder = new OriginalTextDecoder('utf-8');

                    constructor() {
                        // We ignore args as we only intercept xcfreader's utf-8 requests
                    }
                    decode(input?: BufferSource, options?: TextDecodeOptions): string {
                        if (!input) return '';
                        try {
                            return this.utf8Decoder.decode(input, options);
                        } catch {
                            try {
                                return this.sjisDecoder.decode(input, options);
                            } catch {
                                return this.fallbackDecoder.decode(input, options);
                            }
                        }
                    }
                }

                (window as any).TextDecoder = PatchedTextDecoder;
                let parserInstance;
                try {
                    parserInstance = XCFParser.parseBuffer(response.data);
                } finally {
                    window.TextDecoder = OriginalTextDecoder;
                }

                setParser(parserInstance);

                // レイヤーツリーの構築
                // xcfreader holds a flat list of layers, but also a groupLayers tree.
                // We'll map the groupLayers tree to our XcfLayerNode structure.
                let seqId = 0;

                // Map the flat layers to their indices for easier reference
                const layerToIndex = new Map<any, number>();
                parserInstance.layers.forEach((l, idx) => layerToIndex.set(l, idx));

                const mapNodes = (nodes: any[]): XcfLayerNode[] => {
                    return nodes.map(node => {
                        const id = seqId++;
                        return {
                            id,
                            name: node.layer ? node.layer.name : (node.children.length > 0 ? "Group" : "Untitled"),
                            isVisible: node.layer ? node.layer.isVisible : true,
                            isGroup: node.layer ? node.layer.isGroup : true,
                            children: mapNodes(node.children),
                            layerIndex: node.layer ? layerToIndex.get(node.layer) : undefined,
                            xcfLayer: node.layer
                        };
                    });
                };

                const tree = mapNodes(parserInstance.groupLayers.children);
                setLayerTree(tree);

                // 初期展開状態 (全てのグループを展開)
                const initialExpanded = new Set<number>();
                const collectGroups = (nodes: XcfLayerNode[]) => {
                    nodes.forEach(node => {
                        if (node.children.length > 0) {
                            initialExpanded.add(node.id);
                            collectGroups(node.children);
                        }
                    });
                };
                collectGroups(tree);
                setExpandedNodes(initialExpanded);

            } catch (err) {
                console.error('Failed to load XCF:', err);
                setError(t('preview.contentLoadFailed'));
            } finally {
                setLoading(false);
            }
        };

        fetchXcf();
    }, [fileUuid, t, contentUrl]);

    // Fit to Screen
    useEffect(() => {
        if (parser && containerRef.current) {
            const containerWidth = containerRef.current.clientWidth;
            const containerHeight = containerRef.current.clientHeight;
            const xcfWidth = parser.width;
            const xcfHeight = parser.height;

            const scaleX = (containerWidth - 80) / xcfWidth;
            const scaleY = (containerHeight - 80) / xcfHeight;
            const initialScale = Math.min(scaleX, scaleY, 1);

            setViewState({
                zoom: initialScale,
                pan: { x: 0, y: 0 }
            });
        }
    }, [parser]);

    // レンダリング
    const renderXcf = useCallback(() => {
        if (!parser || !canvasRef.current || !layerTree.length) return;

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = parser.width;
        canvas.height = parser.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        // Let xcfreader handle mode/opacity/group boundary calculations.
        // We pass visible layer indices from UI state to avoid mutating readonly layer props.
        const visibleLayerIndices: number[] = [];
        const collectVisibleLayerIndices = (nodes: XcfLayerNode[]) => {
            nodes.forEach((node) => {
                if (node.isVisible && node.layerIndex !== undefined) {
                    visibleLayerIndices.push(node.layerIndex);
                }
                if (node.children.length > 0) {
                    collectVisibleLayerIndices(node.children);
                }
            });
        };
        collectVisibleLayerIndices(layerTree);

        const dataImage = new XCFDataImage(parser.width, parser.height);
        parser.createImage(dataImage, visibleLayerIndices);
        const imgData = new ImageData(
            new Uint8ClampedArray(dataImage.getPixelData()),
            parser.width,
            parser.height
        );
        ctx.putImageData(imgData, 0, 0);
    }, [parser, layerTree]);

    useEffect(() => {
        renderXcf();
    }, [renderXcf]);

    // インタラクション
    const handleToggleVisibility = (nodeId: number) => {
        const toggleRecursive = (nodes: XcfLayerNode[]): XcfLayerNode[] => {
            return nodes.map(n => {
                if (n.id === nodeId) {
                    const nextVisible = !n.isVisible;
                    return { ...n, isVisible: nextVisible };
                }
                if (n.children.length > 0) {
                    return { ...n, children: toggleRecursive(n.children) };
                }
                return n;
            });
        };

        setLayerTree(prev => toggleRecursive(prev));
    };

    const toggleExpand = (id: number) => {
        setExpandedNodes(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        if (e.button === 0 || e.button === 1) {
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

        setIsWheeling(true);
        if (wheelTimeoutRef.current) clearTimeout(wheelTimeoutRef.current);
        wheelTimeoutRef.current = setTimeout(() => setIsWheeling(false), 200);

        const factor = e.deltaY > 0 ? 0.9 : 1.1;
        const rect = containerRef.current.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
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
        <div style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100%',
            color: 'var(--text-muted)',
            background: '#0d0e12',
            gap: '24px'
        }}>
            <div style={{ position: 'relative', width: '280px', height: '4px', background: 'rgba(255,255,255,0.05)', borderRadius: '2px', overflow: 'hidden' }}>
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
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <RefreshCw size={18} className="animate-spin" style={{ color: 'var(--accent-primary)' }} />
                <span style={{ fontSize: '14px', fontWeight: 500, letterSpacing: '0.05em' }}>
                    {t('preview.loadingPreview', 'Loading XCF Preview...')} ({loadProgress}%)
                </span>
            </div>
        </div>
    );

    if (error) return (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--accent-red)', background: '#0d0e12' }}>
            {error}
        </div>
    );

    return (
        <div style={{ display: 'flex', height: '100%', background: '#111', overflow: 'hidden', position: 'relative' }}>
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

                <div style={{
                    position: 'absolute',
                    bottom: '24px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    display: 'flex',
                    gap: '8px',
                    padding: '8px',
                    borderRadius: '12px',
                    background: 'rgba(0,0,0,0.6)',
                    backdropFilter: 'blur(8px)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    zIndex: 10
                }}>
                    <button onClick={() => handleZoomAction(1.2)} className="glass-button" style={{ padding: '8px' }}><ZoomIn size={18} /></button>
                    <button onClick={() => handleZoomAction(1 / 1.2)} className="glass-button" style={{ padding: '8px' }}><ZoomOut size={18} /></button>
                    <button onClick={() => setViewState({ zoom: 1, pan: { x: 0, y: 0 } })} className="glass-button" style={{ padding: '8px', fontSize: '12px' }}>1:1</button>
                    <span style={{ color: 'rgba(255,255,255,0.4)', fontSize: '12px', display: 'flex', alignItems: 'center', padding: '0 8px', borderLeft: '1px solid rgba(255,255,255,0.1)' }}>
                        {filename}
                    </span>
                </div>
            </div>

            <div style={{
                width: '300px',
                background: 'rgba(20, 20, 25, 0.95)',
                borderLeft: '1px solid rgba(255,255,255,0.1)',
                display: 'flex',
                flexDirection: 'column',
                zIndex: 20
            }}>
                <div style={{
                    padding: '20px 24px',
                    borderBottom: '1px solid rgba(255,255,255,0.05)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: 'rgba(255,255,255,0.02)',
                    position: 'relative'
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <Layers size={18} style={{ color: 'var(--accent-primary)' }} />
                        <span style={{ fontWeight: 700, letterSpacing: '0.05em', fontSize: '14px', textTransform: 'uppercase' }}>{t('preview.layers', 'Layers')}</span>
                    </div>
                </div>

                <div className="custom-scrollbar" style={{ flex: 1, overflowY: 'auto', padding: '12px' }}>
                    <LayerTree
                        nodes={layerTree}
                        expandedNodes={expandedNodes}
                        getId={(node) => node.id}
                        getChildren={(node) => node.children}
                        getHidden={(node) => !node.isVisible}
                        getNameMeta={(node) => ({
                            label: node.name,
                            badge: node.isGroup ? '(group)' : null,
                            opacity: node.isGroup ? 0.8 : 1,
                        })}
                        onToggleExpand={toggleExpand}
                        onToggleVisibility={(node) => handleToggleVisibility(node.id)}
                    />
                </div>

                <div style={{ padding: '20px', borderTop: '1px solid rgba(255,255,255,0.05)', background: 'rgba(0,0,0,0.2)' }}>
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
                        {t('preview.saveAsPng', 'Save as PNG')}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default XcfPreview;
