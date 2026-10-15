import React from 'react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from '../Components/Thumbnail';
import type { Inode } from '../../../types';
import styles from './UnplayableAudioFallback.module.css';

const MediaInfoPanel = React.lazy(() => import('../Viewers/Common/MediaInfoPanel'));

interface UnplayableAudioFallbackProps {
  file: Inode;
  filename: string;
  fileUuid: string;
  contentUrl: string;
  shareToken?: string;
  sizeBytes: number;
}

/**
 * Audio the browser cannot decode and no viewer plays: the cover, what the
 * file holds (codec, streams), and a download, instead of a dead player.
 */
const UnplayableAudioFallback: React.FC<UnplayableAudioFallbackProps> = ({ file, filename, fileUuid, contentUrl, shareToken, sizeBytes }) => {
  const { t } = useTranslation();
  return (
    <div className={styles.fallbackScroll}>
      <div className={styles.audioFallbackColumn}>
        <div className={styles.audioFallbackCover}>
          <Thumbnail file={file} size="100%" />
        </div>
        <div className={styles.fallbackCard}>
          <h3 className={styles.fallbackTitle}>{filename}</h3>
          <p className={styles.fallbackNote}>{t('sidebar.previewNotAvailable')} ({t('sidebar.convertMedia')})</p>
          <a href={contentUrl} download={filename} className={styles.audioFallbackDownload}>{t('preview.downloadFile')}</a>
          <div className={styles.fallbackMediaInfo}>
            <React.Suspense fallback={null}>
              <MediaInfoPanel fileUuid={fileUuid} filename={filename} shareToken={shareToken} fileSizeBytes={sizeBytes} />
            </React.Suspense>
          </div>
        </div>
      </div>
    </div>
  );
};

export default UnplayableAudioFallback;
