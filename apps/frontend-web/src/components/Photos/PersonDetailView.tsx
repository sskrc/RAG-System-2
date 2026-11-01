import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, GitMerge, Image as ImageIcon, Loader2, Trash2 } from 'lucide-react';
import { apiClient, apiUrl, routes } from '../../lib/api';
import ConfirmDialog from '@rag-system/ui-kit/components/ConfirmDialog';
import OverlayScrollbar from '@rag-system/ui-kit/components/OverlayScrollbar';
import { isImeComposing } from '@rag-system/ui-kit/utils/ime';
import EmptyState from './EmptyState';
import FaceThumbnailAvatar from './FaceThumbnailAvatar';
import InfiniteScrollSentinel from './InfiniteScrollSentinel';
import PersonMergeModal from './PersonMergeModal';
import PhotoAssetTile from './PhotoAssetTile';
import { readError, type PhotoAsset } from './photoShared';
import { PHOTO_PAGE_SIZE, upsertPhotoAsset } from './photoGallery';
import { visiblePhotoPersonName, type FaceCluster, type PhotoPerson } from './photoTypes';
import type { PhotoSubject } from './photoRoute';
import { patchAssetIn, usePhotoAssetPatches, usePhotoEvents } from './photoEvents';
import { LIVE_RELOAD, photoAssetsPage, usePagedPhotoQuery } from './utils/usePagedPhotoQuery';
import styles from './PersonDetailView.module.css';
import { assignClusterToPerson, createPerson, deletePerson, mergePerson, patchPerson } from './photoPeopleApi';

interface PersonDetailViewProps {
  subject: PhotoSubject;
  /**
   * The person, or the face cluster drawn as one. Null while the people are
   * still being read: the photos load meanwhile and the card waits.
   */
  person: PhotoPerson | null;
  /** The face cluster, when the subject is one: naming it makes it a person. */
  cluster: FaceCluster | null;
  /** Everyone, for the merge dialog. */
  people: PhotoPerson[];
  shareToken?: string;
  canEdit: boolean;
  gridColumns: string;
  scrollRef: React.RefObject<HTMLElement | null>;
  faceIdOf: (person: PhotoPerson) => number | null;
  /** The subject became another one in place: a cluster named, a person merged into someone. */
  onRetarget: (subject: PhotoSubject) => void;
  onPeopleReload: () => Promise<void>;
  onError: (message: string | null) => void;
}

/**
 * A person's or face cluster's page: the name (to edit, or to merge into
 * someone else) and their photos, paged like the timeline.
 *
 * Mounted with the subject as its key, so the name being typed, the merge
 * dialog and the photo list belong to one subject.
 */
