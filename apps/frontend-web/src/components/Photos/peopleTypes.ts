import type React from 'react';

/**
 * What the people view needs of a person, a face cluster and a person
 * folder. PhotoExplorer passes its fuller `PhotoPerson` / `FaceCluster`.
 */

export interface PeopleWorkspacePerson {
  id: number;
  display_name: string;
  is_unnamed?: boolean;
  primary_cluster_id?: number | null;
  representative_face_id?: number | null;
  cluster_ids: number[];
  asset_count: number;
  face_count: number;
}

export interface PeopleWorkspaceCluster {
  id: number;
  cluster_key: string;
  representative_face_id?: number | null;
  face_count: number;
  asset_count: number;
  person_id?: number | null;
  person_name?: string | null;
}

/** A person folder (`person-groups`). The view shows the root ones; a person belongs to one. */
export interface PersonGroup {
  id: number;
  name: string;
  description?: string | null;
  parent_group_ids: number[];
  child_group_ids: number[];
  members: number[];
}

export type PeopleDropTarget =
  | { kind: 'person'; id: number }
  | { kind: 'cluster'; id: number }
  | { kind: 'group'; id: number };

export type RenderFaceAvatar = (
  faceId: number | null | undefined,
  label: string,
  size: number | string,
) => React.ReactNode;

/**
 * An unnamed face cluster dragged like a person. The negative id keeps it
 * apart from real people; dropping it makes the cluster a person first.
 */
export const clusterAsDragPerson = (cluster: PeopleWorkspaceCluster): PeopleWorkspacePerson => ({
  id: -cluster.id,
  display_name: '',
  is_unnamed: true,
  representative_face_id: cluster.representative_face_id,
  cluster_ids: [cluster.id],
  asset_count: cluster.asset_count,
  face_count: cluster.face_count,
});
