import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { errorMessage } from '../../../lib/api';
import useEventCallback from '@rag-system/ui-kit/hooks/useEventCallback';
import { navigate } from '../../../router';
import { toFiniteNumber } from '../utils/ocrRegions';
import { photoSubjectPath } from '../../Photos/photoRoute';
import type { PhotoAssetDetail, PhotoFace, PhotoPerson } from '../../Photos/photoTypes';
import * as peopleApi from '../../Photos/photoPeopleApi';

interface UsePreviewFaceActionsOptions {
  /** The file whose faces are shown: its detail is read again after a change. */
  fileUuid: string | null;
  faces: readonly PhotoFace[];
  /** A shared file is read-only: no face actions at all. */
  enabled: boolean;
  /** Opens a person or face cluster; without it the faces link to the photos tab. */
  onSelectSubject?: (personId: number | null, clusterId: number | null) => void;
  /** The people changed: whatever lists them reads them again. */
  onFacesChanged?: () => void | Promise<void>;
  /** The file's detail as read after a change, for the preview to show at once. */
  onDetailRefreshed: (fileUuid: string, detail: PhotoAssetDetail) => void;
}

// Same grouping as the People chips in MediaInfoSheet: videos carry one face
// record per sampled frame, so face actions must target every record that
// resolves to the same person/cluster, not just the representative one.
const faceIdentityKey = (face: PhotoFace): string => (
  face.person_id != null
    ? `person:${face.person_id}`
    : face.effective_cluster_id != null
      ? `cluster:${face.effective_cluster_id}`
      : `face:${face.id}`
);

const positiveId = (value: unknown): number | null => {
  const id = toFiniteNumber(value);
  return id != null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * What the info sheet can do with a face in the preview: open the person,
 * name them, say it is not a face, move it to someone else, take it off its
 * person. The preview is the file viewer for every file type; these are the
 * photo library's writes, kept here rather than in it, through the gallery's
 * own calls (photoPeopleApi.ts, AR-90).
 *
 * Undefined when the file is shared: the sheet then shows faces without actions.
 */
export const usePreviewFaceActions = ({
  fileUuid,
  faces,
  enabled,
  onSelectSubject,
  onFacesChanged,
  onDetailRefreshed,
}: UsePreviewFaceActionsOptions) => {
  const { t } = useTranslation();

  /** The server's reason (or the sheet's own words) as the error the sheet shows. */
  const withActionError = async <T,>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error: unknown) {
      throw new Error(errorMessage(error, t('preview.mediaInfo.faceActions.actionFailed')));
    }
  };

  const refreshAfterChange = useEventCallback(async () => {
    if (fileUuid) {
      const detail = await withActionError(() => peopleApi.assetByFile(fileUuid));
      onDetailRefreshed(fileUuid, detail);
    }
    if (onFacesChanged) {
      try {
        await onFacesChanged();
      } catch {
        // The preview detail is already refreshed; background consumers may catch up via SSE.
      }
    }
  });

  /** Every live face record of the same person or cluster as `face`, `face` first if it is not among them. */
  const identitySiblings = useEventCallback((face: PhotoFace): PhotoFace[] => {
    const targetKey = faceIdentityKey(face);
    const siblings = faces.filter((candidate) => candidate.counted && faceIdentityKey(candidate) === targetKey);
    return siblings.some((candidate) => candidate.id === face.id) ? siblings : [face, ...siblings];
  });

  const moveFace = (faceId: number, targetClusterId: number | null) => (
    withActionError(() => peopleApi.moveFace(faceId, targetClusterId))
  );

  const onFaceSelect = useEventCallback((face: PhotoFace) => {
    const personId = positiveId(face.person_id);
    const clusterId = positiveId(face.effective_cluster_id);
    if (personId == null && clusterId == null) return;
    if (onSelectSubject) {
      onSelectSubject(personId, personId == null ? clusterId : null);
      return;
    }
    // Outside the photos tab: go there. The shell follows the URL to the
    // photos page, which reads the subject from it.
    navigate(photoSubjectPath(personId != null ? { kind: 'person', id: personId } : { kind: 'cluster', id: clusterId as number }));
  });

  const loadFacePeople = useEventCallback(async (): Promise<PhotoPerson[]> => {
    return withActionError(() => peopleApi.listPeople());
  });

  const onFaceSetName = useEventCallback(async (face: PhotoFace, name: string) => {
    const personId = face.person_id;
    const clusterId = face.effective_cluster_id;
    if (personId != null) {
      await withActionError(() => peopleApi.patchPerson(personId, { display_name: name }));
    } else {
      if (clusterId == null) throw new Error(t('preview.mediaInfo.faceActions.noCluster'));
      await withActionError(() => peopleApi.createPerson({ display_name: name, cluster_ids: [clusterId] }));
    }
    await refreshAfterChange();
  });

  const onFaceMarkNotFace = useEventCallback(async (face: PhotoFace) => {
    for (const target of identitySiblings(face)) {
      await withActionError(() => peopleApi.markNotAFace(target.id));
    }
    await refreshAfterChange();
  });

  const onFaceMoveToPerson = useEventCallback(async (face: PhotoFace, person: PhotoPerson) => {
    const [firstFace, ...restFaces] = identitySiblings(face);
    let targetClusterId: number | null = person.primary_cluster_id ?? person.cluster_ids[0] ?? null;
    if (targetClusterId == null) {
      // The person has no cluster yet: the face's own new cluster becomes theirs.
      const moved = await moveFace(firstFace.id, null);
      targetClusterId = moved.effective_cluster_id ?? null;
      if (targetClusterId == null) throw new Error(t('preview.mediaInfo.faceActions.noCluster'));
      const clusterId = targetClusterId;
      await withActionError(() => peopleApi.assignClusterToPerson(clusterId, { person_id: person.id }));
    } else {
      await moveFace(firstFace.id, targetClusterId);
    }
    for (const target of restFaces) await moveFace(target.id, targetClusterId);
    await refreshAfterChange();
  });

  const onFaceUnassign = useEventCallback(async (face: PhotoFace) => {
    const [firstFace, ...restFaces] = identitySiblings(face);
    const moved = await moveFace(firstFace.id, null);
    // Keep the sibling frame records together in the newly created cluster
    // instead of scattering them into one singleton cluster each.
    const newClusterId = moved.effective_cluster_id ?? null;
    for (const target of restFaces) await moveFace(target.id, newClusterId);
    await refreshAfterChange();
  });

  return useMemo(() => (enabled
    ? { onFaceSelect, onFaceSetName, onFaceMarkNotFace, onFaceMoveToPerson, onFaceUnassign, loadFacePeople }
    : undefined
  ), [enabled, loadFacePeople, onFaceMarkNotFace, onFaceMoveToPerson, onFaceSelect, onFaceSetName, onFaceUnassign]);
};
