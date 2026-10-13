import React, { useEffect, useMemo } from 'react';
import { Check, ImageIcon, Loader2, Trash2, X } from 'lucide-react';
import { galleryThumbnailUrl } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { SimilarityGroup } from './photoTypes';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './DuplicateDeleteModal.module.css';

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
  const { t } = useTranslation();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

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
              className={styles.dialog}
            >
              <div className={`dup-modal-header ${styles.header}`}
              >
                <div className={styles.titleText}>
                  <h3 className={styles.title}>
                    {t('photos.duplicates.title')}
                  </h3>
                  <div className={styles.subtitle}>
                    {t('photos.duplicates.subtitle', { count: items.length })}
                  </div>
                </div>
                <button
                  onClick={onClose}
                  disabled={deleting}
                  className={styles.closeButton}
                  style={{
                    cursor: deleting ? 'wait' : 'pointer',
                  }}
                  aria-label={t('common.close')}
                  title={t('common.close')}
                >
                  <X size={20} />
                </button>
              </div>

              <div className={`dup-modal-body ${styles.itemsPane}`}>
                <div className={`dup-modal-grid ${styles.itemGrid}`}>
                  {items.map((item) => {
                    const asset = item.asset;
                    const selected = keepSet.has(asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => onToggleKeep(asset.id)}
                        disabled={deleting}
                        className={styles.itemCard}
                        style={{
                          border: selected ? '1px solid var(--info-border)' : '1px solid var(--border-color)',
                          background: selected ? 'var(--info-soft)' : 'var(--surface-hover)',
                          borderRadius: 'var(--radius-2)',
                          cursor: deleting ? 'wait' : 'pointer',
                        }}
                        aria-pressed={selected}
                        title={asset.filename}
                      >
                        {/* `objectFit: contain` なので余白は「写真を置く床」になる。
                            床はテーマで動かさない (--media-ground)。 */}
                        <div className={styles.thumbFrame}>
                          <SmartThumbnailImage
                            src={galleryThumbnailUrl(asset)}
                            alt=""
                            fallback={<ImageIcon size={24} className={styles.thumbFallbackIcon} />}
                            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                          />
                          <VideoDurationBadge
                            mediaType={asset.media_type}
                            durationMs={asset.duration_ms}
                            label={t('preview.mediaInfo.video')}
                          />
                          <span
                            className={styles.keepCheck}
                            style={{
                              borderRadius: 'var(--radius-1)',
                              // 写真の上のチェックなので未選択側は --on-media-*。
                              // 選択側はベタ塗りなので、その上のリングとグリフは
                              // --info / --on-solid とセットで両テーマ同じに読める。
                              border: selected ? '1px solid var(--info)' : '1px solid var(--on-media-border)',
                              background: selected ? 'var(--info-solid)' : 'var(--on-media-plate)',
                            }}
                          >
                            {selected && <Check size={14} color="var(--on-solid)" />}
                          </span>
                        </div>
                        <div className={styles.itemInfo}>
                          <div className={`ui-text-ellipsis ${styles.itemFilename}`}>
                            {asset.filename}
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
                  <button onClick={onConfirm} disabled={!canConfirm} className="ui-primary-action">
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
