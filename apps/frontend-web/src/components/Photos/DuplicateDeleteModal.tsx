import React, { useEffect, useMemo } from 'react';
import { Check, ImageIcon, Loader2, Trash2, X } from 'lucide-react';
import { galleryThumbnailUrl } from './photoShared';
import { SmartThumbnailImage, VideoDurationBadge } from './PhotoThumbnails';
import type { SimilarityGroup } from './photoTypes';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';

/** Confirmation for deleting the duplicates found in a similarity group. */
const DuplicateDeleteModal: React.FC<{
  isOpen: boolean;
  group: SimilarityGroup | null;
  keepIds: number[];
  deleting: boolean;
  isMobile: boolean;
  onToggleKeep: (assetId: number) => void;
  onClose: () => void;
  onConfirm: () => void;
}> = ({ isOpen, group, keepIds, deleting, isMobile, onToggleKeep, onClose, onConfirm }) => {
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
  const gridColumns = isMobile ? 'repeat(auto-fill, minmax(132px, 1fr))' : 'repeat(auto-fill, minmax(168px, 1fr))';

  return createPortal(
    <AnimatePresence>
      {isOpen && group && (
        <>
          <div
            className="modal-backdrop"
            style={{ '--backdrop-blur': '10px' }}
            onClick={onClose}
          />
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 'var(--z-overlay)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 'var(--space-6)',
              pointerEvents: 'none',
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 18 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 18 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
              style={{
                pointerEvents: 'auto',
                width: '100%',
                maxWidth: '1040px',
                maxHeight: '90vh',
                background: 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))',
                borderRadius: 'var(--radius-4)',
                border: '1px solid var(--border-color)',
                boxShadow: 'var(--shadow-lg)',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <div
                style={{
                  padding: isMobile ? 'var(--space-6)' : 'var(--space-6) var(--space-7)',
                  borderBottom: '1px solid var(--border-color)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 'var(--space-5)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                    {t('photos.duplicates.title', '重複削除')}
                  </h3>
                  <div style={{ marginTop: 'var(--space-2)', color: 'var(--text-secondary)', fontSize: 'var(--text-2)' }}>
                    {t('photos.duplicates.subtitle', { count: items.length, defaultValue: '{{count}}枚のうち残す画像を選択' })}
                  </div>
                </div>
                <button
                  onClick={onClose}
                  disabled={deleting}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-secondary)',
                    cursor: deleting ? 'wait' : 'pointer',
                    padding: 'var(--space-2)',
                    flex: '0 0 auto',
                  }}
                  aria-label={t('common.close', 'Close')}
                  title={t('common.close', 'Close')}
                >
                  <X size={20} />
                </button>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: isMobile ? 'var(--space-5)' : 'var(--space-6) var(--space-7)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: gridColumns, gap: 'var(--space-5)' }}>
                  {items.map((item) => {
                    const asset = item.asset;
                    const selected = keepSet.has(asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => onToggleKeep(asset.id)}
                        disabled={deleting}
                        style={{
                          border: selected ? '1px solid var(--info-border)' : '1px solid var(--border-color)',
                          background: selected ? 'var(--info-soft)' : 'var(--surface-hover)',
                          borderRadius: 'var(--radius-2)',
                          padding: 'var(--space-4)',
                          color: 'var(--text-primary)',
                          cursor: deleting ? 'wait' : 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 'var(--space-4)',
                          textAlign: 'left',
                          minWidth: 0,
                        }}
                        aria-pressed={selected}
                        title={asset.filename}
                      >
                        {/* `objectFit: contain` なので余白は「写真を置く床」になる。
                            床はテーマで動かさない (--media-ground)。 */}
                        <div style={{ position: 'relative', aspectRatio: '1 / 1', borderRadius: 'var(--radius-1)', overflow: 'hidden', background: 'var(--media-ground)' }}>
                          <SmartThumbnailImage
                            src={galleryThumbnailUrl(asset)}
                            alt=""
                            fallback={<ImageIcon size={24} style={{ color: 'var(--text-muted)' }} />}
                            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                          />
                          <VideoDurationBadge
                            mediaType={asset.media_type}
                            durationMs={asset.duration_ms}
                            label={t('preview.mediaInfo.video', 'Video')}
                          />
                          <span
                            style={{
                              position: 'absolute',
                              top: 8,
                              left: 8,
                              width: 22,
                              height: 22,
                              borderRadius: 'var(--radius-1)',
                              // 写真の上のチェックなので未選択側は --on-media-*。
                              // 選択側はベタ塗りなので、その上のリングとグリフは
                              // --info / --on-solid とセットで両テーマ同じに読める。
                              border: selected ? '1px solid var(--info)' : '1px solid var(--on-media-border)',
                              background: selected ? 'var(--info-solid)' : 'var(--on-media-plate)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {selected && <Check size={14} color="var(--on-solid)" />}
                          </span>
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
                            {asset.filename}
                          </div>
                          <div style={{ marginTop: 'var(--space-1)', color: 'var(--text-secondary)', fontSize: 'var(--text-2)' }}>
                            {selected ? t('photos.duplicates.keep', '保持') : t('photos.duplicates.delete', '削除')}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                style={{
                  padding: isMobile ? 'var(--space-5)' : 'var(--space-6) var(--space-7)',
                  borderTop: '1px solid var(--border-color)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 'var(--space-4)',
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-2)' }}>
                  {t('photos.duplicates.deleteCount', { count: deleteCount, defaultValue: '{{count}}枚を削除' })}
                </span>
                <div style={{ display: 'flex', gap: 'var(--space-4)' }}>
                  <button onClick={onClose} disabled={deleting} className="ui-secondary-action">
                    <X size={15} /> {t('common.cancel', 'Cancel')}
                  </button>
                  <button onClick={onConfirm} disabled={!canConfirm} className="ui-primary-action">
                    {deleting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                    {t('photos.duplicates.confirm', '選択外を削除')}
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
