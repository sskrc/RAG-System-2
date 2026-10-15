import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, Folder, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { useModalLayer } from '../../hooks/useModalLayer';
import useEventCallback from '../../hooks/useEventCallback';
import { isImeComposing } from '../../utils/ime';
import type { PersonGroup } from './peopleTypes';
import styles from './PersonFolderDialog.module.css';

interface PersonFolderDialogProps {
  group: PersonGroup;
  memberCount: number;
  canEdit: boolean;
  /** A rename, delete or move is being saved. */
  busy: boolean;
  /** A person is being dragged; a click on the backdrop then is the drag's, not "close". */
  dragging: boolean;
  /** The person dragged out of this folder is outside the sheet: letting go takes them out. */
  dragOutside: boolean;
  /** The sheet, for the drag to tell when the pointer leaves it. */
  sheetRef: React.Ref<HTMLDivElement>;
  /** What went wrong with the last change. Shown here too: the page's own banner is under the backdrop. */
  error: string | null;
  onClose: () => void;
  /** Saves the new name; resolves false when it failed (the error says why). */
  onRename: (name: string) => Promise<boolean>;
  onDelete: () => void;
  /** The member tiles. */
  children: React.ReactNode;
}

/**
 * An open person folder: its members, renaming it and deleting it.
 *
 * Mounted with the folder's id as its key, so the name being typed and the
 * delete confirmation belong to one folder: opening another folder, going
 * Back or closing it starts them over. Escape closes the innermost thing that
 * is open — the confirmation, then the rename, then the folder — and does
 * nothing while a change is saving or while the IME is converting.
 */
