import React, { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { Folder, File, AlertCircle } from 'lucide-react';
import { useIsMobile } from '@rag-system/ui-kit/hooks/useIsMobile';
import styles from './StorageTreemap.module.css';
import type { UsageNode } from '../../types/api.generated';

/**
 * A node of `/system/disk-usage` (api.generated.ts), or the "others" tile
 * the map makes of the small ones (`actualSize`: their total).
 */
type DiskUsageNode = Omit<UsageNode, 'children'> & {
    children?: DiskUsageNode[];
    actualSize?: number;
};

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
    // The small items folded into one cell carry a marker name, not a name to show.
    const nodeLabel = (name: string) => name.startsWith('__grouped:')
        ? t('dashboard.storageTreemap.groupedItems', { count: Number(name.split(':')[1]) || 0 })
        : name;
    // ...and no path of its own: the items are in the folder above it.
    const nodePath = (rect: Rect) => (rect.data.name.startsWith('__grouped:')
        ? rect.path.slice(0, rect.path.lastIndexOf('/'))
        : rect.path) || '/';

    const currentNode = viewStack.length > 0 ? viewStack[viewStack.length - 1] : data;

    const layoutRects = useMemo(() => {
        if (!currentNode || !currentNode.children) return [];

        // Increase depth perception: parent + children + grandchildren (up to 5 levels)
        return squarify(currentNode.children, 0, 0, 100, 100, 0, 5, viewStack.length === 0 ? "/" : "/" + viewStack.map(n => n.name).join("/"));
    }, [currentNode, viewStack]);

    if (!data || !currentNode) {
        return (
            <div className={`glass ${styles.loadingPanel}`}>
                <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: 'linear' }} className={styles.loadingSpinner}>
                    <AlertCircle size={32} />
                </motion.div>
                <div className={styles.loadingText}>{t('dashboard.storageTreemap.loading')}</div>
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
        <div className={`glass treemap-card ${styles.panel}`}>
            <div className={styles.breadcrumbList}>
                {([data, ...viewStack]).map((node, i) => {
                    if (!node) return null;
                    const isLast = i === viewStack.length;
                    return (
                        <button
                            type="button"
                            key={i}
                            onClick={() => setViewStack(viewStack.slice(0, i))}
                            aria-current={isLast ? 'location' : undefined}
                            className={`ui-plain-button ui-state-row ${styles.crumbRow} ${isLast ? styles.crumbRowCurrent : styles.crumbRowAncestor} ${(i < viewStack.length) ? styles.crumbRowHasNext : styles.crumbRowLast}`}
                        >
                            <span className={styles.crumbTitle}>
                                <Folder size={14} className={styles.crumbIcon} />
                                <span className={`ui-text-ellipsis treemap-crumb ${isLast ? styles.crumbNameCurrent : styles.crumbNameAncestor}`}>{i === 0 ? "/" : node.name}</span>
                            </span>
                            {/* --text-secondary, not --text-muted: the current level's
                                row carries --surface-hover on top of --bg-inset, and
                                muted on those two stacked measures 4.33:1. */}
                            <span className={styles.crumbSize}>({formatBytes(node.size)})</span>
                        </button>
                    );
                })}
            </div>

            <div className={styles.header}>
                <h3 className={styles.title}>{t('dashboard.storageTreemap.title')}</h3>
                {viewStack.length > 0 && (
                    <button onClick={handleNavigateOut} className={styles.upButton}>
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
            <div className={`treemap-canvas ${styles.canvas}`}>
                <AnimatePresence mode="wait">
                    <motion.div key={currentNode.name + viewStack.length} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 1.02 }} transition={{ duration: 0.3, ease: 'easeOut' }} className={styles.rectLayer}>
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

                            const label = nodeLabel(rect.data.name);
                            const cellStyle = {
                                left: `${rect.x}%`,
                                top: `${rect.y}%`,
                                width: `${rect.w}%`,
                                height: `${rect.h}%`,
                                backgroundColor: baseColor,
                                backgroundImage: cushion,
                                zIndex: 10 + rect.depth,
                                opacity: isDir ? 0.4 + rect.depth * 0.05 : 0.95,
                            };
                            const lifted = {
                                filter: 'brightness(1.1) contrast(1.1)',
                                zIndex: 100,
                                outline: '2px solid #fff',
                                boxShadow: '0 0 30px rgba(255,255,255,0.3)'
                            };
                            const caption = (
                                <>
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
                                        <span className={`${styles.rectCaption} ${isDir ? styles.rectCaptionDirectory : styles.rectCaptionFile}`}>
                                            {/* Still white, and now that is measurable: the scrim above
                                               makes one ink correct on every fill. The shadow stays as
                                               cover for the fading bottom edge. */}
                                            <span className={`ui-text-ellipsis ${styles.rectName} ${isDir ? styles.rectNameDirectory : styles.rectNameFile}`}>
                                                {label} <span className={styles.rectSize}>({formatBytes(rect.data.size)})</span>
                                            </span>
                                        </span>
                                    )}
                                </>
                            );
                            // A folder opens on a click, so it is a button - reached by
                            // Tab, lifted and described on focus as it is on hover. A
                            // file does nothing and stays a picture.
                            return isDir ? (
                                <motion.button
                                    type="button"
                                    key={`${rect.path}-${i}`}
                                    aria-label={`${label} (${formatBytes(rect.data.size)})`}
                                    onMouseEnter={() => setHoveredNode(rect)}
                                    onMouseLeave={() => setHoveredNode(null)}
                                    onFocus={() => setHoveredNode(rect)}
                                    onBlur={() => setHoveredNode(null)}
                                    onClick={(e) => { e.stopPropagation(); handleNavigateIn(rect.data); }}
                                    className={`ui-plain-button ${styles.rect} ${styles.rectDirectory}`}
                                    style={cellStyle}
                                    whileHover={lifted}
                                    whileFocus={lifted}
                                >
                                    {caption}
                                </motion.button>
                            ) : (
                                <motion.div
                                    key={`${rect.path}-${i}`}
                                    onMouseEnter={() => setHoveredNode(rect)}
                                    onMouseLeave={() => setHoveredNode(null)}
                                    className={`${styles.rect} ${styles.rectFile}`}
                                    style={cellStyle}
                                    whileHover={lifted}
                                >
                                    {caption}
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
                            className={styles.tooltip}
                        >
                            <div className={styles.tooltipHeader}>
                                <div className={`${(hoveredNode.data.kind === 'directory') ? styles.tooltipIconDirectory : styles.tooltipIconFile}`}>
                                    {hoveredNode.data.kind === 'directory' ? <Folder size={20} /> : <File size={20} />}
                                </div>
                                <div className={styles.tooltipBody}>
                                    <div className={`ui-text-ellipsis ${styles.tooltipName}`}>{nodeLabel(hoveredNode.data.name)}</div>
                                    <div className={styles.tooltipStats}>
                                        <b className={styles.tooltipBytes}>{formatBytes(hoveredNode.data.actualSize || hoveredNode.data.size)}</b> ({t('dashboard.storageTreemap.percentOfCurrent', { percent: Math.round(((hoveredNode.data.actualSize || hoveredNode.data.size) / currentNode.size) * 1000) / 10 })})
                                    </div>
                                </div>
                            </div>
                            <div className={styles.tooltipPath}>
                                {t('dashboard.storageTreemap.path')}: {nodePath(hoveredNode)}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>

            <div className={`treemap-legend ${styles.footer}`}>
                <div className={`treemap-legend-row ${styles.summaryRow}`}>
                    <span className={styles.summaryDescription}>{t('dashboard.storageTreemap.description')}</span>
                    {!isMobile && <span className={styles.summarySeparator} />}
                    <span>{t('dashboard.storageTreemap.totalVisible')}: <b className={styles.totalSize}>{formatBytes(currentNode.size)}</b></span>
                </div>
                <div className={`treemap-legend-note ${styles.colorLegend}`}>
                    {[
                        { label: t('dashboard.storageTreemap.legend.video'), color: '#3b82f6' },
                        { label: t('dashboard.storageTreemap.legend.image'), color: '#ec4899' },
                        { label: t('dashboard.storageTreemap.legend.archive'), color: '#f59e0b' },
                        { label: t('dashboard.storageTreemap.legend.code'), color: '#10b981' },
                        { label: t('dashboard.storageTreemap.legend.folder'), color: 'rgba(30, 41, 59, 1)' }
                    ].map(item => (
                        <div key={item.label} className={styles.legendItem}>
                            <div className={styles.legendSwatch} style={{ background: item.color }} />
                            <span className={styles.legendLabel}>{item.label}</span>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default StorageTreemap;
