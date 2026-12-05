import React from 'react';
import { useTranslation } from 'react-i18next';
import ErrorBoundary from '../../common/ErrorBoundary';
import { resolveViewerProps, type ViewerDefinition } from '../Viewers/Registry';
import type { PreviewViewerContext } from './previewTypes';
import styles from './RegistryViewerHost.module.css';

interface RegistryViewerHostProps {
  viewer: ViewerDefinition;
  /** What every viewer may read (the file, the share, the save hooks); its registry row picks its props from it. */
  context: PreviewViewerContext;
  /** Restarts the boundary for another file. */
  fileKey: string;
}

/** A dedicated viewer from the registry, inside its own error boundary. */
const RegistryViewerHost: React.FC<RegistryViewerHostProps> = ({ viewer, context, fileKey }) => {
  const { t } = useTranslation();
  const ViewerComp = viewer.component;
  return (
    <div className={styles.registryViewer} data-viewer={viewer.id}>
      {/* Viewers parse arbitrary binaries; a throw here must not
          take down the overlay or the explorer behind it. */}
      <ErrorBoundary
        label={`viewer:${viewer.id}`}
        resetKey={`${viewer.id}:${fileKey}`}
        title={t('errors.boundary.viewerTitle')}
      >
        <ViewerComp {...resolveViewerProps(viewer, context)} />
      </ErrorBoundary>
    </div>
  );
};

export default RegistryViewerHost;
