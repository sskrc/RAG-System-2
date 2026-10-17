import type { PhotoAsset } from './photoShared';

/**
 * Shapes the photo views pass between each other.
 *
 * Extracted from `PhotoExplorer.tsx` when its leaf components moved into
 * their own files: they need these types, and importing them back from
 * PhotoExplorer would be a cycle.
 */

export interface PhotoFace {
  id: number;
  asset_id: number;
  frame_ms?: number | null;
  cluster_id?: number | null;
  cluster_key?: string | null;
  effective_cluster_id?: number | null;
  effective_cluster_key?: string | null;
  person_id?: number | null;
  person_name?: string | null;
  person_is_unnamed?: boolean;
  detector_face_id?: string | null;
  bbox_x: number;
  bbox_y: number;
  bbox_w: number;
  bbox_h: number;
  confidence?: number | null;
  manual_status: string;
  /** Whether it counts in its cluster and person (not "not a face", not ignored): the backend decides. */
  counted: boolean;
}

export interface PhotoAssetDetail {
  asset: PhotoAsset;
  faces: PhotoFace[];
}

export interface PhotoPerson {
  id: number;
  display_name: string;
  is_unnamed?: boolean;
  aliases: string[];
  primary_cluster_id?: number | null;
  representative_face_id?: number | null;
  cluster_ids: number[];
  cluster_keys: string[];
  asset_count: number;
  face_count: number;
}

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
  cluster_ids: [cluster.id],
  cluster_keys: [cluster.cluster_key],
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
