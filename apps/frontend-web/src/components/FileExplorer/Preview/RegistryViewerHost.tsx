import React from 'react';
import { useTranslation } from 'react-i18next';
import { usePart } from '../../../utils/lazyPart';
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
  /**
   * The version of the file's bytes: new bytes (overwritten on another screen) restart a viewer that only reads
   * them (code-leftovers-2026-12-20.md L9). A viewer that may write the file (its row gives it `readOnly`: the
   * text-like editors, Office, draw.io) is left alone: its own save makes a new version too, and it would lose
   * what is open in it.
   */
  bytesVersion?: number;
  /** Shown while the viewer's code is read. */
  loading: React.ReactNode;
}

/** Whether the viewer may write the file it shows: its row gives it `readOnly` to hold it back. */
const viewerMayWrite = (props: object): boolean => 'readOnly' in props;

/** A dedicated viewer from the registry, inside its own error boundary. */
const RegistryViewerHost: React.FC<RegistryViewerHostProps> = ({ viewer, context, fileKey, bytesVersion, loading }) => {
  const { t } = useTranslation();
  const ViewerComp = viewer.component;
  const codeIsHere = usePart(ViewerComp);
  const props = resolveViewerProps(viewer, context);
  const bytesKey = viewerMayWrite(props) ? '' : String(bytesVersion ?? '');
  if (!codeIsHere) return loading;
  return (
    <div className={styles.registryViewer} data-viewer={viewer.id}>
      {/* Viewers parse arbitrary binaries; a throw here must not
          take down the overlay or the explorer behind it. */}
      <ErrorBoundary
        label={`viewer:${viewer.id}`}
        resetKey={`${viewer.id}:${fileKey}:${bytesKey}`}
        title={t('errors.boundary.viewerTitle')}
      >
        <ViewerComp key={bytesKey} {...props} />
      </ErrorBoundary>
    </div>
  );
};

export default RegistryViewerHost;
