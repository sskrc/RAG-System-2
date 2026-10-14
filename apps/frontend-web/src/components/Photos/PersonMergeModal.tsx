import React, { useEffect, useId, useMemo } from 'react';
import { GitMerge, Loader2, Search, Users, X } from 'lucide-react';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './PersonMergeModal.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

/** Picks another person to merge the current one into. */
const PersonMergeModal: React.FC<{
  isOpen: boolean;
  currentPerson: PhotoPerson | null;
  people: PhotoPerson[];
  search: string;
  onSearchChange: (value: string) => void;
  onClose: () => void;
  onMerge: (person: PhotoPerson) => Promise<void>;
  getAvatarFaceId: (person: PhotoPerson) => number | null;
  busyTargetId: number | null;
  apiBasePath: string;
}> = ({
  isOpen,
  currentPerson,
  people,
  search,
  onSearchChange,
  onClose,
  onMerge,
  getAvatarFaceId,
  busyTargetId,
  apiBasePath,
}) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer();
  const titleId = useId();
  const currentPersonName = currentPerson ? visiblePhotoPersonName(currentPerson) : '';

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const candidates = useMemo(() => {
    if (!currentPerson) return [];
    const needle = search.trim().toLowerCase();
    return people
      .filter((person) => person.id !== currentPerson.id)
      .filter((person) => {
        if (!needle) return true;
        const terms = [person.display_name, ...person.aliases].join(' ').toLowerCase();
        return terms.includes(needle);
      });
  }, [currentPerson, people, search]);

  return createPortal(
    <AnimatePresence>
      {isOpen && currentPerson && (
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
              <div
                className={styles.header}
              >
                <div className={styles.titleGroup}>
                  <div
                    className={styles.mergeIcon}
                  >
                    <GitMerge size={18} />
                  </div>
                  <div className={styles.titleText}>
                    <h3 id={titleId} className={styles.title}>
                      {t('photos.personView.mergeWindowTitle')}
                    </h3>
                    <div className={`ui-text-ellipsis ${styles.subtitle}`}>
                      {t('photos.personView.mergeWindowSubtitle', {
                        name: currentPersonName || t('photos.unknown.face'),
                      })}
                    </div>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  className={styles.closeButton}
                  aria-label={t('common.close')}
                  title={t('common.close')}
                >
                  <X size={20} />
                </button>
              </div>

              <div className={styles.searchSection}>
                <div className={styles.searchField}>
                  <Search size={16} className={styles.searchIcon} />
                  <input
                    value={search}
                    onChange={(e) => onSearchChange(e.target.value)}
                    className={`glass-input ${styles.searchInput}`}
                    placeholder={t('photos.personView.mergeSearch')}
                  />
                </div>
              </div>

              <div className={styles.candidatesPane}>
                {candidates.length === 0 ? (
                  <div
                    className={`glass ${styles.emptyState}`}
                  >
                    <Users size={32} />
                    <div>{t('photos.personView.mergeEmpty')}</div>
                  </div>
                ) : (
                  <div className={`merge-card-grid ${styles.candidateGrid}`}>
                    {candidates.map((person) => {
                      const busy = busyTargetId === person.id;
                      const personName = visiblePhotoPersonName(person);
                      const accessibleName = personName || t('photos.unknown.face');
                      return (
                        <button
                          key={person.id}
                          type="button"
                          onClick={() => void onMerge(person)}
                          disabled={busyTargetId !== null}
                          className={`${styles.candidateCard} ${busy ? styles.candidateCardMerging : styles.candidateCardIdle} ${(busyTargetId !== null) ? styles.candidateCardLocked : styles.candidateCardReady}`}
                          aria-label={accessibleName}
                          title={accessibleName}
                        >
                          <FaceThumbnailAvatar faceId={getAvatarFaceId(person)} label={accessibleName} size={72} apiBasePath={apiBasePath} />
                          <div className={styles.candidateInfo}>
                            <div className={`ui-text-ellipsis ${styles.candidateName}`}>
                              {personName || '\u00a0'}
                            </div>
                            <div className={styles.candidateCount}>
                              {t('photos.personView.photosCount', { count: person.asset_count })}
                            </div>
                          </div>
                          {busy && <Loader2 size={16} className={`animate-spin ${styles.busySpinner}`} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
};

export default PersonMergeModal;
