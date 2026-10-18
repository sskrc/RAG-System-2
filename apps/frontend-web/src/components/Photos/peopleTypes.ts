import type React from 'react';
import type { PhotoFaceCluster, PhotoPersonGroup } from '../../types/api.generated';
import type { PhotoPerson } from './photoTypes';

/**
 * What the people view needs of a person, a face cluster and a person
 * folder: the API's types (api.generated.ts), narrowed. PhotoExplorer passes
 * its fuller `PhotoPerson` / `FaceCluster`.
 */

export type PeopleWorkspacePerson = Pick<
  PhotoPerson,
  'id' | 'display_name' | 'is_unnamed' | 'primary_cluster_id' | 'representative_face_id' | 'cluster_ids' | 'asset_count' | 'face_count'
>;

export type PeopleWorkspaceCluster = Pick<
  PhotoFaceCluster,
  'id' | 'cluster_key' | 'representative_face_id' | 'face_count' | 'asset_count' | 'person_id' | 'person_name'
>;

/** A person folder (`person-groups`). The view shows the root ones; a person belongs to one. */
export type PersonGroup = Pick<PhotoPersonGroup, 'id' | 'name' | 'description' | 'parent_group_ids' | 'child_group_ids' | 'members'>;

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
  primary_cluster_id: cluster.id,
  representative_face_id: cluster.representative_face_id,
  cluster_ids: [cluster.id],
  asset_count: cluster.asset_count,
  face_count: cluster.face_count,
});
