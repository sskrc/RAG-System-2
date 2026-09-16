import React, { useEffect, useMemo } from 'react';
import { GitMerge, Loader2, Search, Users, X } from 'lucide-react';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import type { PhotoPerson } from './photoTypes';
import { visiblePhotoPersonName } from './photoTypes';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';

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
  isMobile: boolean;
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
  isMobile,
  apiBasePath,
}) => {
  const { t } = useTranslation();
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

  const cardGridColumns = isMobile
    ? 'repeat(auto-fill, minmax(128px, 1fr))'
    : 'repeat(auto-fill, minmax(164px, 1fr))';

  return createPortal(
    <AnimatePresence>
      {isOpen && currentPerson && (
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
                maxWidth: '980px',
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
                  padding: 'var(--space-7) var(--space-8)',
                  borderBottom: '1px solid var(--border-color)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 'var(--space-5)',
                  background: 'var(--surface-color)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', minWidth: 0 }}>
                  <div
                    style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: 'var(--radius-2)',
                      background: 'linear-gradient(135deg, var(--accent-secondary), var(--info-solid))',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--on-solid)',
                      flex: '0 0 auto',
                    }}
                  >
                    <GitMerge size={18} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: 'var(--text-4)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                      {t('photos.personView.mergeWindowTitle', 'Merge into existing person')}
                    </h3>
                    <div className="ui-text-ellipsis" style={{ marginTop: 'var(--space-1)', fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                      {t('photos.personView.mergeWindowSubtitle', {
                        name: currentPersonName || t('photos.unknown.face', 'Unknown face'),
                        defaultValue: 'Choose a person to merge {{name}} into',
                      })}
                    </div>
                  </div>
                </div>
                <button
                  onClick={onClose}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    padding: 'var(--space-2)',
                    flex: '0 0 auto',
                  }}
                  aria-label={t('common.close', 'Close')}
                  title={t('common.close', 'Close')}
                >
                  <X size={20} />
                </button>
              </div>

              <div style={{ padding: 'var(--space-7) var(--space-8) 0', borderBottom: '1px solid var(--border-color)' }}>
                <div style={{ position: 'relative', marginBottom: 'var(--space-6)' }}>
                  <Search size={16} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    value={search}
                    onChange={(e) => onSearchChange(e.target.value)}
                    className="glass-input"
                    placeholder={t('photos.personView.mergeSearch', 'Search people')}
                    style={{
                      paddingLeft: 'var(--space-9)',
                      background: 'var(--surface-hover)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 'var(--space-6) var(--space-8) var(--space-8)' }}>
                {candidates.length === 0 ? (
                  <div
                    className="glass"
                    style={{
                      minHeight: '240px',
                      borderRadius: 'var(--radius-3)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 'var(--space-4)',
                      color: 'var(--text-secondary)',
                      border: '1px dashed var(--border-color)',
                    }}
                  >
                    <Users size={32} />
                    <div>{t('photos.personView.mergeEmpty', 'No matching people')}</div>
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: cardGridColumns, gap: 'var(--space-5)' }}>
                    {candidates.map((person) => {
                      const busy = busyTargetId === person.id;
                      const personName = visiblePhotoPersonName(person);
                      const accessibleName = personName || t('photos.unknown.face', 'Unknown face');
                      return (
                        <button
                          key={person.id}
                          type="button"
                          onClick={() => void onMerge(person)}
                          disabled={busyTargetId !== null}
                          style={{
                            border: busy ? '1px solid var(--info-border)' : '1px solid var(--border-color)',
                            background: busy ? 'var(--info-soft)' : 'var(--surface-hover)',
                            borderRadius: 'var(--radius-4)',
                            padding: 'var(--space-6) var(--space-5)',
                            cursor: busyTargetId !== null ? 'wait' : 'pointer',
                            color: 'var(--text-primary)',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 'var(--space-4)',
                            minHeight: '162px',
                            transition: 'all var(--duration-base) var(--ease-standard)',
                            textAlign: 'center',
                          }}
                          aria-label={accessibleName}
                          title={accessibleName}
                        >
                          <FaceThumbnailAvatar faceId={getAvatarFaceId(person)} label={accessibleName} size={72} apiBasePath={apiBasePath} />
                          <div style={{ width: '100%', minWidth: 0 }}>
                            <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-tight)' }}>
                              {personName || '\u00a0'}
                            </div>
                            <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-secondary)' }}>
                              {t('photos.personView.photosCount', { count: person.asset_count, defaultValue: '{{count}} photos' })}
                            </div>
                          </div>
                          {busy && <Loader2 size={16} className="animate-spin" style={{ color: 'var(--text-secondary)' }} />}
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
