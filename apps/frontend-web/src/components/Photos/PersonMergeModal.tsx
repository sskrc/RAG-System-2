import React, { useId, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, GitMerge, Loader2, Search, Users, X } from 'lucide-react';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';
import styles from './PersonMergeModal.module.css';
import { useModalLayer } from '../../hooks/useModalLayer';

/**
 * Picks another person to merge the current one into, then asks: a merge has no
 * undo, and one press on a card used to do it (feature-gaps-2026-12-28.md 28).
 */
const PersonMergeModal: React.FC<{
  isOpen: boolean;
  currentPerson: PhotoPerson | null;
  people: PhotoPerson[];
  search: string;
  onSearchChange: (value: string) => void;
  onClose: () => void;
  onMerge: (person: PhotoPerson) => Promise<void>;
  /** The current one is a face not yet a person: it is added to the one picked. */
  isFace: boolean;
  getAvatarFaceId: (person: PhotoPerson) => number | null;
  busyTargetId: number | null;
  shareToken?: string;
}> = ({
  isOpen,
  currentPerson,
  people,
  search,
  onSearchChange,
  onClose,
  onMerge,
  isFace,
  getAvatarFaceId,
  busyTargetId,
  shareToken,
}) => {
  const { t } = useTranslation();
  const modalLayerRef = useModalLayer('all', { onEscape: onClose });
  const titleId = useId();
  const currentPersonName = currentPerson ? visiblePhotoPersonName(currentPerson) : '';

  // Chosen, not merged yet. Read from `people`, so one that is gone meanwhile is not offered.
  const [chosenId, setChosenId] = useState<number | null>(null);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (isOpen) setChosenId(null);
  }
  const chosen = chosenId === null ? null : people.find((person) => person.id === chosenId) ?? null;
  const busy = busyTargetId !== null;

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
                      {currentPersonName
                        ? t('photos.personView.mergeWindowSubtitle', { name: currentPersonName })
                        : t('photos.personView.mergeWindowSubtitleFace')}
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

              {chosen ? (
                <>
                  <div className={styles.confirmPane}>
                    <div className={styles.pair}>
                      {[currentPerson, chosen].map((person, index) => {
                        const name = visiblePhotoPersonName(person) || t('photos.unknown.face');
                        return (
                          <React.Fragment key={index}>
                            {index === 1 && <ArrowRight size={20} className={styles.pairArrow} aria-hidden="true" />}
                            <div className={styles.pairSide}>
                              <FaceThumbnailAvatar faceId={getAvatarFaceId(person)} label={name} size={96} shareToken={shareToken} />
                              <div className={styles.pairName}>{name}</div>
                              <div className={styles.candidateCount}>
                                {t('photos.personView.photosCount', { count: person.asset_count })}
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </div>
                    <p className={styles.confirmText}>
                      {t(isFace ? 'photos.personView.mergeConfirmFace' : 'photos.personView.mergeConfirm', {
                        from: currentPersonName || t('photos.unknown.face'),
                        into: visiblePhotoPersonName(chosen) || t('photos.unknown.face'),
                      })}
                    </p>
                  </div>
                  <div className={styles.confirmActions}>
                    {/* The focus is on the way back: the Enter that chose the card must not merge as well. */}
                    <button type="button" autoFocus onClick={() => setChosenId(null)} disabled={busy} className="ui-secondary-action">
                      <ArrowLeft size={16} /> {t('photos.personView.mergeBack')}
                    </button>
                    <button type="button" onClick={() => void onMerge(chosen)} disabled={busy} className="ui-primary-action">
                      {busy ? <Loader2 size={16} className="animate-spin" /> : <GitMerge size={16} />}
                      {t('photos.personView.mergeRun')}
                    </button>
                  </div>
                </>
              ) : (
                <>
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
                          const personName = visiblePhotoPersonName(person);
                          const accessibleName = personName || t('photos.unknown.face');
                          return (
                            <button
                              key={person.id}
                              type="button"
                              onClick={() => setChosenId(person.id)}
                              className={styles.candidateCard}
                              aria-label={accessibleName}
                              title={accessibleName}
                            >
                              <FaceThumbnailAvatar faceId={getAvatarFaceId(person)} label={accessibleName} size={72} shareToken={shareToken} />
                              <div className={styles.candidateInfo}>
                                <div className={`ui-text-ellipsis ${styles.candidateName}`}>
                                  {personName || '\u00a0'}
                                </div>
                                <div className={styles.candidateCount}>
                                  {t('photos.personView.photosCount', { count: person.asset_count })}
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
};

export default PersonMergeModal;
