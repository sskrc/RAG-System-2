import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Maximize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { ChatPortal } from '../chatLayer';
import { useChatModalLayer } from './modalLayer';
import { useStagePanZoom } from '../../hooks/useStagePanZoom';
import { controls } from '../chatControls';
import styles from './MediaLightbox.module.css';
import './MediaLightbox.skin.css';

/**
 * A diagram or a picture laid over the whole screen, to be pinched, dragged and zoomed: what a chart or a plot
 * in an answer is shrunk to fit a phone's column cannot be read in place.
 *
 * It is drawn on the chat's layer (`ChatPortal`), in the band above the page's own dialogs, and owns the keyboard
 * while it is open (`useChatModalLayer`): Escape closes it, no key goes on to the page, what is behind it is inert, and
 * focus goes to its close button and comes back to where it was. That is all it asks of anyone.
 */

/**
 * What it shows. **An `svg`'s `markup` is put into the page as it is** (`dangerouslySetInnerHTML`): this part does not clean it. A caller
 * hands over markup that is already safe to draw (the Markdown's, which `utils/svgSanitize.ts` has been through; a chart drawn under mermaid's
 * `securityLevel: 'strict'`), never a string it has not made safe. An image is a `src` the browser loads and draws.
 */
export type LightboxMedia =
    | { kind: 'svg'; markup: string; label: string }
    | { kind: 'image'; src: string; label: string };

/** Vector content stays sharp at any scale, so fitting may enlarge it. */
const SVG_MAX_FIT_ZOOM = 4;
const FALLBACK_SVG_SIZE = { width: 800, height: 600 };

/** The longest side a diagram may say it is: past it the number is a mistake (or an attack on the page's layout), not a size. */
const MAX_SVG_SIDE = 20_000;
const isSide = (value: number) => Number.isFinite(value) && value > 0 && value <= MAX_SVG_SIDE;

/** The SVG's own size: its viewBox, or its width/height attributes; each a finite number of a sane size, else the next, else a default. */
const svgSize = (markup: string) => {
    const viewBox = /\bviewBox\s*=\s*"([^"]+)"/i.exec(markup)?.[1].trim().split(/[\s,]+/).map(Number);
    if (viewBox && viewBox.length === 4 && isSide(viewBox[2]) && isSide(viewBox[3])) {
        return { width: viewBox[2], height: viewBox[3] };
    }
    const width = Number(/\bwidth\s*=\s*"([\d.]+)(?:px)?"/i.exec(markup)?.[1]);
    const height = Number(/\bheight\s*=\s*"([\d.]+)(?:px)?"/i.exec(markup)?.[1]);
    return isSide(width) && isSide(height) ? { width, height } : FALLBACK_SVG_SIZE;
};

interface MediaLightboxProps {
    media: LightboxMedia;
    onClose: () => void;
}

/** Where focus goes when the lightbox opens: its close button, which is what a keyboard reader wants at hand. */
const closeButton = (dialog: HTMLElement) => dialog.querySelector<HTMLElement>('[data-chat-initial-focus]');

const MediaLightbox: React.FC<MediaLightboxProps> = ({ media, onClose }) => {
    const { t } = useTranslation();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose, { initialFocus: closeButton });
    const vectorSize = useMemo(() => (media.kind === 'svg' ? svgSize(media.markup) : null), [media]);
    const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);
    // A picture that cannot be loaded says so, where it would have been: the reader is not left with an empty screen and a label.
    const [broken, setBroken] = useState(false);
    const contentSize = vectorSize ?? imageSize;
    const { stageRef, contentRef, fit, zoomBy } = useStagePanZoom({
        contentSize,
        maxFitZoom: media.kind === 'svg' ? SVG_MAX_FIT_ZOOM : 1,
    });

    return (
        <ChatPortal>
            <div ref={layerRef} onKeyDown={onKeyDown} className={styles.lightbox} role="dialog" aria-modal="true" aria-label={media.label}>
                <div ref={stageRef} className={styles.stage}>
                    <div ref={contentRef} className={styles.content}>
                        {media.kind === 'svg' ? (
                            // The same markup the chat already shows: the chart was drawn under mermaid's `securityLevel: 'strict'`.
                            <div
                                className="chat-lightbox-svg"
                                style={{ width: `${vectorSize?.width}px`, height: `${vectorSize?.height}px` }}
                                dangerouslySetInnerHTML={{ __html: media.markup }}
                            />
                        ) : broken ? (
                            <p className={styles.broken} role="status">{t('chat.ui.media.loadFailed')}</p>
                        ) : (
                            <img
                                onError={() => setBroken(true)}
                                src={media.src}
                                alt={media.label}
                                draggable={false}
                                className={styles.image}
                                onLoad={(event) => {
                                    const { naturalWidth, naturalHeight } = event.currentTarget;
                                    if (naturalWidth > 0 && naturalHeight > 0) setImageSize({ width: naturalWidth, height: naturalHeight });
                                }}
                            />
                        )}
                    </div>
                </div>
                <div className={styles.bar}>
                    <button type="button" className={controls.iconButton} onClick={() => zoomBy(1 / 1.25)} title={t('chat.ui.media.zoomOut')} aria-label={t('chat.ui.media.zoomOut')}>
                        <ZoomOut size={18} />
                    </button>
                    <button type="button" className={controls.iconButton} onClick={() => zoomBy(1.25)} title={t('chat.ui.media.zoomIn')} aria-label={t('chat.ui.media.zoomIn')}>
                        <ZoomIn size={18} />
                    </button>
                    <button type="button" className={controls.iconButton} onClick={() => fit()} title={t('chat.ui.media.fitToScreen')} aria-label={t('chat.ui.media.fitToScreen')}>
                        <Maximize2 size={16} />
                    </button>
                    {media.kind === 'image' && (
                        <a className={controls.iconButton} href={media.src} target="_blank" rel="noreferrer" title={t('chat.ui.media.openInNewTab')} aria-label={t('chat.ui.media.openInNewTab')}>
                            <ExternalLink size={16} />
                        </a>
                    )}
                    <button data-chat-initial-focus="" type="button" className={controls.iconButton} onClick={onClose} title={t('chat.ui.common.close')} aria-label={t('chat.ui.common.close')}>
                        <X size={18} />
                    </button>
                </div>
            </div>
        </ChatPortal>
    );
};

export default MediaLightbox;
