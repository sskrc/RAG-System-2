import { isBrowserViewableImage, isEpsFile } from '../../../utils/fileUtils';
import { wholeThumbnailUrl } from '../Viewers/Common/fileUrls';

interface MediaUrls {
  preview_url?: string | null;
  thumbnail_url?: string | null;
}

export interface PreviewMediaSourceInput {
  filename: string;
  /**
   * The photo library's record of the file, when it has one. `high_quality_url` is the
   * full-resolution PNG the server makes of a photo the browser cannot draw (HEIC, JPEG XR,
   * JPEG XL, OpenEXR, DDS): it names it only for those.
   */
  photoAsset?: (MediaUrls & { high_quality_url?: string | null; derivative_status?: string | null }) | null;
  /** The URLs the listing gave the file. */
  fileUrls?: MediaUrls | null;
  /** Off when the server does not make previews: then there is never one to show. */
  derivativeGenerationEnabled: boolean;
  /** The full-resolution PNG may be offered (`photo_heic_high_quality_enabled`). */
  heicHighQualityEnabled: boolean;
  /** The file plays as a video (a `.ts` only once its first packets said so). */
  showsAsVideo: boolean;
  /** The user asked for the original instead of the preview. */
  originalRequested: boolean;
  contentUrl: string;
  thumbnailUrl: string;
}

/**
 * Which picture or video the preview shows first, and what "load the
 * original" swaps in.
 *
 * A made preview (a smaller rendering, a browser-playable transcode) is shown
 * only once the pipeline has finished it. Requesting one early used to be
 * what generated it, so every stalled retry started another full transcode
 * of the same file (media-job-queue-2026-09-16.md); the server now answers
 * 404 until it is ready and the photo event tells us when that is.
 */
export const previewMediaSources = (input: PreviewMediaSourceInput) => {
  const asset = input.photoAsset;
  const previewUrl = asset?.preview_url || input.fileUrls?.preview_url || null;
  // The whole picture, not the lists' square: a poster is shown at the video's shape.
  const thumbnailUrl = asset?.thumbnail_url || input.fileUrls?.thumbnail_url || null;
  const posterUrl = thumbnailUrl ? wholeThumbnailUrl(thumbnailUrl) : null;
  const highQualityUrl = asset?.high_quality_url || null;
  const hasPreviewSource = input.derivativeGenerationEnabled
    && (asset?.derivative_status || '').toLowerCase() === 'ready'
    && Boolean(previewUrl);
  // Which formats have one is the server's to say (its format table's `full_png`).
  const canLoadHighQuality = input.heicHighQualityEnabled && Boolean(highQualityUrl);
  const canLoadOriginal = input.showsAsVideo
    || isBrowserViewableImage(input.filename)
    || canLoadHighQuality;
  const previewSourceVisible = hasPreviewSource && !input.originalRequested;
  // An image the browser cannot draw (and EPS) is shown by its thumbnail.
  const imageFallbackUrl = !isBrowserViewableImage(input.filename) || isEpsFile(input.filename)
    ? wholeThumbnailUrl(input.thumbnailUrl)
    : input.contentUrl;
  return {
    /** The made preview, whether or not it is ready (a viewer may check it itself). */
    previewUrl,
    posterUrl,
    canLoadHighQuality,
    previewSourceVisible,
    /** The "load the original" menu: shown over a made preview that has an original to swap to. */
    showPreviewSourceMenu: previewSourceVisible && canLoadOriginal,
    /** The made preview, only once it is ready. */
    readyPreviewUrl: hasPreviewSource ? previewUrl : null,
    /** What "load the original" shows for an image: the full-resolution PNG, or the file. */
    imageHighResolutionUrl: canLoadHighQuality ? highQualityUrl : imageFallbackUrl,
  };
};
