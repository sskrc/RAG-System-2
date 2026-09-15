import React, { useState } from 'react';
import { User } from 'lucide-react';
import { faceThumbnailUrlById } from './photoGallery';
import { SmartThumbnailImage } from './PhotoThumbnails';

/** A detected face, cropped to its bounding box, with an initials fallback. */
const FaceThumbnailAvatar: React.FC<{
  faceId?: number | null;
  label: string;
  size?: number | string;
  apiBasePath: string;
  eager?: boolean;
}> = ({ faceId, label, size = 42, apiBasePath, eager = false }) => {
  const [failed, setFailed] = useState(false);
  const cssSize = typeof size === 'number' ? `${size}px` : size;
  const fallbackIconSize = typeof size === 'number' ? Math.max(16, Math.round(size * 0.43)) : 24;
  // Reset the failure flag whenever the face (or the API origin it is fetched from)
  // changes, so a new face gets a fresh load attempt. Done during render by comparing
  // against the previous key instead of in an effect, to avoid a fallback-icon flash
  // and an extra committed render.
  const thumbKey = `${apiBasePath}\u0000${faceId}`;
  const [prevThumbKey, setPrevThumbKey] = useState(thumbKey);
  if (prevThumbKey !== thumbKey) {
    setPrevThumbKey(thumbKey);
    setFailed(false);
  }

  return (
    <span
      title={label}
      style={{
        width: cssSize,
        height: typeof size === 'number' ? cssSize : undefined,
        aspectRatio: '1 / 1',
        borderRadius: 'var(--radius-pill)',
        overflow: 'hidden',
        flex: typeof size === 'number' ? `0 0 ${cssSize}` : '0 0 auto',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--surface-active)',
        border: '1px solid var(--border-color)',
        color: 'var(--text-muted)',
      }}
    >
      {failed || !faceId ? (
        <User size={fallbackIconSize} />
      ) : eager ? (
        <img
          src={faceThumbnailUrlById(faceId, apiBasePath)}
          alt=""
          loading="eager"
          decoding="async"
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <SmartThumbnailImage
          src={faceThumbnailUrlById(faceId, apiBasePath)}
          alt=""
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      )}
    </span>
  );
};

export default FaceThumbnailAvatar;
