import React, { useEffect, useRef, useState } from 'react';

/**
 * The two thumbnail components the photo views share. Split from
 * `photoShared.ts` (types and URL helpers) so that file exports no
 * components and this one exports nothing else
 * (react-refresh/only-export-components).
 */

const SMART_THUMBNAIL_ROOT_MARGIN = '10% 0px';
const hasIntersectionObserver = () => typeof IntersectionObserver !== 'undefined';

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
        padding: 'var(--space-1) var(--space-3)',
        borderRadius: 'var(--radius-1)',
        // Sits on the user's own frame, so the whole plate is `--on-media-*`:
        // `--border-strong` inverts to a dark hairline that a near-black badge
        // swallows, and `--text-primary` to near-black text on it.
        // `--on-media-scrim` rather than `--on-media-plate` (0.5) because this
        // plate is only as tall as the label and has to carry it over a bright
        // frame; the scrim is the value that exists for keeping glyphs legible.
        background: 'var(--on-media-scrim)',
        border: '1px solid var(--on-media-border)',
        boxShadow: 'var(--shadow-sm)',
        color: 'var(--on-media-text)',
        fontSize: 'var(--text-2)',
        fontWeight: 'var(--weight-bold)',
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 'var(--leading-tight)',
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
