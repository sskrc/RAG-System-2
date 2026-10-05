import React, { useEffect, useRef, useState, useCallback } from 'react';
import { XCFParser } from '@theprogrammingiantpanda/xcfreader/browser';
import { apiClient } from '../../../../lib/api';
import { motion } from 'framer-motion';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LayerTree from './LayerTree';
import LayeredImageShell from './LayeredImageShell';
import { useFileUrls } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { renderXcfLayers } from './xcfRender';

// xcfreader decodes every string with TextDecoder('utf-8'). An XCF written by an
// older GIMP on Windows can carry Shift-JIS strings, which that decoder mangles
// irreversibly, so while the parser runs the global TextDecoder is swapped for
// one that falls back to Shift-JIS on invalid UTF-8.
//
// Module scope on purpose: a class declared inside the component makes the React
// compiler skip the whole component (react-hooks/unsupported-syntax).
const NativeTextDecoder = globalThis.TextDecoder;

class ShiftJisFallbackTextDecoder {
    private utf8Decoder = new NativeTextDecoder('utf-8', { fatal: true });
    private sjisDecoder = new NativeTextDecoder('shift-jis');
    private fallbackDecoder = new NativeTextDecoder('utf-8');

    // Constructor arguments are ignored: only xcfreader's utf-8 requests are intercepted.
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

const withShiftJisFallback = <T,>(run: () => T): T => {
    globalThis.TextDecoder = ShiftJisFallbackTextDecoder as unknown as typeof TextDecoder;
    try {
        return run();
    } finally {
        globalThis.TextDecoder = NativeTextDecoder;
    }
};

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
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [parser, setParser] = useState<XCFParser | null>(null);
    const [layerTree, setLayerTree] = useState<XcfLayerNode[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [expandedNodes, setExpandedNodes] = useState<Set<number>>(new Set());
    const [loadProgress, setLoadProgress] = useState(0);

    // XCFデータの読み込み
    useEffect(() => {
        const fetchXcf = async () => {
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

                const parserInstance = withShiftJisFallback(() => XCFParser.parseBuffer(response.data));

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
        // The visible layer indices come from UI state (xcfRender.ts makes the
        // file's own VISIBLE flag not veto them).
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

        const imgData = new ImageData(
            renderXcfLayers(parser, visibleLayerIndices),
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
                    {t('preview.loadingPreview', 'Loading XCF Preview...')} ({loadProgress}%)
                </span>
            </div>
        </div>
    );

    if (error) return <StatusPane tone="error">{error}</StatusPane>;

    const savePng = () => {
        const link = document.createElement('a');
        link.download = `rendered_${fileUuid}.png`;
        link.href = canvasRef.current?.toDataURL('image/png') || '';
        link.click();
    };

    return (
        <LayeredImageShell
            filename={filename}
            canvasRef={canvasRef}
            imageSize={parser ? { width: parser.width, height: parser.height } : null}
            onSavePng={savePng}
        >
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
        </LayeredImageShell>
    );
};

export default XcfPreview;
