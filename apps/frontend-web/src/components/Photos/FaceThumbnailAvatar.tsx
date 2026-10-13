import React, { useState } from 'react';
import { User } from 'lucide-react';
import { faceThumbnailUrlById } from './photoGallery';
import { SmartThumbnailImage } from './PhotoThumbnails';
import styles from './FaceThumbnailAvatar.module.css';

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
      className={styles.avatar}
      style={{
        width: cssSize,
        height: typeof size === 'number' ? cssSize : undefined,
        flex: typeof size === 'number' ? `0 0 ${cssSize}` : '0 0 auto',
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
          className={styles.faceImage}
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
