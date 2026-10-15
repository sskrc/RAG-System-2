import React, { useMemo } from 'react';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import type { Inode } from '../../types';
import type { PhotoAsset } from './photoShared';
import { previewPosterUrl } from './photoGallery';
import type { PhotoLightboxState } from './utils/usePhotoLightbox';

interface PhotoLightboxProps {
  lightbox: PhotoLightboxState;
  apiBasePath: string;
  shareToken?: string;
  /** A face in the preview: open that person or face cluster. */
  onFaceSelect: (personId: number | null, clusterId: number | null) => void;
  onFacesChanged: () => void;
}

/** The file preview reads an inode; a photo carries what it needs. */
const photoAssetInode = (asset: PhotoAsset): Inode => ({
  id: asset.ino,
  parent_id: 0,
  name: asset.filename,
  kind: 'File',
  size: asset.size || 0,
  mtime: asset.modified_at
    ? new Date(asset.modified_at * 1000).toISOString()
    : (asset.captured_at || ''),
  file_uuid: asset.file_uuid,
  acl: { entries: {}, inherit: true, inherit_owner: true },
  owner_uid: 0,
  owner_gid: 0,
  mode: 0,
  mime: asset.mime,
  mime_type: asset.mime,
  thumbnail_url: previewPosterUrl(asset),
  content_url: asset.content_url,
  preview_url: asset.preview_url,
});

/** The open photo, in the file preview, with stepping through the list it was opened from. */
const PhotoLightbox: React.FC<PhotoLightboxProps> = ({ lightbox, apiBasePath, shareToken, onFaceSelect, onFacesChanged }) => {
  const { asset, detail, startMs, hasPrev, hasNext, move, requestClose } = lightbox;
  const inode = useMemo(() => (asset ? photoAssetInode(asset) : undefined), [asset]);
  if (!asset) return null;
  return (
    <FullPreviewOverlay
      file={inode}
      fileUuid={asset.file_uuid}
      filename={asset.filename}
      photoDetail={detail}
      onClose={requestClose}
      onPhotoFaceSelect={onFaceSelect}
      photoApiBase={apiBasePath}
      onPhotoFacesChanged={onFacesChanged}
      videoStartMs={startMs}
      onPrev={hasPrev ? () => move(-1) : undefined}
      onNext={hasNext ? () => move(1) : undefined}
      hasPrev={hasPrev}
      hasNext={hasNext}
      shareToken={shareToken}
      shareSubPath={asset.share_path || asset.virtual_path.replace(/^\/+/, '')}
    />
  );
};

export default PhotoLightbox;
