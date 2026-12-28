import React, { useId, useMemo } from 'react';
import { Check, ImageIcon, Loader2, Trash2, X } from 'lucide-react';
import { galleryThumbnailUrl } from './photoShared';
import { wholeThumbnailUrl } from '../FileExplorer/Viewers/Common/fileUrls';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { SimilarityGroup } from './photoTypes';
import { duplicateFacts } from './utils/duplicateFacts';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './DuplicateDeleteModal.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

/** Confirmation for deleting the duplicates found in a similarity group. */
const DuplicateDeleteModal: React.FC<{
  isOpen: boolean;
  group: SimilarityGroup | null;
  keepIds: number[];
  deleting: boolean;
  onToggleKeep: (assetId: number) => void;
  onClose: () => void;
  onConfirm: () => void;
}> = ({ isOpen, group, keepIds, deleting, onToggleKeep, onClose, onConfirm }) => {
  const { t, i18n } = useTranslation();
  const modalLayerRef = useModalLayer('all', { onEscape: onClose });
  const titleId = useId();

  const keepSet = useMemo(() => new Set(keepIds), [keepIds]);
  const items = group?.items ?? [];
  const deleteCount = items.filter((item) => !keepSet.has(item.asset.id)).length;
  const canConfirm = !!group && keepIds.length > 0 && deleteCount > 0 && !deleting;

  return createPortal(
    <AnimatePresence>
      {isOpen && group && (
        <>
          <div
            className={`modal-backdrop ${styles.backdrop}`}
            onClick={onClose}
          />
          <div
            className={styles.dialogLayer}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 18 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 18 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              ref={modalLayerRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleId}
              className={styles.dialog}
            >
              <div className={`dup-modal-header ${styles.header}`}
              >
                <div className={styles.titleText}>
                  <h3 id={titleId} className={styles.title}>
                    {t('photos.duplicates.title')}
                  </h3>
                  <div className={styles.subtitle}>
                    {t('photos.duplicates.subtitle', { count: items.length })}
                  </div>
                </div>
                <button
                  onClick={onClose}
                  disabled={deleting}
                  className={`${styles.closeButton} ${deleting ? styles.closeButtonDeleting : styles.closeButtonIdle}`}
                  aria-label={t('common.close')}
                  title={t('common.close')}
                >
                  <X size={20} />
                </button>
              </div>

              <div className={`dup-modal-body ${styles.itemsPane}`}>
                {/* What sets them apart, and what cannot be taken back, before anything is chosen
                    (feature-gaps-2026-12-28.md 30). */}
                <p className={styles.caution}>{t('photos.duplicates.caution')}</p>
                <div className={`dup-modal-grid ${styles.itemGrid}`}>
                  {items.map((item) => {
                    const asset = item.asset;
                    const selected = keepSet.has(asset.id);
                    const facts = duplicateFacts(asset, i18n.language);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => onToggleKeep(asset.id)}
                        disabled={deleting}
                        className={`${styles.itemCard} ${selected ? styles.itemCardKept : styles.itemCardDiscarded} ${deleting ? styles.itemCardDeleting : styles.itemCardIdle}`}
                        aria-pressed={selected}
                        title={asset.filename}
                      >
                        {/* `objectFit: contain` なので余白は「写真を置く床」になる。
                            床はテーマで動かさない (--media-ground)。比べるので写真の全体
                            (サムネイルの正方形でなく、`wholeThumbnailUrl`)。 */}
                        <div className={styles.thumbFrame}>
                          <SmartThumbnailImage
                            src={wholeThumbnailUrl(galleryThumbnailUrl(asset))}
                            alt=""
                            fallback={<ImageIcon size={24} className={styles.thumbFallbackIcon} />}
                            className={styles.thumbImage}
                          />
                          <VideoDurationBadge
                            mediaType={asset.media_type}
                            durationMs={asset.duration_ms}
                            label={t('preview.mediaInfo.video')}
                          />
                          <span
                            className={`${styles.keepCheck} ${selected ? styles.keepCheckChecked : styles.keepCheckUnchecked}`}
                          >
                            {selected && <Check size={14} color="var(--on-solid)" />}
                          </span>
                        </div>
                        <div className={styles.itemInfo}>
                          <div className={`ui-text-ellipsis ${styles.itemFilename}`}>
                            {asset.filename}
                          </div>
                          <div className={styles.itemFacts}>
                            <div>{facts.pixels ? `${facts.pixels} · ${facts.size}` : facts.size}</div>
                            <div>{facts.captured ?? t('photos.duplicates.noCaptureDate')}</div>
                            {facts.folder && <div className={styles.itemFolder}>{facts.folder}</div>}
                          </div>
                          <div className={styles.itemStatus}>
                            {selected ? t('photos.duplicates.keep') : t('photos.duplicates.delete')}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={`dup-modal-footer ${styles.footer}`}
              >
                <span className={styles.deleteCount}>
                  {t('photos.duplicates.deleteCount', { count: deleteCount })}
                </span>
                <div className={styles.footerActions}>
                  <button onClick={onClose} disabled={deleting} className="ui-secondary-action">
                    <X size={15} /> {t('common.cancel')}
                  </button>
                  <button onClick={onConfirm} disabled={!canConfirm} className="ui-primary-action ui-danger-solid">
                    {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                    {t('photos.duplicates.confirm')}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
};

export default DuplicateDeleteModal;
