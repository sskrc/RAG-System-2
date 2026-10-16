import React, { useEffect, useRef, useState } from 'react';
import type { Inode } from '../../../types';
import { FileIcon } from './FileIcon';
import { hasServerThumbnail, isImageFile } from '../../../utils/fileUtils';
import { api } from '../../../lib/api';
import { useThumbnailNonce } from '../../../hooks/useThumbnailNonce';

interface ThumbnailProps {
    file: Inode;
    size?: number | string;
    /**
     * Glyph size for the no-thumbnail fallback. The 40%-of-`size` default is
     * calibrated for the grid's ~100px tiles and collapses to a few pixels at
     * list scale, where the fallback instead has to match the plain FileIcon
     * in the neighbouring rows.
     */
    fallbackIconSize?: number;
}

const SMART_THUMBNAIL_ROOT_MARGIN = '10% 0px';

const ThumbnailInner: React.FC<ThumbnailProps> = ({ file, size = 100, fallbackIconSize }) => {
    const [error, setError] = useState(false);
    const [shouldLoad, setShouldLoad] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [usingPreviewFallback, setUsingPreviewFallback] = useState(false);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const iconSize = fallbackIconSize ?? (typeof size === 'number' ? Math.floor(size * 0.4) : 40);

    // Version by the content version (and the mtime) so a listing refresh
    // after an in-place change — an EXIF rotation keeps the mtime — swaps
    // the src and re-fetches the regenerated thumbnail.
    const versionKey = [file.content_version, file.mtime].filter((part) => part !== undefined && part !== '').join('-');
    const thumbnailVersion = versionKey ? `?v=${encodeURIComponent(versionKey)}` : '';
    // ...and by the nonce, for the case the mtime cannot cover: the thumbnail
    // arriving after the file did. Generation belongs to the upload pipeline,
    // so a just-uploaded file 404s here until the worker is done and says so.
    const refreshNonce = useThumbnailNonce(file.id);
    const thumbnailNonce = refreshNonce ? `${thumbnailVersion ? '&' : '?'}d=${refreshNonce}` : '';
    const thumbnailSrc = file.thumbnail_url || (file.file_uuid ? api.fs(`files/${file.file_uuid}/thumbnail${thumbnailVersion}${thumbnailNonce}`) : '');
    const previewFallbackSrc = isImageFile(file.name) && file.preview_url && file.preview_url !== thumbnailSrc
        ? file.preview_url
        : '';
    const activeSrc = usingPreviewFallback && previewFallbackSrc ? previewFallbackSrc : thumbnailSrc;
    // A folder, or a kind the server makes no thumbnail for, is not asked for
    // one at all: the API would answer 415 and the browser would log the
    // failure every time the row is drawn (dev-live-check-findings-2026-10-14.md).
    // That table also covers DICOM, EPS and torrents, which used to be listed here.
    const thumbnailDisabled = !thumbnailSrc
        || (!file.thumbnail_url && !file.file_uuid)
        || (!file.thumbnail_url && (file.kind === 'Directory' || !hasServerThumbnail(file.name)));

    // Reset during render, not in an effect. Doing it in the effect below left
    // the thumbnail permanently blank whenever the previously shown file had
    // errored: `error` unmounts the <img>, so by the time the effect ran there
    // was no node to observe, it bailed out early, and clearing `error` in that
    // same pass mounted the <img> without re-running the effect - no observer,
    // so `shouldLoad` never flipped and no src was ever set. Switching files in
    // the details sidebar (one long-lived Thumbnail, no key to remount it) hit
    // this every time, e.g. after selecting a book, whose format has no
    // server-side thumbnail.
    const [loadedFor, setLoadedFor] = useState(thumbnailSrc);
    if (loadedFor !== thumbnailSrc) {
        setLoadedFor(thumbnailSrc);
        setError(false);
        setShouldLoad(false);
        setLoaded(false);
        setUsingPreviewFallback(false);
    }

    // Without IntersectionObserver there is nothing to wait for, so the src is
    // set on the first render instead of by an effect - which would only be a
    // setState that cascades an extra render for every thumbnail on screen.
    const lazyLoads = typeof IntersectionObserver !== 'undefined';

    useEffect(() => {
        const node = imgRef.current;
        if (!node || thumbnailDisabled || !lazyLoads) return undefined;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) {
                    setShouldLoad(true);
                    observer.disconnect();
                }
            },
            { root: null, rootMargin: SMART_THUMBNAIL_ROOT_MARGIN, threshold: 0 },
        );
        observer.observe(node);
        return () => observer.disconnect();
        // `error` is in here so the observer attaches to the <img> that mounts
        // when a retry clears the error state.
    }, [thumbnailDisabled, thumbnailSrc, previewFallbackSrc, error, lazyLoads]);

    if (error || thumbnailDisabled) {
        return (
            <div className="thumbnail-fallback">
                <FileIcon file={file} size={iconSize} />
            </div>
        );
    }

    return (
        <img
            ref={imgRef}
            src={shouldLoad || !lazyLoads ? activeSrc : undefined}
            alt=""
            // `is-loaded` gates the paint: until the image actually has pixels
            // the element keeps its box (so nothing reflows) but shows nothing.
            // Lazy loading means every thumbnail starts out with no src at all,
            // and the browser paints its own placeholder frame for that.
            className={loaded ? 'thumbnail-image is-loaded' : 'thumbnail-image'}
            onLoad={() => setLoaded(true)}
            onError={() => {
                if (!usingPreviewFallback && previewFallbackSrc) {
                    setUsingPreviewFallback(true);
                    return;
                }
                setError(true);
            }}
        />
    );
};

// Memoized: one per row/tile, and the parent lists re-render on every
// selection or focus change.
export const Thumbnail = React.memo(ThumbnailInner);
Thumbnail.displayName = 'Thumbnail';

export default Thumbnail;
