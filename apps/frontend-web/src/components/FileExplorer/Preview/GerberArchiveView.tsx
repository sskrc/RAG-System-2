import React from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Play } from 'lucide-react';
import ViewModeTabs from '../Viewers/Common/ViewModeTabs';
import type { RichMetadata } from '../richMetadata';
import styles from './GerberArchiveView.module.css';

const GerberViewer = React.lazy(() => import('../Viewers/Specialized/GerberViewer'));

interface GerberArchiveViewProps {
  mode: 'default' | 'gerber';
  onModeChange: (mode: 'default' | 'gerber') => void;
  /** The plain listing, or why there is none. */
  listing: React.ReactNode;
  fileUuid: string;
  filename: string;
  richMetadata: RichMetadata | null;
  shareToken?: string;
  /** The side the board is shown from first (`PreviewOpenAt.view`: `top`, `bottom`). */
  side?: 'top' | 'bottom';
}

/** A zip of Gerber files: the boards rendered, or the plain listing, on two tabs. */
const GerberArchiveView: React.FC<GerberArchiveViewProps> = ({
  mode,
  onModeChange,
  listing,
  fileUuid,
  filename,
  richMetadata,
  shareToken,
  side,
}) => {
  const { t } = useTranslation();
  return (
    <div className={styles.gerberArchiveView}>
      <div className={styles.gerberTabBar}>
        <ViewModeTabs
          active={mode}
          onChange={onModeChange}
          items={[
            { key: 'default', label: <><Layers size={14} />{t('preview.archiveList')}</> },
            { key: 'gerber', label: <><Play size={14} />{t('preview.preview')}</> },
          ]}
        />
      </div>
      <div className={styles.gerberContent}>
        {mode === 'gerber' ? (
          <GerberViewer
            fileUuid={fileUuid}
            filename={filename}
            richMetadata={richMetadata}
            shareToken={shareToken}
            initialSide={side}
          />
        ) : listing}
      </div>
    </div>
  );
};

export default GerberArchiveView;
