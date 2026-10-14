import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Layers, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { NARROW_BREAKPOINT, useElementSize, usePanelOpen } from '../Common/useElementWidth';
import { useStagePanZoom } from '../../../../hooks/useStagePanZoom';
import styles from './LayeredImageShell.module.css';

// The frame the layered-image viewers (PSD, XCF) share: the composite on a
// stage the reader can drag and pinch, a pill of zoom controls floating on it,
// and the layer panel beside it.
//
// The two viewers had written this out separately and identically, mouse-only
// and with the panel always docked at 300px - on a 390px phone that left the
// picture 88px. Here the panel folds away on a narrow viewer and opens from
// the pill; it shares the space with the stage instead of covering it,
// because switching layers is only useful while the picture stays in view
// (mobile-viewer-ui-2026-10-05.md).

interface LayeredImageShellProps {
    filename: string;
    /** The viewer draws the composite into this canvas. */
    canvasRef: React.RefObject<HTMLCanvasElement | null>;
    /** The document's pixel size, once parsed. */
    imageSize: { width: number; height: number } | null;
    /** Controls at the trailing end of the panel's header (PSD's PSDTool switch). */
    headerExtra?: React.ReactNode;
    /** The layer tree. */
    children: React.ReactNode;
    onSavePng: () => void;
}

const LayeredImageShell: React.FC<LayeredImageShellProps> = ({ filename, canvasRef, imageSize, headerExtra, children, onSavePng }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const size = useElementSize(rootRef);
    const narrow = size.width > 0 && size.width < NARROW_BREAKPOINT;
    // A phone held upright: the panel goes under the picture rather than beside it.
    const stacked = narrow && size.height > size.width;
    const panel = usePanelOpen(narrow, false);
    const { stageRef, contentRef, fit, zoomBy, actualSize } = useStagePanZoom({ contentSize: imageSize });

    const panelClass = stacked
        ? 'vw-panel vw-panel--stack vw-panel--sheet'
        : 'vw-panel vw-panel--wide vw-panel--stack';

    return (
        // The composite sits on the fixed media ground with the alpha checker
        // behind it: a layered image is judged against a constant, so the
        // stage and the controls floating on it stay put while the layer
        // panel beside them follows the theme. `.vw-stage--grab` owns the
        // grab/grabbing cursor, which is why no `cursor` is passed in - an
        // inline one would beat the class's own `:active` rule.
        // `no-preview-swipe`: a finger on the stage moves the picture; it is
        // not the overlay's swipe to the next file.
        <div ref={rootRef} className={stacked ? 'vw-shell' : 'vw-shell vw-shell--row'}>
            <div ref={stageRef} className="vw-stage vw-stage--checker vw-stage--grab vw-stage--gesture no-preview-swipe">
                <div ref={contentRef} className="vw-stage-content">
                    <canvas ref={canvasRef} className={styles.compositeCanvas} />
                </div>

                <div className={`vw-plate vw-plate--bottom ${styles.zoomPill}`}>
                    <button type="button" onClick={() => zoomBy(1.2)} className="vw-media-btn" title={t('preview.zoomIn')} aria-label={t('preview.zoomIn')}>
                        <ZoomIn size={18} />
                    </button>
                    <button type="button" onClick={() => zoomBy(1 / 1.2)} className="vw-media-btn" title={t('preview.zoomOut')} aria-label={t('preview.zoomOut')}>
                        <ZoomOut size={18} />
                    </button>
                    <button type="button" onClick={() => fit()} className="vw-media-btn" title={t('preview.fitToScreen')} aria-label={t('preview.fitToScreen')}>
                        <Maximize2 size={16} />
                    </button>
                    <button type="button" onClick={actualSize} className="vw-media-btn">1:1</button>
                    {narrow ? (
                        <button
                            type="button"
                            onClick={panel.toggle}
                            className={`vw-media-btn${panel.open ? ' is-active' : ''}`}
                            title={t('preview.layers')}
                            aria-label={t('preview.layers')}
                            aria-pressed={panel.open}
                        >
                            <Layers size={18} />
                        </button>
                    ) : (
                        // The overlay's header names the file too; on a narrow
                        // viewer the pill has no room to repeat it.
                        <span
                            className={`vw-plate-dim ${styles.pillFilename}`}
                        >
                            {filename}
                        </span>
                    )}
                </div>
            </div>

            {/* The panel sits BESIDE the pixels rather than on them, so it is
                app chrome and follows the theme - which is the whole reason the
                stage next to it does not. A three-band column (header,
                scrolling tree, footer) whose middle band scrolls. */}
            {panel.open && (
                <div className={`${panelClass} ${styles.layerPanel}`}>
                    <div className={`vw-bar ${styles.panelHeader}`}>
                        <div className={styles.panelHeading}>
                            <Layers size={18} className={styles.layersIcon} />
                            <span className={styles.layersTitle}>{t('preview.layers')}</span>
                        </div>
                        <div className={styles.headerActions}>
                            {headerExtra}
                            {narrow && (
                                <button type="button" className="ui-icon-button" onClick={panel.close} title={t('common.close')} aria-label={t('common.close')}>
                                    <X size={16} />
                                </button>
                            )}
                        </div>
                    </div>

                    <div className={`vw-scroll ${styles.layerTree}`}>
                        {children}
                    </div>

                    <div className="vw-panel-footer">
                        <button type="button" onClick={onSavePng} className="ui-primary-action ui-primary-action-block">
                            <Download size={18} />
                            {t('preview.saveAsPng')}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default LayeredImageShell;
