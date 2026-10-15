import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../lib/api';
import useEventCallback from '../../../hooks/useEventCallback';
import { toFiniteNumber } from '../utils/ocrRegions';
import { photoSubjectPath } from '../../Photos/photoRoute';
import type { PreviewPhotoDetail, PreviewPhotoFace, PreviewPhotoPerson } from '../MediaInfoSheet';

interface UsePreviewFaceActionsOptions {
  /** The photo API (`/api/fs/photos`, or the share's): where people and faces are changed. */
  photoApiBase: string;
  /** The file whose faces are shown: its detail is read again after a change. */
  fileUuid: string | null;
  faces: readonly PreviewPhotoFace[];
  /** A shared file is read-only: no face actions at all. */
  enabled: boolean;
  /** Opens a person or face cluster; without it the faces link to the photos tab. */
  onSelectSubject?: (personId: number | null, clusterId: number | null) => void;
  /** The people changed: whatever lists them reads them again. */
  onFacesChanged?: () => void | Promise<void>;
  /** The file's detail as read after a change, for the preview to show at once. */
  onDetailRefreshed: (fileUuid: string, detail: PreviewPhotoDetail) => void;
}

// Same grouping as the People chips in MediaInfoSheet: videos carry one face
// record per sampled frame, so face actions must target every record that
// resolves to the same person/cluster, not just the representative one.
const faceIdentityKey = (face: PreviewPhotoFace): string => (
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
 * photo library's writes, kept here rather than in it (AR-90).
 *
 * Undefined when the file is shared: the sheet then shows faces without actions.
 */
export const usePreviewFaceActions = ({
  photoApiBase,
  fileUuid,
  faces,
  enabled,
  onSelectSubject,
  onFacesChanged,
  onDetailRefreshed,
}: UsePreviewFaceActionsOptions) => {
  const { t } = useTranslation();

  const requestPhotoApi = useEventCallback(async (path: string, init?: RequestInit): Promise<unknown> => {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    const response = await apiFetch(`${photoApiBase}${path}`, { ...init, credentials: 'include', headers });
    if (!response.ok) {
      const message = (await response.text()).trim();
      throw new Error(message || t('preview.mediaInfo.faceActions.actionFailed'));
    }
    if (response.status === 204) return null;
    return response.json();
  });

  const refreshAfterChange = useEventCallback(async () => {
    if (fileUuid) {
      const detail = await requestPhotoApi(`/assets/by-file/${encodeURIComponent(fileUuid)}`) as PreviewPhotoDetail;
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
  const identitySiblings = useEventCallback((face: PreviewPhotoFace): PreviewPhotoFace[] => {
    const targetKey = faceIdentityKey(face);
    const siblings = faces.filter((candidate) => (
      candidate.manual_status !== 'not_a_face'
      && candidate.manual_status !== 'ignored'
      && faceIdentityKey(candidate) === targetKey
    ));
    return siblings.some((candidate) => candidate.id === face.id) ? siblings : [face, ...siblings];
  });

  const moveFace = (faceId: number, targetClusterId: number | null, note: string) => (
    requestPhotoApi(`/faces/${faceId}/move`, {
      method: 'POST',
      body: JSON.stringify({ target_cluster_id: targetClusterId, note }),
    }) as Promise<PreviewPhotoFace>
  );

  const onFaceSelect = useEventCallback((face: PreviewPhotoFace) => {
    const personId = positiveId(face.person_id);
    const clusterId = positiveId(face.effective_cluster_id);
    if (personId == null && clusterId == null) return;
    if (onSelectSubject) {
      onSelectSubject(personId, personId == null ? clusterId : null);
      return;
    }
    // Outside the photos tab: go there. The photos view reads the subject
    // from the URL when the shell's popstate switches the tab.
    const next = photoSubjectPath(personId != null ? { kind: 'person', id: personId } : { kind: 'cluster', id: clusterId as number });
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.pushState(window.history.state, '', next);
    }
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });

  const loadFacePeople = useEventCallback(async (): Promise<PreviewPhotoPerson[]> => {
    const data = await requestPhotoApi('/people');
    return Array.isArray(data) ? data as PreviewPhotoPerson[] : [];
  });

  const onFaceSetName = useEventCallback(async (face: PreviewPhotoFace, name: string) => {
    if (face.person_id != null) {
      await requestPhotoApi(`/people/${face.person_id}`, {
        method: 'PATCH',
        body: JSON.stringify({ display_name: name }),
      });
    } else {
      if (face.effective_cluster_id == null) throw new Error(t('preview.mediaInfo.faceActions.noCluster'));
      await requestPhotoApi('/people', {
        method: 'POST',
        body: JSON.stringify({ display_name: name, aliases: [], cluster_ids: [face.effective_cluster_id] }),
      });
    }
    await refreshAfterChange();
  });

  const onFaceMarkNotFace = useEventCallback(async (face: PreviewPhotoFace) => {
    for (const target of identitySiblings(face)) {
      await requestPhotoApi(`/faces/${target.id}/not-a-face`, {
        method: 'POST',
        body: JSON.stringify({ note: 'full_preview_not_a_face' }),
      });
    }
    await refreshAfterChange();
  });

  const onFaceMoveToPerson = useEventCallback(async (face: PreviewPhotoFace, person: PreviewPhotoPerson) => {
    const [firstFace, ...restFaces] = identitySiblings(face);
    let targetClusterId: number | null = person.primary_cluster_id ?? person.cluster_ids[0] ?? null;
    if (targetClusterId == null) {
      // The person has no cluster yet: the face's own new cluster becomes theirs.
      const moved = await moveFace(firstFace.id, null, 'full_preview_reassigned');
      targetClusterId = moved.effective_cluster_id ?? null;
      if (targetClusterId == null) throw new Error(t('preview.mediaInfo.faceActions.noCluster'));
      await requestPhotoApi(`/face-clusters/${targetClusterId}/person`, {
        method: 'POST',
        body: JSON.stringify({ person_id: person.id, relation: 'confirmed' }),
      });
    } else {
      await moveFace(firstFace.id, targetClusterId, 'full_preview_reassigned');
    }
    for (const target of restFaces) await moveFace(target.id, targetClusterId, 'full_preview_reassigned');
    await refreshAfterChange();
  });

  const onFaceUnassign = useEventCallback(async (face: PreviewPhotoFace) => {
    const [firstFace, ...restFaces] = identitySiblings(face);
    const moved = await moveFace(firstFace.id, null, 'full_preview_unassigned');
    // Keep the sibling frame records together in the newly created cluster
    // instead of scattering them into one singleton cluster each.
    const newClusterId = moved.effective_cluster_id ?? null;
    for (const target of restFaces) await moveFace(target.id, newClusterId, 'full_preview_unassigned');
    await refreshAfterChange();
  });

  return useMemo(() => (enabled
    ? { onFaceSelect, onFaceSetName, onFaceMarkNotFace, onFaceMoveToPerson, onFaceUnassign, loadFacePeople }
    : undefined
  ), [enabled, loadFacePeople, onFaceMarkNotFace, onFaceMoveToPerson, onFaceSelect, onFaceSetName, onFaceUnassign]);
};
