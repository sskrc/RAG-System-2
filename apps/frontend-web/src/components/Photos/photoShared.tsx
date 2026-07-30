import React, { useEffect, useRef, useState } from 'react';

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

export const assetThumbnailUrl = (asset: Pick<PhotoAsset, 'file_uuid' | 'thumbnail_url' | 'preview_url'>) => {
  if (asset.thumbnail_url) return asset.thumbnail_url;
  if (asset.file_uuid) return `/api/fs/files/${asset.file_uuid}/thumbnail`;
  if (asset.preview_url) return asset.preview_url;
  return '';
};

export const galleryThumbnailUrl = (asset: PhotoAsset) => assetThumbnailUrl(asset);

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
  const [shouldLoad, setShouldLoad] = useState(false);
  const [failed, setFailed] = useState(false);
  const [usingFallbackSrc, setUsingFallbackSrc] = useState(false);
  const activeSrc = usingFallbackSrc && fallbackSrc ? fallbackSrc : src;

  useEffect(() => {
    setShouldLoad(false);
    setFailed(false);
    setUsingFallbackSrc(false);
    const node = imgRef.current;
    if (!node || !src) return undefined;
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
