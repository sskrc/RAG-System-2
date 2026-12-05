import React from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Clock, Download, FileText, Image as ImageIcon, Info, Save, X } from 'lucide-react';
import { FileIcon } from '../Components/FileIcon';
import type { Inode } from '../../../types';
import styles from './PreviewHeader.module.css';

interface PreviewHeaderProps {
  file: Inode;
  filename: string;
  /** "12 KB" */
  sizeLabel: string;
  mime: string;
  /** The save button, for a file the caller saves; null for none. */
  save: { loading: boolean; dirty: boolean; onSave: () => void } | null;
  /** "Open as text": a file with a viewer of its own that the text editor can open; null for any other. */
  asText: { active: boolean; onToggle: () => void } | null;
  /** The photo page's picture / information switch; null when there is no page. */
  info: { showing: 'media' | 'info'; onToggle: () => void } | null;
  /** The download link; `prominent` on a shared file's page, where it is the main action. */
  download: { url: string; prominent: boolean } | null;
  /** Null where the preview cannot be closed (a shared file's page). */
  onClose: (() => void) | null;
  /** What else can be done with the file (the picture's "remove background"); none on a shared file's page. */
  actions?: React.ReactNode;
}

/** The file's name, size and type, and what can be done with it. */
const PreviewHeader: React.FC<PreviewHeaderProps> = ({ file, filename, sizeLabel, mime, save, asText, info, download, onClose, actions }) => {
  const { t } = useTranslation();
  const downloadLabel = t('common.download') || 'Download';
  const infoLabel = info?.showing === 'info' ? t('preview.mediaInfo.backToImage') : t('preview.mediaInfo.title');
  return (
    <div className="full-preview-header">
      <div className={styles.fileHeading}>
        <div className={styles.fileIcon}>
          <FileIcon file={file} size={24} />
        </div>
        <div className={`full-preview-file-info ${styles.fileInfo}`}>
          <h3 className="full-preview-title ui-text-ellipsis" title={filename}>{filename}</h3>
          <p className={`full-preview-meta ui-text-ellipsis ${styles.fileMeta}`}>{sizeLabel} • {mime}</p>
        </div>
      </div>
      <div className={styles.headerActions}>
        {save && (
          <button
            onClick={save.onSave}
            disabled={save.loading || !save.dirty}
            className={`ui-secondary-action ui-brighten-hover ${styles.saveButton} ${save.loading ? styles.saveButtonBusy : save.dirty ? styles.saveButtonReady : styles.saveButtonDone} ${save.dirty ? styles.saveButtonDirty : styles.saveButtonClean}`}
          >
            {save.loading ? <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 2, ease: 'linear' }}><Clock size={16} /></motion.div> : <Save size={16} />}
            {save.loading ? t('preview.saving') : (save.dirty ? t('preview.saveChanges') : t('preview.saved'))}
            {save.dirty && <div className={styles.unsavedDot} />}
          </button>
        )}
        {actions}
        {asText && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              asText.onToggle();
            }}
            title={t('preview.openAsText')}
            aria-label={t('preview.openAsText')}
            aria-pressed={asText.active}
            className={`ui-secondary-action ${styles.mediaInfoToggle}`}
          >
            <FileText size={18} />
          </button>
        )}
        {info && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              info.onToggle();
            }}
            title={infoLabel}
            aria-label={infoLabel}
            className={`ui-secondary-action ${styles.mediaInfoToggle}`}
          >
            {info.showing === 'info' ? <ImageIcon size={18} /> : <Info size={18} />}
          </button>
        )}
        {download && (
          download.prominent ? (
            <a href={download.url} download={filename} className={`ui-primary-action ${styles.shareDownloadButton}`}>
              <Download size={18} />
              {downloadLabel}
            </a>
          ) : (
            <a
              href={download.url}
              download={filename}
              className={`ui-secondary-action ${styles.downloadButton}`}
              title={downloadLabel}
              aria-label={downloadLabel}
            >
              <Download size={18} />
            </a>
          )
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label={t('common.close') || 'Close'} title={t('common.close') || 'Close'} className={styles.closeButton}>
            <X size={24} />
          </button>
        )}
      </div>
    </div>
  );
};

export default PreviewHeader;
