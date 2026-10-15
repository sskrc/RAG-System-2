import React from 'react';
import { useTranslation } from 'react-i18next';
import { FolderOpen } from 'lucide-react';
import { AlbumPickerModal } from './AlbumsView';
import PhotoSelectionToolbar from './PhotoSelectionToolbar';
import type { PhotoSelection } from './utils/usePhotoSelection';

interface PhotoSelectionLayerProps {
  selection: PhotoSelection;
  apiBasePath: string;
  /** Wide screens put the toolbar on the right, clear of the navigation. */
  alignRight: boolean;
  /** The photos went into this album. */
  onAdded: (albumId: number) => void;
}

/** What acts on the picked photos: the toolbar over the grid and the album picker it opens. */
const PhotoSelectionLayer: React.FC<PhotoSelectionLayerProps> = ({ selection, apiBasePath, alignRight, onAdded }) => {
  const { t } = useTranslation();
  return (
    <>
      <PhotoSelectionToolbar
        open={selection.enabled && selection.mode}
        selectedCount={selection.selectedIds.size}
        alignRight={alignRight}
        closeLabel={t('common.cancel')}
        onClose={selection.clearSelection}
        actions={[{
          key: 'add-to-album',
          label: t('photos.albums.addSelected', { count: selection.selectedIds.size }),
          icon: <FolderOpen size={18} />,
          onClick: () => selection.setPickerOpen(true),
          tone: 'accent',
        }]}
      />
      <AlbumPickerModal
        open={selection.pickerOpen}
        apiBasePath={apiBasePath}
        assetIds={Array.from(selection.selectedIds)}
        onClose={() => selection.setPickerOpen(false)}
        onAdded={(album) => {
          selection.setPickerOpen(false);
          selection.clearSelection();
          onAdded(album.id);
        }}
      />
    </>
  );
};

export default PhotoSelectionLayer;
