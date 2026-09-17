import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Folder, File, AlertCircle } from 'lucide-react';
import { useIsMobile } from '../../hooks/useIsMobile';

interface DiskUsageNode {
    name: string;
    size: number;
    kind: 'directory' | 'file' | 'denied' | 'error' | 'others';
    children?: DiskUsageNode[];
    actualSize?: number; // Store actual total size for grouped nodes
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
    data: DiskUsageNode;
    depth: number;
    path: string;
}

const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const getFileTypeColor = (name: string, isDir: boolean, isOthers?: boolean): string => {
    if (isOthers) return '#475569'; // Slate-600 for grouped items
    if (isDir) return 'rgba(30, 41, 59, 1)'; // Solid dark for folders
    const ext = name.split('.').pop()?.toLowerCase();
    switch (ext) {
        case 'psd': case 'xcf': case 'ai': return '#8b5cf6'; // Indigo
        case 'png': case 'jpg': case 'jpeg': case 'gif': case 'webp': return '#ec4899'; // Pink
        case 'mp4': case 'mkv': case 'mov': return '#3b82f6'; // Blue
        case 'mp3': case 'wav': case 'mid': return '#06b6d4'; // Cyan
        case 'zip': case 'rar': case '7z': return '#f59e0b'; // Amber
        case 'rs': case 'py': case 'js': case 'ts': case 'tsx': return '#10b981'; // Emerald
        case 'exe': case 'dll': return '#ef4444'; // Red
        default: return '#94a3b8'; // Slate
    }
};

// Squarified Treemap Algorithm
const squarify = (
    children: DiskUsageNode[],
    x: number,
    y: number,
    width: number,
    height: number,
    depth: number,
    maxDepth: number,
    parentPath: string
): Rect[] => {
    const rects: Rect[] = [];

    // Group small items to reduce rendering load and improve visibility
    let processedChildren = [...children];
    const totalSize = processedChildren.reduce((sum, c) => sum + c.size, 0) || 1;
    const threshold = totalSize * 0.02; // Group items smaller than 2% of the total area

    const smallItems = processedChildren.filter(c => c.size < threshold);
    if (smallItems.length > 1) {
        const largeItems = processedChildren.filter(c => c.size >= threshold);
        const othersSize = smallItems.reduce((sum, item) => sum + item.size, 0);

        // Cap the DISPLAY size of others to at most 10% of total parent size
        const displayOthersSize = Math.min(othersSize, totalSize * 0.1);

        processedChildren = [
            ...largeItems,
            {
                name: `__grouped:${smallItems.length}`,
                size: displayOthersSize,
                actualSize: othersSize,
                kind: 'others',
            } as DiskUsageNode
        ];
    }

    // Re-calculate total size for area distribution (using display sizes)
    const effectiveTotalSize = processedChildren.reduce((sum, c) => sum + c.size, 0) || 1;
    const getArea = (size: number) => (size / effectiveTotalSize) * (width * height);

    const worstAspectRatio = (row: DiskUsageNode[], side: number) => {
        if (row.length === 0) return Infinity;
        const s = row.reduce((sum, c) => sum + getArea(c.size), 0);
        const rMax = Math.max(...row.map(c => getArea(c.size)));
        const rMin = Math.min(...row.map(c => getArea(c.size)));
        return Math.max((side * side * rMax) / (s * s), (s * s) / (side * side * rMin));
    };

    const layoutRow = (row: DiskUsageNode[], side: number, rx: number, ry: number, rw: number, rh: number) => {
        const s = row.reduce((sum, c) => sum + getArea(c.size), 0);
        const thickness = s / side;
        let offset = 0;

        row.forEach(child => {
            const area = getArea(child.size);
            const length = area / thickness;

            // Vertical strip if rw > rh, horizontal strip if rh >= rw
            const cx = rw > rh ? rx : rx + offset;
            const cy = rw > rh ? ry + offset : ry;
            const cw = rw > rh ? thickness : length;
            const ch = rw > rh ? length : thickness;

            const currentPath = parentPath === "/" ? `/${child.name}` : `${parentPath}/${child.name}`;
            rects.push({ x: cx, y: cy, w: cw, h: ch, data: child, depth, path: currentPath });

            // Recursive nesting for directories
            if (depth < maxDepth && child.children && child.children.length > 0 && child.kind === 'directory') {
                const headerHeight = Math.min(ch * 0.04, 10); // Carve out 4% for header
                const padding = 0.4; // Tight padding

                // Carve out header space and add padding
                const innerX = cx + padding;
                const innerY = cy + headerHeight + padding;
                const innerW = cw - (padding * 2);
                const innerH = ch - headerHeight - (padding * 2);

                if (innerW > 0 && innerH > 0) {
                    rects.push(...squarify(
                        child.children,
                        innerX,
                        innerY,
                        innerW,
                        innerH,
                        depth + 1,
                        maxDepth,
                        currentPath
                    ));
                }
            }
            offset += length;
        });

        // Return the remaining space
        return rw > rh
            ? { nx: rx + thickness, ny: ry, nw: rw - thickness, nh: rh }
            : { nx: rx, ny: ry + thickness, nw: rw, nh: rh - thickness };
    };

    const process = (remaining: DiskUsageNode[], row: DiskUsageNode[], side: number, rx: number, ry: number, rw: number, rh: number) => {
        if (remaining.length === 0) {
            if (row.length > 0) layoutRow(row, side, rx, ry, rw, rh);
            return;
        }

        const next = remaining[0];
        if (row.length === 0) {
            process(remaining.slice(1), [next], side, rx, ry, rw, rh);
        } else {
            if (worstAspectRatio(row, side) >= worstAspectRatio([...row, next], side)) {
                process(remaining.slice(1), [...row, next], side, rx, ry, rw, rh);
            } else {
                const { nx, ny, nw, nh } = layoutRow(row, side, rx, ry, rw, rh);
                process(remaining, [], Math.min(nw, nh), nx, ny, nw, nh);
            }
        }
    };

    const sortedChildren = processedChildren.sort((a, b) => b.size - a.size).filter(c => c.size > 0);
    process(sortedChildren, [], Math.min(width, height), x, y, width, height);
    return rects;
};

