import { formatSize } from '../../../utils/fileUtils';
import { formatLocalizedDate } from '../photoGallery';
import type { PhotoAsset } from '../photoShared';

/** What tells one photo of a group of near duplicates from another. */
interface DuplicateFacts {
  pixels: string | null;
  size: string;
  /** To the second: the shots of a burst share the minute. */
  captured: string | null;
  /** The folder it is in; `null` in a shared gallery, which does not say. */
  folder: string | null;
}

export const duplicateFacts = (asset: PhotoAsset, locale: string | undefined): DuplicateFacts => {
  const captured = asset.captured_at ? new Date(asset.captured_at) : null;
  const path = asset.virtual_path ?? '';
  const slash = path.lastIndexOf('/');
  return {
    pixels: asset.width && asset.height ? `${asset.width} × ${asset.height}` : null,
    size: formatSize(asset.size),
    captured: captured && !Number.isNaN(captured.getTime())
      ? formatLocalizedDate(captured, locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : asset.captured_at || null,
    folder: slash < 0 ? null : path.slice(0, slash) || '/',
  };
};
