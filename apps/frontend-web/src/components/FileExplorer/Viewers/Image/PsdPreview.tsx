import React, { useEffect, useRef, useState, useCallback } from 'react';
import type { Psd } from 'ag-psd';
import { readPsd } from 'ag-psd';
import { apiClient, isApiError } from '../../../../lib/api';
import { motion, AnimatePresence } from 'framer-motion';
import { Info, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import LayerTree from './LayerTree';
import LayeredImageShell from './LayeredImageShell';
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
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [psdData, setPsdData] = useState<Psd | null>(null);
    const [layerTree, setLayerTree] = useState<LayerNode[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [expandedNodes, setExpandedNodes] = useState<Set<number>>(new Set());
    const [renderTrigger, setRenderTrigger] = useState(0);
    const [loadProgress, setLoadProgress] = useState(0);
    const [psdToolCompliant, setPsdToolCompliant] = useState(true);
    // The explanation opens on hover for a mouse and on a tap of the info
    // button for a finger, which has no hover to give.
    const [infoHovered, setInfoHovered] = useState(false);
    const [infoPinned, setInfoPinned] = useState(false);
    const showInfo = infoHovered || infoPinned;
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

    const savePng = () => {
        const link = document.createElement('a');
        link.download = `rendered_${fileUuid}.png`;
        link.href = canvasRef.current?.toDataURL('image/png') || '';
        link.click();
    };

    const psdToolSwitch = (
        <>
            <button
                type="button"
                className={`ui-icon-button${showInfo ? ' is-active' : ''}`}
                onClick={() => setInfoPinned(v => !v)}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setInfoHovered(true); }}
                onPointerLeave={(e) => { if (e.pointerType === 'mouse') setInfoHovered(false); }}
                title={t('preview.psdToolCompliant')}
                aria-label={t('preview.psdToolCompliant')}
                aria-expanded={showInfo}
            >
                <Info size={16} />
            </button>
            <label className="switch">
                <input
                    type="checkbox"
                    checked={psdToolCompliant}
                    onChange={(e) => setPsdToolCompliant(e.target.checked)}
                    aria-label={t('preview.psdToolCompliant')}
                />
                <span className="slider round"></span>
            </label>

            {/* Under the header and inside the panel: the panel clips what
                overflows it, which is what cut the left edge off this when it
                opened beside the switch. */}
            <AnimatePresence>
                {showInfo && (
                    <motion.div
                        initial={{ opacity: 0, y: -4, scale: 0.98 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -2, scale: 0.98 }}
                        role="note"
                        style={{
                            position: 'absolute',
                            top: 'calc(100% + var(--space-2))',
                            right: 'var(--space-4)',
                            width: 'min(260px, calc(100% - var(--space-8)))',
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
                    </motion.div>
                )}
            </AnimatePresence>
        </>
    );

    return (
        <LayeredImageShell
            filename={filename}
            canvasRef={canvasRef}
            imageSize={psdData ? { width: psdData.width, height: psdData.height } : null}
            headerExtra={psdToolSwitch}
            onSavePng={savePng}
        >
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
        </LayeredImageShell>
    );
};

export default PsdPreview;
