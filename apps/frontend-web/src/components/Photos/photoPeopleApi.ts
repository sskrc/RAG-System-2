import { apiClient, apiUrl, routes } from '../../lib/api';
import type {
    AssignClusterRequest,
    CreatePersonGroupRequest,
    CreatePersonRequest,
    FaceClusterPage,
    PatchPersonGroupRequest,
    PatchPersonRequest,
    PhotoAssetDetailResponse,
    PhotoAssetFace,
    PhotoPerson,
    PhotoFaceCluster,
    PhotoPersonGroup,
} from '../../types/api.generated';

/**
 * The people and faces of the gallery: the one module that calls their
 * routes, for the photos view and the file preview's faces alike
 * (AR-90, frontend-structure-followups-2026-10-15.md D1). The preview
 * called them with `apiFetch` and its own error text, the people pages with
 * `apiClient`, each with its own idea of the bodies. Bodies and answers are
 * the backend's types (api.generated.ts); a failure is an `ApiError`.
 *
 * Reads take `share` where a share's visitor can read them too.
 */

export const listPeople = async (share?: string): Promise<PhotoPerson[]> => {
    const { data } = await apiClient.get<PhotoPerson[]>(apiUrl(routes.photoPeople, { share }));
    return Array.isArray(data) ? data : [];
};

/** One page of the face clusters (`next_offset` counts rows read, PA-59). */
export const listFaceClusters = async (offset: number, limit: number, share?: string): Promise<FaceClusterPage<PhotoFaceCluster>> => {
    const { data } = await apiClient.get<FaceClusterPage<PhotoFaceCluster>>(apiUrl(routes.photoFaceClusters, { share, query: { limit, offset } }));
    return data;
};

/** A photo and its faces, found by its file. */
export const assetByFile = async (fileUuid: string, share?: string): Promise<PhotoAssetDetailResponse> => {
    const { data } = await apiClient.get<PhotoAssetDetailResponse>(apiUrl(routes.photoAssetByFile, { uuid: fileUuid }, { share }));
    return data;
};

/** A new person, from clusters (a name, or the cluster's key as an unnamed one). */
export const createPerson = async (request: CreatePersonRequest): Promise<PhotoPerson> => {
    const { data } = await apiClient.post<PhotoPerson>(apiUrl(routes.photoPeople), request);
    return data;
};

export const patchPerson = async (personId: number, request: PatchPersonRequest): Promise<PhotoPerson> => {
    const { data } = await apiClient.patch<PhotoPerson>(apiUrl(routes.photoPerson, { id: personId }), request);
    return data;
};

/**
 * A person with no face cluster left goes. The server answers 404 for anyone but its
 * creator and an admin (who are the only ones who are shown such a person), and 409
 * for a person that still has faces.
 */
export const deletePerson = async (personId: number): Promise<void> => {
    await apiClient.delete(apiUrl(routes.photoPerson, { id: personId }));
};

/** `personId` goes into `targetPersonId`; the answer is the person that is left. */
export const mergePerson = async (personId: number, targetPersonId: number): Promise<PhotoPerson> => {
    const { data } = await apiClient.post<PhotoPerson>(apiUrl(routes.photoPersonMerge, { id: personId }), { target_person_id: targetPersonId });
    return data;
};

/** The cluster's faces become the person's. */
export const assignClusterToPerson = async (clusterId: number, request: AssignClusterRequest): Promise<PhotoPerson> => {
    const { data } = await apiClient.post<PhotoPerson>(apiUrl(routes.photoFaceClusterPerson, { id: clusterId }), request);
    return data;
};

/** A face into another cluster, or into a new one of its own (`null`). */
export const moveFace = async (faceId: number, targetClusterId: number | null): Promise<PhotoAssetFace> => {
    const { data } = await apiClient.post<PhotoAssetFace>(apiUrl(routes.photoFaceMove, { id: faceId }), { target_cluster_id: targetClusterId });
    return data;
};

export const markNotAFace = async (faceId: number): Promise<void> => {
    await apiClient.post(apiUrl(routes.photoFaceNotAFace, { id: faceId }));
};

export const listPersonGroups = async (): Promise<PhotoPersonGroup[]> => {
    const { data } = await apiClient.get<PhotoPersonGroup[]>(apiUrl(routes.photoPersonGroups));
    return Array.isArray(data) ? data : [];
};

export const createPersonGroup = async (request: CreatePersonGroupRequest): Promise<PhotoPersonGroup> => {
    const { data } = await apiClient.post<PhotoPersonGroup>(apiUrl(routes.photoPersonGroups), request);
    return data;
};

export const patchPersonGroup = async (groupId: number, request: PatchPersonGroupRequest): Promise<PhotoPersonGroup> => {
    const { data } = await apiClient.patch<PhotoPersonGroup>(apiUrl(routes.photoPersonGroup, { id: groupId }), request);
    return data;
};

export const deletePersonGroup = async (groupId: number): Promise<void> => {
    await apiClient.delete(apiUrl(routes.photoPersonGroup, { id: groupId }));
};

/** The people into the folder `groupId` (out of any other). */
export const movePeopleToGroup = async (groupId: number, personIds: number[]): Promise<void> => {
    await apiClient.post(apiUrl(routes.photoPersonGroupMembersMove, { id: groupId }), { person_ids: personIds });
};

/** The people out of every folder. */
export const takePeopleOutOfGroups = async (personIds: number[]): Promise<void> => {
    await apiClient.post(apiUrl(routes.photoPersonGroupMembersUnassign), { person_ids: personIds });
};