const StorageTreemap: React.FC<{ data: DiskUsageNode | null }> = ({ data }) => {
    const { t } = useTranslation();
    const isMobile = useIsMobile();
    const [viewStack, setViewStack] = useState<DiskUsageNode[]>([]);
    const [hoveredNode, setHoveredNode] = useState<Rect | null>(null);

    const currentNode = viewStack.length > 0 ? viewStack[viewStack.length - 1] : data;

    const layoutRects = useMemo(() => {
        if (!currentNode || !currentNode.children) return [];

        // Increase depth perception: parent + children + grandchildren (up to 5 levels)
        return squarify(currentNode.children, 0, 0, 100, 100, 0, 5, viewStack.length === 0 ? "/" : "/" + viewStack.map(n => n.name).join("/"));
    }, [currentNode, viewStack]);

    if (!data || !currentNode) {
        return (
            <div className="glass" style={{ height: '400px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-5)' }}>
                <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: 'linear' }} style={{ color: 'var(--accent-primary)' }}>
                    <AlertCircle size={32} />
                </motion.div>
                <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.storageTreemap.loading')}</div>
            </div>
        );
    }

    const handleNavigateIn = (node: DiskUsageNode) => {
        if (node.kind === 'directory' && node.children && node.children.length > 0) {
            setViewStack([...viewStack, node]);
        }
    };

    const handleNavigateOut = () => setViewStack(viewStack.slice(0, -1));

    return (
        /* The panel is chrome and follows the theme; only the canvas below and
           the rectangles on it are pinned dark, for the reason written there.
           Before 2026-09-17 the whole card was pinned, which put a full-width
           black slab in the middle of the light dashboard. */
        <div className="glass" style={{
            padding: 'var(--pad-panel)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-7)',
            minHeight: isMobile ? '500px' : '700px',
            minWidth: 0,
            width: '100%',
            maxWidth: '100%'
        }}>
            <div style={{ display: 'flex', flexDirection: 'column', background: 'var(--bg-inset)', borderRadius: 'var(--radius-1)', border: '1px solid var(--border-color)' }}>
                {([data, ...viewStack]).map((node, i) => {
                    if (!node) return null;
                    const isLast = i === viewStack.length;
                    return (
                        <div
                            key={i}
                            onClick={() => setViewStack(viewStack.slice(0, i))}
                            className="ui-state-row"
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: 'var(--space-3) var(--space-6)',
                                cursor: 'pointer',
                                '--row-base': isLast ? 'var(--surface-hover)' : 'transparent',
                                borderBottom: i < viewStack.length ? '1px solid var(--border-hairline)' : 'none',
                                transition: 'all var(--duration-base)',
                                fontSize: 'var(--text-3)'
                            }}

                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
                                <Folder size={14} style={{ color: 'var(--warning)', opacity: 0.8 }} />
                                <span className="ui-text-ellipsis" style={{
                                    fontWeight: isLast ? 'var(--weight-bold)' : 'var(--weight-normal)',
                                    maxWidth: isMobile ? '180px' : 'none',
}}>{i === 0 ? "/" : node.name}</span>
                            </div>
                            {/* --text-secondary, not --text-muted: the current level's
                                row carries --surface-hover on top of --bg-inset, and
                                muted on those two stacked measures 4.33:1. */}
                            <span style={{ fontFamily: 'monospace', color: 'var(--text-secondary)', fontSize: 'var(--text-2)' }}>({formatBytes(node.size)})</span>
                        </div>
                    );
                })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{t('dashboard.storageTreemap.title')}</h3>
                {viewStack.length > 0 && (
                    <button onClick={handleNavigateOut} style={{ background: 'transparent', border: 'none', color: 'var(--accent-primary)', fontSize: 'var(--text-3)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                        ↑ {t('dashboard.storageTreemap.upOneLevel')}
                    </button>
                )}
            </div>

            {/* isolation: the rect depth z-indexes and the 1000 of the hover tooltip
                below are ordering within this box only; isolating keeps them from
                competing with the app's drawer / overlay layers. */}
            {/* Pinned dark in every theme, like a viewer's stage. The rectangles
                are cushion-shaded - a white highlight and a black shadow baked
                into each fill - so on a light ground the relief inverts and the
                shapes stop reading. `--media-ground` is the same floor the file
                viewers put pixels on. */}
            <div style={{ position: 'relative', isolation: 'isolate', flex: 1, minHeight: isMobile ? '300px' : '500px', background: 'var(--media-ground)', borderRadius: 'var(--radius-1)', overflow: 'hidden', border: '1px solid var(--on-media-border)', boxShadow: 'var(--shadow-ambient)' }}>
                <AnimatePresence mode="wait">
                    <motion.div key={currentNode.name + viewStack.length} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.02 }} transition={{ duration: 0.3, ease: 'easeOut' }} style={{ position: 'absolute', inset: 0 }}>
                        {layoutRects.map((rect, i) => {
                            const isDir = rect.data.kind === 'directory';
                            const isOthers = rect.data.kind === 'others';
                            const baseColor = getFileTypeColor(rect.data.name, isDir, isOthers);

                            // Enhanced WinDirStat-style "Cushion" treemap effect
                            let cushion = isDir
                                ? `linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(0,0,0,0.2) 100%)`
                                : `radial-gradient(circle at 30% 30%, rgba(255,255,255,0.4) 0%, rgba(255,255,255,0.1) 20%, rgba(0,0,0,0.3) 80%, rgba(0,0,0,0.6) 100%)`;

                            if (isOthers) {
                                cushion = `repeating-linear-gradient(45deg, rgba(255,255,255,0.05) 0, rgba(255,255,255,0.05) 2px, transparent 2px, transparent 4px), ${cushion}`;
                            }

                            return (
                                <motion.div
                                    key={`${rect.path}-${i}`}
                                    onMouseEnter={() => setHoveredNode(rect)}
                                    onMouseLeave={() => setHoveredNode(null)}
                                    onClick={(e) => { if (isDir) { e.stopPropagation(); handleNavigateIn(rect.data); } }}
                                    style={{
                                        position: 'absolute',
                                        left: `${rect.x}%`,
                                        top: `${rect.y}%`,
                                        width: `${rect.w}%`,
                                        height: `${rect.h}%`,
                                        backgroundColor: baseColor,
                                        backgroundImage: cushion,
                                        border: isDir ? `1px solid rgba(255,255,255,0.15)` : `1px solid rgba(0,0,0,0.4)`,
                                        cursor: isDir ? 'pointer' : 'default',
                                        overflow: 'hidden',
                                        boxSizing: 'border-box',
                                        boxShadow: isDir
                                            ? `none`
                                            : 'inset 0 1px 1px rgba(255,255,255,0.2), 0 1px 2px rgba(0,0,0,0.6)',
                                        zIndex: 10 + rect.depth,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'stretch',
                                        justifyContent: 'flex-start',
                                        borderRadius: 'var(--radius-1)',
                                        opacity: isDir ? 0.4 + rect.depth * 0.05 : 0.95
                                    }}
                                    whileHover={{
                                        filter: 'brightness(1.1) contrast(1.1)',
                                        zIndex: 100,
                                        outline: '2px solid #fff',
                                        boxShadow: '0 0 30px rgba(255,255,255,0.3)'
                                    }}
                                >
                                    {rect.w > 2 && rect.h > 1 && (
                                        /* The label carries its own ground, the way a caption over a
                                           photograph does. Measured over the ten fills below, with the
                                           cushion gradient and the cell opacity in place: white ink
                                           cleared AA on only two of them (2.16 - 3.75:1 on the rest),
                                           and picking the ink per fill does not rescue it either - the
                                           gradient moves the ground so far ACROSS one label that the
                                           four saturated mid-tones (violet, pink, blue, red) reach
                                           neither 4.5 white nor 4.5 dark. The only thing left is to
                                           flatten the ground.
                                           Stops, not a flat fill: a hard black bar on every rectangle
                                           reads as chrome. The glyphs are 10px inside a ~14px strip, so
                                           the alpha is held past them and only the bottom edge fades -
                                           worst case under a glyph is 6.2:1. */
                                        <div style={{
                                            padding: 'var(--space-1)',
                                            textAlign: 'left',
                                            pointerEvents: 'none',
                                            flexShrink: 0,
                                            background: 'linear-gradient(to bottom, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.45) 70%, rgba(0,0,0,0) 100%)',
                                            /* Kept for directories only: it divides the label from the
                                               child rectangles nested under it, which is a different
                                               job from giving the text a ground. */
                                            borderBottom: isDir ? '1px solid rgba(255,255,255,0.03)' : 'none',
                                            lineHeight: 'var(--leading-none)'
                                        }}>
                                            {/* Still white, and now that is measurable: the scrim above
                                               makes one ink correct on every fill. The shadow stays as
                                               cover for the fading bottom edge. */}
                                            <div className="ui-text-ellipsis" style={{
                                                fontSize: 'var(--text-1)',
                                                fontWeight: isDir ? 'var(--weight-semibold)' : 'var(--weight-bold)',
                                                color: '#fff',
                                                textShadow: '0 1px 1px rgba(0,0,0,0.8)',
}}>
                                                {rect.data.name.startsWith('__grouped:') ? t('dashboard.storageTreemap.groupedItems', { count: Number(rect.data.name.split(':')[1]) || 0 }) : rect.data.name} <span style={{ opacity: 0.6, fontWeight: 'var(--weight-normal)', fontSize: 'var(--text-1)' }}>({formatBytes(rect.data.size)})</span>
                                            </div>
                                        </div>
                                    )}
                                </motion.div>
                            );
                        })}
                    </motion.div>
                </AnimatePresence>

                <AnimatePresence>
                    {hoveredNode && (
                        <motion.div
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: 10 }}
                            style={{
                                position: 'absolute',
                                bottom: '20px',
                                left: '20px',
                                background: 'var(--on-media-plate-strong)',
                                border: '1px solid var(--on-media-border)',
                                borderRadius: 'var(--radius-1)',
                                padding: 'var(--space-5) var(--space-6)',
                                zIndex: 1000,
                                boxShadow: 'var(--shadow-md)',
                                pointerEvents: 'none',
                                minWidth: '280px',
                                maxWidth: '400px'
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                                <div style={{ color: hoveredNode.data.kind === 'directory' ? 'var(--on-media-warning)' : 'var(--on-media-accent)' }}>
                                    {hoveredNode.data.kind === 'directory' ? <Folder size={20} /> : <File size={20} />}
                                </div>
                                <div style={{ overflow: 'hidden' }}>
                                    <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', color: 'var(--on-media-text)' }}>{hoveredNode.data.name}</div>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--on-media-text-muted)', marginTop: 'var(--space-1)' }}>
                                        <b style={{ color: 'var(--on-media-text)' }}>{formatBytes(hoveredNode.data.actualSize || hoveredNode.data.size)}</b> ({t('dashboard.storageTreemap.percentOfCurrent', { percent: Math.round(((hoveredNode.data.actualSize || hoveredNode.data.size) / currentNode.size) * 1000) / 10 })})
                                    </div>
                                </div>
                            </div>
                            <div style={{ marginTop: 'var(--space-4)', padding: 'var(--space-3)', background: 'var(--on-media-scrim)', borderRadius: 'var(--radius-1)', fontSize: 'var(--text-2)', color: 'var(--on-media-text-muted)', wordBreak: 'break-all', fontFamily: 'monospace' }}>
                                {t('dashboard.storageTreemap.path')}: {hoveredNode.path || '/'}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            <div style={{
                fontSize: 'var(--text-2)',
                color: 'var(--text-muted)',
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                justifyContent: 'space-between',
                alignItems: isMobile ? 'stretch' : 'center',
                gap: 'var(--gap-section)',
                padding: '0 var(--space-2)'
            }}>
                <div style={{
                    display: 'flex',
                    flexDirection: isMobile ? 'column' : 'row',
                    gap: isMobile ? 'var(--space-3)' : 'var(--space-6)',
                    alignItems: isMobile ? 'flex-start' : 'center'
                }}>
                    <span style={{ fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.storageTreemap.description')}</span>
                    {!isMobile && <span style={{ width: '4px', height: '4px', borderRadius: '50%', background: 'var(--border-strong)' }} />}
                    <span>{t('dashboard.storageTreemap.totalVisible')}: <b style={{ color: 'var(--text-primary)' }}>{formatBytes(currentNode.size)}</b></span>
                </div>
                <div style={{
                    display: 'flex',
                    gap: 'var(--space-5)',
                    flexWrap: 'wrap',
                    background: 'var(--bg-inset)',
                    padding: 'var(--space-4) var(--space-5)',
                    borderRadius: 'var(--radius-1)',
                    justifyContent: isMobile ? 'flex-start' : 'center'
                }}>
                    {[
                        { label: t('dashboard.storageTreemap.legend.video'), color: '#3b82f6' },
                        { label: t('dashboard.storageTreemap.legend.image'), color: '#ec4899' },
                        { label: t('dashboard.storageTreemap.legend.archive'), color: '#f59e0b' },
                        { label: t('dashboard.storageTreemap.legend.code'), color: '#10b981' },
                        { label: t('dashboard.storageTreemap.legend.folder'), color: 'rgba(30, 41, 59, 1)' }
                    ].map(item => (
                        <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                            <div style={{ width: 10, height: 10, background: item.color, borderRadius: 'var(--radius-1)' }} />
                            <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)' }}>{item.label}</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default StorageTreemap;