const PersonFolderDialog: React.FC<PersonFolderDialogProps> = ({
  group,
  memberCount,
  canEdit,
  busy,
  dragging,
  dragOutside,
  sheetRef,
  error,
  onClose,
  onRename,
  onDelete,
  children,
}) => {
  const { t } = useTranslation();
  const folderLayerRef = useModalLayer();
  const deleteConfirmLayerRef = useModalLayer();
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const startRename = () => {
    if (!canEdit || busy) return;
    setNameDraft(group.name);
    setRenaming(true);
  };

  const cancelRename = () => {
    if (busy) return;
    setRenaming(false);
    setNameDraft('');
  };

  const saveName = async () => {
    if (!renaming || busy) return;
    const nextName = nameDraft.trim();
    if (!nextName) return;
    if (nextName === group.name) {
      cancelRename();
      return;
    }
    if (await onRename(nextName)) {
      setRenaming(false);
      setNameDraft('');
    }
  };

  const handleEscape = useEventCallback((event: KeyboardEvent) => {
    // Escape that cancels a conversion in the name field is not "close".
    if (event.key !== 'Escape' || busy || isImeComposing(event)) return;
    if (deleteConfirmOpen) {
      setDeleteConfirmOpen(false);
    } else if (renaming) {
      setRenaming(false);
      setNameDraft('');
    } else {
      onClose();
    }
  });

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape);
    };
  }, [handleEscape]);

  return (
    <>
      <div
        className={`modal-backdrop modal-backdrop--center ${styles.folderBackdrop}`}
        ref={folderLayerRef}
        role="dialog"
        aria-modal="true"
        aria-label={group.name}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !dragging && !busy) onClose();
        }}
      >
        <div
          ref={sheetRef}
          className={`modal-sheet ${styles.folderSheet} ${dragOutside ? styles.folderSheetDragOutside : styles.folderSheetIdle}`}
        >
          <div className={`people-sheet-header ${styles.folderHeader}`}>
            <div className={styles.folderHeaderMain}>
              <button
                type="button"
                onClick={() => !busy && onClose()}
                disabled={busy}
                aria-label={t('photos.peopleWorkspace.groups.back')}
                title={t('photos.peopleWorkspace.groups.back')}
                className={`${styles.backButton} ${busy ? styles.backButtonBusy : styles.backButtonReady}`}
              >
                <ArrowLeft size={18} />
              </button>
              <span className={styles.folderIcon}>
                <Folder size={18} />
              </span>
              <div className={styles.folderTitleBlock}>
                {renaming ? (
                  <div className={styles.renameRow}>
                    <input
                      type="text"
                      value={nameDraft}
                      autoFocus
                      maxLength={100}
                      aria-label={t('photos.peopleWorkspace.groups.name')}
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        // Enter / Escape that confirm or cancel a
                        // conversion are the IME's, not "save" / "cancel" (PA-282).
                        if (isImeComposing(event)) return;
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void saveName();
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          event.stopPropagation();
                          cancelRename();
                        }
                      }}
                      disabled={busy}
                      className={styles.renameInput}
                    />
                    <button
                      type="button"
                      onClick={() => void saveName()}
                      disabled={busy || !nameDraft.trim()}
                      aria-label={t('common.save')}
                      title={t('common.save')}
                      className={`${styles.renameSaveButton} ${(busy || !nameDraft.trim()) ? styles.renameSaveButtonDisabled : styles.renameSaveButtonEnabled}`}
                    >
                      <Check size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={cancelRename}
                      disabled={busy}
                      aria-label={t('common.cancel')}
                      title={t('common.cancel')}
                      className={`${styles.renameCancelButton} ${busy ? styles.renameCancelButtonBusy : styles.renameCancelButtonReady}`}
                    >
                      <X size={15} />
                    </button>
                  </div>
                ) : (
                  <div className={styles.folderTitleRow}>
                    <h3 className={`ui-text-ellipsis ${styles.folderTitle}`}>
                      {group.name}
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={startRename}
                        disabled={busy}
                        aria-label={t('common.rename')}
                        title={t('common.rename')}
                        className={`${styles.renameButton} ${busy ? styles.renameButtonBusy : styles.renameButtonReady}`}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                  </div>
                )}
                <span className={styles.folderMemberCount}>
                  {t('photos.peopleWorkspace.groups.memberCount', { count: memberCount })}
                </span>
              </div>
            </div>
            <div className={styles.folderActions}>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => setDeleteConfirmOpen(true)}
                  disabled={busy}
                  aria-label={t('common.delete')}
                  title={t('common.delete')}
                  className={`${styles.folderDeleteButton} ${busy ? styles.folderDeleteButtonBusy : styles.folderDeleteButtonReady}`}
                >
                  <Trash2 size={16} />
                  <span>{t('common.delete')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => !busy && onClose()}
                disabled={busy}
                aria-label={t('common.close')}
                title={t('common.close')}
                className={`${styles.closeButton} ${busy ? styles.closeButtonBusy : styles.closeButtonReady}`}
              >
                <X size={20} />
              </button>
            </div>
          </div>

          {error && (
            <div role="alert" className={styles.folderError}>
              {error}
            </div>
          )}

          <div className={`people-group-body ${styles.folderBody}`}>
            {memberCount > 0 ? (
              <div className={`people-member-grid ${styles.folderMemberGrid}`}>
                {children}
              </div>
            ) : (
              <div className={`people-member-empty ${styles.folderEmpty}`}>
                <span className={styles.emptyMessage}>
                  <Folder size={42} />
                  {t('photos.peopleWorkspace.overview.emptyFolder')}
                </span>
              </div>
            )}
          </div>
        </div>
        {dragOutside && (
          <div className={styles.releaseOutsideHint}>
            {t('photos.peopleWorkspace.overview.releaseOutside')}
          </div>
        )}
      </div>

      {deleteConfirmOpen && (
        <div
          className={`modal-backdrop modal-backdrop--center ${styles.deleteConfirmBackdrop}`}
          ref={deleteConfirmLayerRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="people-group-delete-title"
          aria-describedby="people-group-delete-description"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setDeleteConfirmOpen(false);
          }}
        >
          <div className={`modal-content people-dialog-card ${styles.deleteConfirmCard}`}>
            <div className={styles.deleteConfirmBody}>
              <span className={styles.deleteConfirmIcon}>
                <Trash2 size={24} />
              </span>
              <div>
                <h3 id="people-group-delete-title" className={styles.deleteConfirmTitle}>
                  {t('photos.peopleWorkspace.groups.deleteTitle')}
                </h3>
                <p id="people-group-delete-description" className={styles.deleteConfirmText}>
                  {t('photos.peopleWorkspace.groups.deleteConfirm', { name: group.name })}
                </p>
              </div>
              <div className={styles.deleteConfirmActions}>
                <button
                  type="button"
                  className={`ui-secondary-action ${styles.deleteConfirmCancel}`}
                  autoFocus
                  onClick={() => setDeleteConfirmOpen(false)}
                  disabled={busy}
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={onDelete}
                  disabled={busy}
                  className={`${styles.deleteConfirmButton} ${busy ? styles.deleteConfirmButtonBusy : styles.deleteConfirmButtonReady}`}
                >
                  {busy
                    ? <Loader2 size={16} className="animate-spin" />
                    : <Trash2 size={16} />}
                  {t('common.delete')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default PersonFolderDialog;
