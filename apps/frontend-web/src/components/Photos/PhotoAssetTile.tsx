import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon, Loader2, Play, RefreshCw } from 'lucide-react';
import { galleryThumbnailUrl, type PhotoAsset } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import { matchFrameMs, timecodeLabel } from './photoGallery';
import { usePhotoGrid } from './photoGridContext';
import styles from './PhotoAssetTile.module.css';

interface PhotoAssetTileProps {
  asset: PhotoAsset;
  /** The list the tile is in: the preview steps through it. */
  items: PhotoAsset[];
  /**
   * Show where in a video the search matched. Only the search answers carry
   * the time; the other views fill the same type by another route.
   */
  showMatch?: boolean;
}

/** One photo or video in a grid: the thumbnail, its badges and the selection mark. */
const PhotoAssetTile: React.FC<PhotoAssetTileProps> = ({ asset, items, showMatch = false }) => {
  const { t } = useTranslation();
  const grid = usePhotoGrid();
  const selected = grid.selectedIds.has(asset.id);
  const matchMs = showMatch ? matchFrameMs(asset) : null;
  return (
    <div
      data-photo-gallery-item={asset.id}
      data-file-id={asset.id}
      data-file-check={grid.selectionMode ? 'true' : undefined}
      onClick={(event) => grid.activate(event, asset, items, matchMs)}
      onContextMenu={grid.openMenu ? (event) => {
        event.preventDefault();
        grid.openMenu?.(event, asset, items, matchMs);
      } : undefined}
      role="button"
      tabIndex={0}
      aria-pressed={grid.selectionMode ? selected : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          grid.activate(event, asset, items, matchMs);
        }
      }}
      className={`${styles.assetTile} ${selected ? styles.assetTileSelected : styles.assetTileUnselected}`}
      title={asset.filename}
      aria-label={asset.filename}
    >
      <div className={styles.assetFrame}>
        <SmartThumbnailImage
          src={galleryThumbnailUrl(asset)}
          alt=""
          fallback={
            <span className="status-pane">
              <ImageIcon size={24} />
            </span>
          }
          className={styles.assetImage}
        />
        <VideoDurationBadge
          mediaType={asset.media_type}
          durationMs={asset.duration_ms}
          label={t('preview.mediaInfo.video')}
        />
        {matchMs !== null && (
          <span
            className="photo-match-badge"
            title={t('photos.search.matchedAt', { time: timecodeLabel(matchMs) })}
            aria-label={t('photos.search.matchedAt', { time: timecodeLabel(matchMs) })}
          >
            <Play size={10} fill="currentColor" strokeWidth={0} aria-hidden />
            {timecodeLabel(matchMs)}
          </span>
        )}
        {/* On the thumbnail: the unselected plate, its ring and the glyph are
            on-media (identical in every theme). The selected fill is a solid
            and carries its own label color, so it stays. */}
        {grid.selectionMode && (
          <span
            className={`${styles.selectionCheck} ${selected ? styles.selectionCheckSelected : styles.selectionCheckUnselected}`}
          >
            {selected && <Check size={15} strokeWidth={3} />}
          </span>
        )}
        <PreviewDerivativeBadge asset={asset} />
      </div>
    </div>
  );
};

/**
 * The preview's state over the thumbnail: busy while it is being made, a
 * retry button when making it failed.
 */
const PreviewDerivativeBadge: React.FC<{ asset: PhotoAsset }> = ({ asset }) => {
  const { t } = useTranslation();
  const grid = usePhotoGrid();
  if (!grid.derivativeGenerationEnabled) return null;
  const status = asset.derivative_status || '';
  // The schema knows three states: `pending` (ingested or queued for
  // (re)generation — the worker's preview run takes seconds), `ready` and
  // `error` (with the message; a missing original is one of those). The
  // old "generating" / "missing" values never passed the column's CHECK,
  // so this badge never actually showed until now.
  const busy = grid.regeneratingIds.has(asset.id) || status === 'pending';
  // A share-link visitor cannot regenerate (no public route; PA-255), so a
  // failed preview gets no retry button there. The thumbnail's own
  // fallback already shows that there is no picture.
  const regenerate = grid.regenerate;
  if (busy) {
    return (
      <span title={t('photos.preview.generating')} className={styles.previewBusyBadge}>
        <Loader2 size={15} className="animate-spin" />
      </span>
    );
  }
  if (status !== 'error' || !regenerate) return null;
  return (
    <button
      type="button"
      onClick={(event) => regenerate(asset, event)}
      title={asset.derivative_error || t('photos.preview.retry')}
      className={styles.previewRetryButton}
    >
      <RefreshCw size={14} />
    </button>
  );
};

export default React.memo(PhotoAssetTile);
