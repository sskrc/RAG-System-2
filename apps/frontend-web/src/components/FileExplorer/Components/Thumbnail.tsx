import React, { useEffect, useRef, useState } from 'react';
import type { Inode } from '../../../types';
import { FileIcon } from './FileIcon';
import { isDicomFile, isEpsFile, isExecutableIconFile, isImageFile, isTorrentFile } from '../../../utils/fileUtils';

interface ThumbnailProps {
    file: Inode;
    size?: number | string;
}

const SMART_THUMBNAIL_ROOT_MARGIN = '10% 0px';

export const Thumbnail: React.FC<ThumbnailProps> = ({ file, size = 100 }) => {
    const [error, setError] = useState(false);
    const [shouldLoad, setShouldLoad] = useState(false);
    const [usingPreviewFallback, setUsingPreviewFallback] = useState(false);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const iconSize = typeof size === 'number' ? Math.floor(size * 0.4) : 40;

    const isPhysicalStorage = file.storage_mode === 'FileSystem';
    // Version by inode mtime so a listing refresh after an in-place file change
    // (e.g. EXIF rotation) swaps the src and re-fetches the regenerated thumbnail.
    const thumbnailVersion = file.mtime ? `?v=${encodeURIComponent(String(file.mtime))}` : '';
    const thumbnailSrc = file.thumbnail_url || (file.file_uuid ? `/api/fs/files/${file.file_uuid}/thumbnail${thumbnailVersion}` : '');
    const previewFallbackSrc = isImageFile(file.name) && file.preview_url && file.preview_url !== thumbnailSrc
        ? file.preview_url
        : '';
    const activeSrc = usingPreviewFallback && previewFallbackSrc ? previewFallbackSrc : thumbnailSrc;
    const thumbnailDisabled = !thumbnailSrc
        || (!file.thumbnail_url && (!file.file_uuid || isPhysicalStorage || file.file_uuid === 'null' || file.file_uuid === 'undefined'))
        || isDicomFile(file.name)
        || isEpsFile(file.name)
        || isTorrentFile(file.name);

    useEffect(() => {
        setError(false);
        setShouldLoad(false);
        setUsingPreviewFallback(false);
        const node = imgRef.current;
        if (!node || thumbnailDisabled) return undefined;
        if (typeof IntersectionObserver === 'undefined') {
            setShouldLoad(true);
            return undefined;
        }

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
    }, [thumbnailDisabled, thumbnailSrc, previewFallbackSrc]);

    if (error || thumbnailDisabled) {
        return (
            <div className={isExecutableIconFile(file.name) ? undefined : 'thumbnail-fallback'}>
                <FileIcon file={file} size={iconSize} />
            </div>
        );
    }

    return (
        <img
            ref={imgRef}
            src={shouldLoad ? activeSrc : undefined}
            alt=""
            className="thumbnail-image"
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
