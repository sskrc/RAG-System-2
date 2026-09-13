import React, { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';

export interface PhotoAsset {
  id: number;
  file_uuid: string;
  ino: number;
  virtual_path: string;
  filename: string;
  media_type: 'image' | 'video' | string;
  mime?: string | null;
  extension: string;
  size: number;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  captured_at?: string | null;
  modified_at?: number | null;
  gps_lat?: number | null;
  gps_lon?: number | null;
  place_label?: string | null;
  full_address?: string | null;
  postal_code?: string | null;
  camera_make?: string | null;
  camera_model?: string | null;
  lens_model?: string | null;
  has_faces?: boolean;
  face_count?: number;
  photo_index_status?: string;
  last_error?: string | null;
  derivative_status?: string;
  derivative_error?: string | null;
  derivative_updated_at?: number | null;
  thumbnail_url?: string;
  content_url?: string;
  preview_url?: string;
  high_quality_url?: string | null;
  share_path?: string;
}

type ErrorLike = {
  response?: {
    data?: unknown;
  };
  message?: unknown;
};

export const readError = (e: unknown, fallback: string) => {
  const error = e as ErrorLike;
  const data = error?.response?.data;
  if (typeof data === 'string') return data;
  if (typeof data === 'object' && data !== null) {
    const body = data as { error?: unknown; detail?: unknown };
    if (typeof body.error === 'string') return body.error;
    if (typeof body.detail === 'string') return body.detail;
  }
  return typeof error?.message === 'string' ? error.message : fallback;
};

const SMART_THUMBNAIL_ROOT_MARGIN = '10% 0px';
const hasIntersectionObserver = () => typeof IntersectionObserver !== 'undefined';

export const assetThumbnailUrl = (asset: Pick<PhotoAsset, 'file_uuid' | 'thumbnail_url' | 'preview_url'>) => {
  if (asset.thumbnail_url) return asset.thumbnail_url;
  if (asset.file_uuid) return api.fs(`files/${asset.file_uuid}/thumbnail`);
  if (asset.preview_url) return asset.preview_url;
  return '';
};

export const galleryThumbnailUrl = (asset: PhotoAsset) => assetThumbnailUrl(asset);

const formatVideoDuration = (durationMs?: number | null) => {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '--:--';
  }

  const totalSeconds = Math.floor(durationMs / 1000);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

export const VideoDurationBadge: React.FC<{
  mediaType?: string | null;
  durationMs?: number | null;
  label?: string;
}> = ({ mediaType, durationMs, label = 'Video' }) => {
  if (mediaType?.toLowerCase() !== 'video') return null;
  const duration = formatVideoDuration(durationMs);

  return (
    <span
      title={`${label} · ${duration}`}
      aria-label={`${label} · ${duration}`}
      style={{
        position: 'absolute',
        right: 6,
        bottom: 6,
        zIndex: 2,
        maxWidth: 'calc(100% - 12px)',
        padding: '3px 6px',
        borderRadius: '4px',
        background: 'rgba(0, 0, 0, 0.78)',
        border: '1px solid var(--border-strong)',
        boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
        color: '#fff',
        fontSize: '11px',
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'clip',
        pointerEvents: 'none',
      }}
    >
      {duration}
    </span>
  );
};

export const SmartThumbnailImage: React.FC<{
  src: string;
  fallbackSrc?: string | null;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  fallback?: React.ReactNode;
  onLoad?: React.ReactEventHandler<HTMLImageElement>;
  onError?: React.ReactEventHandler<HTMLImageElement>;
}> = ({ src, fallbackSrc, alt = '', className, style, fallback = null, onLoad, onError }) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  // Without IntersectionObserver there is nothing to wait for, so load right away.
  const [shouldLoad, setShouldLoad] = useState(() => !hasIntersectionObserver());
  const [failed, setFailed] = useState(false);
  const [usingFallbackSrc, setUsingFallbackSrc] = useState(false);
  // Reset the lazy-load, failure and fallback state whenever the source pair changes,
  // so a new image gets a fresh load attempt. Done during render by comparing against
  // the previous props instead of in an effect, so the reset lands before the new src
  // is committed (no stale <img src> flash, no extra committed render).
  const [prevSrc, setPrevSrc] = useState(src);
  const [prevFallbackSrc, setPrevFallbackSrc] = useState(fallbackSrc);
  if (prevSrc !== src || prevFallbackSrc !== fallbackSrc) {
    setPrevSrc(src);
    setPrevFallbackSrc(fallbackSrc);
    setShouldLoad(!hasIntersectionObserver());
    setFailed(false);
    setUsingFallbackSrc(false);
  }
  const activeSrc = usingFallbackSrc && fallbackSrc ? fallbackSrc : src;

  // Re-arm the observer on every source change (fallbackSrc included), because the
  // render-time reset above has put shouldLoad back to false.
  useEffect(() => {
    const node = imgRef.current;
    if (!node || !src || !hasIntersectionObserver()) return undefined;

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
  }, [src, fallbackSrc]);

  if (!src) return <>{fallback}</>;
  if (failed) return <>{fallback}</>;

  return (
    <img
      ref={imgRef}
      src={shouldLoad ? activeSrc : undefined}
      alt={alt}
      className={className}
      onLoad={onLoad}
      onError={(event) => {
        if (!usingFallbackSrc && fallbackSrc && fallbackSrc !== src) {
          setUsingFallbackSrc(true);
          return;
        }
        setFailed(true);
        onError?.(event);
      }}
      style={style}
    />
  );
};
