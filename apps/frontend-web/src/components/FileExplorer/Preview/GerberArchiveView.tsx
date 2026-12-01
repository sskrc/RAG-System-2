import React from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, Layers, Play } from 'lucide-react';
import ViewModeTabs from '../Viewers/Common/ViewModeTabs';
import type { ArchiveEntry } from '../Viewers/ArchiveViewer';
import type { RichMetadata } from '../richMetadata';
import styles from './GerberArchiveView.module.css';

const GerberViewer = React.lazy(() => import('../Viewers/Specialized/GerberViewer'));
const ArchiveViewer = React.lazy(() => import('../Viewers/ArchiveViewer').then((module) => ({ default: module.ArchiveViewer })));

interface GerberArchiveViewProps {
  mode: 'default' | 'gerber';
  onModeChange: (mode: 'default' | 'gerber') => void;
  entries: ArchiveEntry[];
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
  entries,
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
        ) : (
          <React.Suspense fallback={<div className="status-pane status-pane--filled"><Clock size={28} className="animate-spin" /></div>}>
            <ArchiveViewer entries={entries} />
          </React.Suspense>
        )}
      </div>
    </div>
  );
};

export default GerberArchiveView;
