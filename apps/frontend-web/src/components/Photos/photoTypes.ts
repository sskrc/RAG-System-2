import type { PhotoAsset } from './photoShared';
import type { PhotoAssetDetailResponse, PhotoAssetFace, PhotoPerson as ApiPhotoPerson } from '../../types/api.generated';

/**
 * Shapes the photo views pass between each other.
 *
 * Extracted from `PhotoExplorer.tsx` when its leaf components moved into
 * their own files: they need these types, and importing them back from
 * PhotoExplorer would be a cycle.
 */

/** A detected face as the API answers it (api.generated.ts). */
export type PhotoFace = PhotoAssetFace;

/** `GET photos/assets/:id`: the photo and its faces. */
export type PhotoAssetDetail = PhotoAssetDetailResponse;

/**
 * A person as the views show one: the API's (api.generated.ts), or a face
 * cluster drawn as a person on its own page (`clusterAsPhotoPerson`).
 */
export type PhotoPerson = Pick<
  ApiPhotoPerson,
  'id' | 'display_name' | 'is_unnamed' | 'aliases' | 'primary_cluster_id' | 'representative_face_id' | 'cluster_ids' | 'asset_count' | 'face_count'
>;

export const visiblePhotoPersonName = (person: PhotoPerson) => (
  person.is_unnamed ? '' : person.display_name
);

/**
 * A face cluster drawn as a person on its own page: the name it was given,
 * else its key. The negative id keeps it apart from real people.
 */
export const clusterAsPhotoPerson = (cluster: FaceCluster): PhotoPerson => ({
  id: -cluster.id,
  display_name: cluster.person_name ?? cluster.cluster_key,
  is_unnamed: !cluster.person_name,
  aliases: cluster.person_name ? [cluster.cluster_key] : [],
  primary_cluster_id: cluster.id,
  representative_face_id: cluster.representative_face_id ?? null,
  cluster_ids: [cluster.id],
  asset_count: cluster.asset_count,
  face_count: cluster.face_count,
});

interface FaceIdPerson {
  id: number;
  representative_face_id?: number | null;
  primary_cluster_id?: number | null;
  cluster_ids: number[];
}

interface FaceIdCluster {
  id: number;
  person_id?: number | null;
  representative_face_id?: number | null;
}

/**
 * The face that stands for a person: their own pick, else the first of their
 * clusters that has one (the primary cluster first), else any cluster that
 * points at them. Built once per cluster list; the people grid asks it for
 * every tile on every drag move. The grid and the person page used to work
 * this out separately, and the grid skipped the primary cluster.
 */
export const personFaceIdLookup = (clusters: readonly FaceIdCluster[]) => {
  const clusterById = new Map(clusters.map((cluster) => [cluster.id, cluster]));
  return (person: FaceIdPerson): number | null => {
    if (person.representative_face_id) return person.representative_face_id;
    for (const clusterId of [person.primary_cluster_id, ...person.cluster_ids]) {
      if (clusterId == null) continue;
      const faceId = clusterById.get(clusterId)?.representative_face_id;
      if (faceId) return faceId;
    }
    return clusters.find(
      (cluster) => cluster.person_id === person.id && cluster.representative_face_id,
    )?.representative_face_id ?? null;
  };
};

export interface SimilarityItem {
  asset: PhotoAsset;
  score?: number | null;
  rank?: number | null;
}

export interface SimilarityGroup {
  id: number;
  reason: string;
  score?: number | null;
  status: string;
  representative_asset_id?: number | null;
  items: SimilarityItem[];
}

export interface FaceCluster {
  id: number;
  cluster_key: string;
  representative_asset_id?: number | null;
  representative_face_id?: number | null;
  face_count: number;
  asset_count: number;
  status: string;
  person_id?: number | null;
  person_name?: string | null;
}
