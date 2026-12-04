import React, { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eraser } from 'lucide-react';
import { canRemoveBackground, useJobCapabilities } from '../../../services/UserJobService';
import { UserJobsContext } from '../../../contexts/UserJobsContext';
import { errorMessage } from '../../../lib/api';
import styles from './PreviewHeader.module.css';

interface RemoveBackgroundActionProps {
  fileUuid: string;
  filename: string;
}

/**
 * The preview's "remove background" button for a picture of the storage: a
 * `background-removal` job whose PNG goes beside the picture (Issue #30). Drawn
 * only where the user's jobs are followed and AI-Router has an engine for it; a
 * shared file's page never draws it (the caller leaves it out).
 */
const RemoveBackgroundAction: React.FC<RemoveBackgroundActionProps> = ({ fileUuid, filename }) => {
  const { t } = useTranslation();
  const jobs = useContext(UserJobsContext);
  const { capabilities } = useJobCapabilities();
  const [busy, setBusy] = useState(false);
  if (!jobs || !canRemoveBackground(capabilities, filename)) return null;
  const label = t('sidebar.removeBackground');
  const start = async () => {
    setBusy(true);
    try {
      await jobs.start({ kind: 'background-removal', source_uuid: fileUuid, save_to_storage: true });
    } catch (error) {
      const detail = errorMessage(error, '');
      window.alert(detail ? `${t('sidebar.removeBackgroundFailed')}: ${detail}` : t('sidebar.removeBackgroundFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void start();
      }}
      disabled={busy}
      title={label}
      aria-label={label}
      className={`ui-secondary-action ${styles.mediaInfoToggle}`}
    >
      <Eraser size={18} />
    </button>
  );
};

export default RemoveBackgroundAction;