const PersonDetailView: React.FC<PersonDetailViewProps> = ({
  subject,
  person,
  cluster,
  people,
  shareToken,
  canEdit,
  gridColumns,
  scrollRef,
  faceIdOf,
  onRetarget,
  onPeopleReload,
  onError,
}) => {
  const { t } = useTranslation();
  const isClusterView = subject.kind === 'cluster';
  // What the name field starts from: the person's name, or the name a cluster
  // was given. It follows the record (a rename elsewhere) until the user types.
  const recordName = isClusterView ? cluster?.person_name ?? '' : (person ? visiblePhotoPersonName(person) : '');
  const [nameDraft, setNameDraft] = useState(recordName);
  const [nameBase, setNameBase] = useState(recordName);
  if (nameBase !== recordName) {
    setNameBase(recordName);
    if (nameDraft === nameBase) setNameDraft(recordName);
  }
  const [nameSaving, setNameSaving] = useState(false);
  const nameSavingRef = useRef(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState<number | null>(null);
  const [mergeSearch, setMergeSearch] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);

  // The photos, paged like the timeline (PA-238: this was one request of 300
  // and nothing after it). This view is keyed by the subject, so a slow answer
  // for the one opened before cannot land here (PA-277).
  const photos = usePagedPhotoQuery<PhotoAsset>({
    key: `${subject.kind}:${subject.id}`,
    pageSize: PHOTO_PAGE_SIZE,
    fetchPage: async (offset, signal) => {
      const { data } = await apiClient.post(apiUrl(routes.photoSearch, { share: shareToken }), {
        limit: PHOTO_PAGE_SIZE,
        offset,
        ...(subject.kind === 'person' ? { person_groups: [[subject.id]] } : { cluster_ids: [subject.id] }),
      }, { signal });
      return photoAssetsPage(data, offset);
    },
    onStart: () => onError(null),
    onError: (e) => onError(readError(e, t('photos.errors.loadAssets'))),
  });
  const assets = photos.items;
  const { reload: reloadPhotos, setItems: setAssets } = photos;

  usePhotoEvents((batch) => {
    if (batch.anyDeleted) setAssets((prev) => prev.filter((asset) => !batch.isDeleted(asset)));
    if (
      batch.has('assets_moved')
      || batch.has('derivatives_invalidated')
      || batch.anyDeleted
      || batch.has('people_changed')
    ) {
      reloadPhotos(LIVE_RELOAD);
      return;
    }
    if (batch.changedAssetIds.size === 0) return;
    void batch.details().then((details) => setAssets((prev) => {
      let next = prev;
      for (const [assetId, detail] of details) {
        next = detail === 'gone'
          ? next.filter((asset) => asset.id !== assetId)
          : upsertPhotoAsset(next, detail.asset, undefined, true);
      }
      return next;
    }));
  });

  usePhotoAssetPatches((patch) => setAssets((prev) => patchAssetIn(prev, patch)));

  // The people are read again before the page moves to the person a cluster
  // became: moved first, the page had no record for a moment and showed the
  // gallery in between.
  const saveName = async () => {
    if (!canEdit || !person || nameSavingRef.current) return;
    const nextName = nameDraft.trim();
    if (!nextName) return;
    if (!isClusterView && nextName === person.display_name.trim()) return;
    if (isClusterView && nextName === cluster?.person_name?.trim()) return;
    // A second Enter while the first is out would name a face cluster twice,
    // making two people (PA-282).
    nameSavingRef.current = true;
    setNameSaving(true);
    onError(null);
    try {
      if (!isClusterView) {
        const renamed = await patchPerson(subject.id, { display_name: nextName });
        setNameDraft(renamed.display_name || nextName);
        await onPeopleReload();
      } else if (cluster) {
        const created = await createPerson({ display_name: nextName, cluster_ids: [cluster.id] });
        await onPeopleReload();
        onRetarget({ kind: 'person', id: created.id });
      }
    } catch (e: unknown) {
      onError(readError(e, isClusterView ? t('photos.errors.createPerson') : t('photos.errors.updatePerson')));
    } finally {
      nameSavingRef.current = false;
      setNameSaving(false);
    }
  };

  const openMerge = () => {
    if (!canEdit || !person) return;
    setMergeSearch('');
    setMergeTargetId(null);
    setMergeOpen(true);
  };

  const mergeInto = async (target: PhotoPerson) => {
    if (!canEdit || !person) return;
    if (!isClusterView && target.id === subject.id) return;
    setMergeTargetId(target.id);
    onError(null);
    try {
      const kept = isClusterView
        ? await assignClusterToPerson(subject.id, { person_id: target.id })
        : await mergePerson(subject.id, target.id);
      setMergeOpen(false);
      await onPeopleReload();
      onRetarget({ kind: 'person', id: kept.id });
    } catch (e: unknown) {
      onError(readError(e, isClusterView ? t('photos.errors.assignCluster') : t('photos.errors.mergePeople')));
    } finally {
      setMergeTargetId(null);
    }
  };

  // A person with no face cluster left (a merge or a move of faces emptied it) can go.
  // The server lists such a person only to its creator and to admins, and answers the
  // delete for no one else (SE-1, 46d), so the button is for the person the list shows
  // with no cluster, in the gallery and not in a share.
  const canDelete = canEdit && !isClusterView && person !== null && person.cluster_ids.length === 0;

  const removePerson = async () => {
    if (!canDelete) return;
    onError(null);
    try {
      await deletePerson(subject.id);
      // The person is gone from the people read again, and the page falls back to the grid.
      await onPeopleReload();
    } catch (e: unknown) {
      onError(readError(e, t('photos.errors.deletePerson')));
    } finally {
      setDeleteOpen(false);
    }
  };

  const personName = person ? visiblePhotoPersonName(person) : '';
  const accessibleName = personName || t('photos.unknown.face');

  return (
    <>
      <div className={`photo-view-body ${styles.viewBody}`}>
        <main className={`photo-view-scroll ui-oscroll ${styles.viewScroll}`} ref={scrollRef}>
          {person ? (
            <section className={`glass ${styles.personCard}`}>
              <div className={styles.identityRow}>
                <div className={styles.identity}>
                  <FaceThumbnailAvatar
                    faceId={faceIdOf(person)}
                    label={accessibleName}
                    size={80}
                    shareToken={shareToken}
                  />
                  <div className={styles.nameColumn}>
                    <div className={styles.nameLabel}>
                      {isClusterView ? t('photos.personView.clusterName') : t('photos.personView.name')}
                    </div>
                    {canEdit ? (
                      <div className={styles.nameEditor}>
                        <input
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          onKeyDown={(e) => {
                            // The Enter that confirms a conversion is not "save" (PA-282).
                            if (e.key === 'Enter' && !isImeComposing(e)) {
                              e.preventDefault();
                              void saveName();
                            }
                          }}
                          className="glass-input"
                          placeholder={t('photos.placeholders.name')}
                        />
                        <div className={styles.nameActions}>
                          <button
                            onClick={openMerge}
                            disabled={isClusterView ? people.length === 0 : people.length <= 1}
                            className={`ui-secondary-action ${styles.nameActionButton}`}
                          >
                            <GitMerge size={16} />
                            {isClusterView
                              ? t('photos.personView.assignToPerson')
                              : t('photos.personView.merge')}
                          </button>
                          {canDelete && (
                            <button
                              onClick={() => setDeleteOpen(true)}
                              className={`ui-secondary-action ${styles.nameActionButton}`}
                            >
                              <Trash2 size={16} />
                              {t('photos.personView.deleteEmpty')}
                            </button>
                          )}
                          <button
                            onClick={() => void saveName()}
                            disabled={nameSaving || !nameDraft.trim() || nameDraft.trim() === person.display_name.trim()}
                            className={`ui-primary-action ${styles.nameActionButton}`}
                          >
                            {nameSaving ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                            {isClusterView ? t('photos.personView.addAsPerson') : t('common.save')}
                          </button>
                        </div>
                        {isClusterView && (
                          <p className={styles.nameHint}>{t('photos.personView.clusterHint')}</p>
                        )}
                      </div>
                    ) : (
                      <div className={`glass ${styles.nameReadonly}`} title={accessibleName}>
                        {personName || ' '}
                      </div>
                    )}
                  </div>
                </div>
              </div>

            </section>
          ) : (
            <section className={`glass ${styles.personCard}`}>
              <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('common.loading')} />
            </section>
          )}

          <section className={`glass ${styles.personPhotos}`}>
            <div className={styles.personPhotosHeader}>
              <strong className={styles.personPhotosTitle}>{t('photos.personView.photosTitle')}</strong>
              <span className={styles.personPhotosCount}>
                {/* While pages remain, what is loaded is not the total. */}
                {t('photos.personView.photosCount', {
                  count: photos.hasMore ? Math.max(person?.asset_count ?? 0, assets.length) : assets.length,
                })}
              </span>
            </div>
            {photos.loading && assets.length === 0 ? (
              <EmptyState icon={<Loader2 size={22} className="animate-spin" />} label={t('photos.loading.photos')} />
            ) : assets.length === 0 && !photos.hasMore ? (
              <EmptyState icon={<ImageIcon size={42} />} label={t('photos.personView.noPhotos')} />
            ) : (
              <>
                <div className={`photo-person-grid ${styles.photoGrid}`} style={{ gridTemplateColumns: gridColumns }}>
                  {assets.map((asset) => <PhotoAssetTile key={asset.id} asset={asset} items={assets} />)}
                </div>
                <InfiniteScrollSentinel
                  active={photos.hasMore && !photos.loading}
                  loading={photos.loadingMore}
                  observeKey={photos.requestCount}
                  rootRef={scrollRef}
                  onLoadMore={photos.loadMore}
                />
              </>
            )}
          </section>
        </main>
        <OverlayScrollbar targetRef={scrollRef} />
      </div>

      <ConfirmDialog
        isOpen={deleteOpen && canDelete}
        onClose={() => setDeleteOpen(false)}
        onConfirm={removePerson}
        icon={<Trash2 size={24} />}
        title={t('photos.personView.deleteEmpty')}
        message={
          <>
            <strong>{accessibleName}</strong>
            <br />
            {t('photos.personView.deleteEmptyHint')}
          </>
        }
      />

      {canEdit && (
        <PersonMergeModal
          isOpen={mergeOpen && person !== null}
          currentPerson={person}
          people={people}
          search={mergeSearch}
          onSearchChange={setMergeSearch}
          onClose={() => setMergeOpen(false)}
          onMerge={mergeInto}
          getAvatarFaceId={faceIdOf}
          busyTargetId={mergeTargetId}
          shareToken={shareToken}
        />
      )}
    </>
  );
};

export default PersonDetailView;
