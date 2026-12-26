import React from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Image as ImageIcon, Loader2, Play, RefreshCw } from 'lucide-react';
import { galleryThumbnailUrl, type PhotoAsset } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import { matchFrameMs, timecodeLabel } from './photoGallery';
import type { PhotoSelectionActivationEvent } from './usePhotoMultiSelect';
import styles from './PhotoAssetTile.module.css';

/** A click or Enter on a tile. A video the search found opens at `startMs`, where it matched. */
export type PhotoTileHandler = (event: PhotoSelectionActivationEvent, asset: PhotoAsset, startMs: number | null) => void;
/** A right-click on a tile. */
export type PhotoTileMenuHandler = (event: React.MouseEvent, asset: PhotoAsset, startMs: number | null) => void;

/** What the tile's badge says of the preview: whether it is being made again, and what makes it. */
interface PreviewProps {
  asset: PhotoAsset;
  regenerating: boolean;
  /** Off when the server does not make previews: a `pending` asset then stays so for good. */
  derivativeGenerationEnabled: boolean;
  /** Null where a preview cannot be made again (a shared gallery has no route for it, PA-255). */
  regenerate: ((asset: PhotoAsset, event?: React.MouseEvent) => void) | null;
}

/** Its own state alone, with handlers that keep one identity (`PhotoTiles`): the tile is memoized. */
interface PhotoAssetTileProps extends PreviewProps {
  selectionMode: boolean;
  selected: boolean;
  onActivate: PhotoTileHandler;
  /** Left out where a photo has no menu: the browser's own is shown. */
  onOpenMenu?: PhotoTileMenuHandler;
  /**
   * Show where in a video the search matched. Only the search answers carry
   * the time; the other views fill the same type by another route.
   */
  showMatch?: boolean;
}

/** One photo or video in a grid: the thumbnail, its badges and the selection mark. */
const PhotoAssetTile: React.FC<PhotoAssetTileProps> = ({ asset, selectionMode, selected, regenerating, derivativeGenerationEnabled, regenerate, onActivate, onOpenMenu, showMatch = false }) => {
  const { t } = useTranslation();
  const matchMs = showMatch ? matchFrameMs(asset) : null;
  return (
    <div
      data-photo-gallery-item={asset.id}
      data-file-id={asset.id}
      data-file-check={selectionMode ? 'true' : undefined}
      onClick={(event) => onActivate(event, asset, matchMs)}
      onContextMenu={onOpenMenu ? (event) => {
        event.preventDefault();
        onOpenMenu(event, asset, matchMs);
      } : undefined}
      role="button"
      tabIndex={0}
      aria-pressed={selectionMode ? selected : undefined}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onActivate(event, asset, matchMs);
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
        {selectionMode && (
          <span
            className={`${styles.selectionCheck} ${selected ? styles.selectionCheckSelected : styles.selectionCheckUnselected}`}
          >
            {selected && <Check size={15} strokeWidth={3} />}
          </span>
        )}
        <PreviewDerivativeBadge asset={asset} regenerating={regenerating} derivativeGenerationEnabled={derivativeGenerationEnabled} regenerate={regenerate} />
      </div>
    </div>
  );
};

/**
 * The preview's state over the thumbnail: busy while it is being made, a
 * retry button when making it failed.
 */
const PreviewDerivativeBadge: React.FC<PreviewProps> = ({ asset, regenerating, derivativeGenerationEnabled, regenerate }) => {
  const { t } = useTranslation();
  if (!derivativeGenerationEnabled) return null;
  const status = asset.derivative_status || '';
  // The schema knows three states: `pending` (ingested or queued for
  // (re)generation — the worker's preview run takes seconds), `ready` and
  // `error` (with the message; a missing original is one of those). The
  // old "generating" / "missing" values never passed the column's CHECK,
  // so this badge never actually showed until now.
  const busy = regenerating || status === 'pending';
  // A share-link visitor cannot regenerate (no public route; PA-255), so a
  // failed preview gets no retry button there. The thumbnail's own
  // fallback already shows that there is no picture.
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
