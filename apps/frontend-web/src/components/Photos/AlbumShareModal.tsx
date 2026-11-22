import React from 'react';
import { useTranslation } from 'react-i18next';
import { apiUrl, routes } from '../../lib/api';
import LinkShareModal from '../common/LinkShareModal';
import { isAlbumPhotoNotWritable } from './photoShared';
import type { PhotoAlbum } from './AlbumsView';

interface AlbumShareModalProps {
  open: boolean;
  album: PhotoAlbum;
  onClose: () => void;
}

/** An album's links (`LinkShareModal`): only the photos it holds are shared. */
const AlbumShareModal: React.FC<AlbumShareModalProps> = ({ open, album, onClose }) => {
  const { t } = useTranslation();
  if (!open) return null;
  return (
    <LinkShareModal
      title={t('photos.albums.shareTitle')}
      subject={album.title}
      hint={t('photos.albums.shareHint')}
      endpoint={apiUrl(routes.photoAlbumShares, { id: album.id })}
      createRefusal={(error) => (isAlbumPhotoNotWritable(error) ? t('photos.albums.shareErrors.notWritable') : null)}
      onClose={onClose}
    />
  );
};

export default AlbumShareModal;
