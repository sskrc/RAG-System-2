import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Users } from 'lucide-react';
import { apiClient, apiUrl, routes } from '../../lib/api';
import useEventCallback from '../../hooks/useEventCallback';
import { readError } from './photoShared';
import { personFaceIdLookup } from './photoTypes';
import {
  clusterAsDragPerson,
  type PeopleDropTarget,
  type PeopleWorkspaceCluster,
  type PeopleWorkspacePerson,
  type PersonGroup,
  type RenderFaceAvatar,
} from './peopleTypes';
import { usePersonDrag } from './utils/usePersonDrag';
import { usePersonGroups } from './utils/usePersonGroups';
import { usePersonGroupHistory } from './utils/usePersonGroupHistory';
import PersonTile from './PersonTile';
import GroupTile from './GroupTile';
import PersonFolderDialog from './PersonFolderDialog';
import styles from './PeopleWorkspace.module.css';

interface PeopleWorkspaceProps {
  shareToken?: string;
  people: PeopleWorkspacePerson[];
  clusters: PeopleWorkspaceCluster[];
  isMobile: boolean;
  canEdit: boolean;
  /**
   * Whether this API has person groups. A shared gallery does not: there is
   * no public route for them, so it asked, got a 404 and showed the raw
   * "Request failed with status code 404" (PA-255).
   */
  groupsAvailable?: boolean;
  gridTemplateColumns: string;
  avatarSize: number | string;
  renderFaceAvatar: RenderFaceAvatar;
  onPersonOpen: (personId: number) => void;
  onClusterOpen: (clusterId: number) => void;
  onPeopleReload: () => Promise<void> | void;
}

/**
 * The people tab: people, unnamed face clusters and person folders in one
 * grid. Dragging a face onto another makes a folder of the two; onto a
 * folder adds it; out of an open folder takes it out.
 */
const PeopleWorkspace: React.FC<PeopleWorkspaceProps> = ({
  shareToken,
  people,
  clusters,
  isMobile,
  canEdit,
  groupsAvailable = true,
  gridTemplateColumns,
  avatarSize,
  renderFaceAvatar,
  onPersonOpen,
  onClusterOpen,
  onPeopleReload,
}) => {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const folderSheetRef = useRef<HTMLDivElement | null>(null);
  const { groups, loading, loaded: groupsLoaded, reload: reloadGroups } = usePersonGroups(
    groupsAvailable,
    setError,
  );
  const folder = usePersonGroupHistory();

  const groupById = useMemo(() => new Map(groups.map((group) => [group.id, group])), [groups]);
  const personById = useMemo(() => new Map(people.map((person) => [person.id, person])), [people]);
  const clusterById = useMemo(() => new Map(clusters.map((cluster) => [cluster.id, cluster])), [clusters]);
  const getPersonFaceId = useMemo(() => personFaceIdLookup(clusters), [clusters]);
  // A folder id that is not among the groups read is a deleted folder: shown closed.
  const openGroup = groupsLoaded && folder.openGroupId != null
    ? groupById.get(folder.openGroupId) ?? null
    : null;
  const rootGroups = useMemo(() => groups.filter((group) => group.parent_group_ids.length === 0), [groups]);
  const groupedAtRoot = useMemo(() => new Set(groups.flatMap((group) => group.members)), [groups]);
  const visiblePeople = people.filter((person) => !groupedAtRoot.has(person.id));
  const unnamedClusters = useMemo(() => clusters.filter((cluster) => !cluster.person_name), [clusters]);
  // One object per cluster for as long as the list stands, so a memoized tile
  // is not handed a new "person" on every drag move.
  const clusterDragPeople = useMemo(
    () => new Map(unnamedClusters.map((cluster) => [cluster.id, clusterAsDragPerson(cluster)])),
    [unnamedClusters],
  );
  const openGroupMembers = openGroup
    ? openGroup.members
      .map((personId) => personById.get(personId))
      .filter((person): person is PeopleWorkspacePerson => Boolean(person))
    : [];

  useEffect(() => {
    if (!notice) return undefined;
    const timeoutId = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timeoutId);
  }, [notice]);

  const visiblePersonName = (person: PeopleWorkspacePerson) => (
    person.is_unnamed ? t('photos.unknown.face') : person.display_name
  );

  const showGroup = useEventCallback((groupId: number) => {
    folder.show(groupId);
    setNotice(null);
  });

  /**
   * Runs one change to the folders, one at a time, with the error line
   * cleared first. Resolves whether it worked.
   */
  const runChange = async (
    failedKey: string,
    change: () => Promise<void>,
    reloadAfterFailure = false,
  ) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await change();
      return true;
    } catch (failure: unknown) {
      if (reloadAfterFailure) {
        try {
          await Promise.all([reloadGroups(), onPeopleReload()]);
        } catch {
          // Keep the original error visible if refreshing the partial result also fails.
        }
      }
      // After the reload: a read clears the error line when it starts.
      setError(readError(failure, t(failedKey)));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const materializeClusterAsPerson = async (clusterId: number) => {
    const cluster = clusterById.get(clusterId);
    if (!cluster) throw new Error('Face cluster not found');
    if (cluster.person_id != null) return cluster.person_id;
    const { data } = await apiClient.post<PeopleWorkspacePerson>(apiUrl(routes.photoPeople, { share: shareToken }), {
      display_name: cluster.cluster_key,
      is_unnamed: true,
      aliases: [],
      cluster_ids: [cluster.id],
    });
    return data.id;
  };

  const resolveDraggedPersonId = (person: PeopleWorkspacePerson, clusterId: number | null) => (
    clusterId == null ? Promise.resolve(person.id) : materializeClusterAsPerson(clusterId)
  );

  // The folders are read again before one is opened: opened first, the new
  // folder would not be among the groups yet and would show closed.
  const dropPerson = (person: PeopleWorkspacePerson, sourceClusterId: number | null, target: PeopleDropTarget) => {
    if (target.kind === 'group') {
      const targetGroup = groupById.get(target.id);
      if (!targetGroup) return;
      void runChange('photos.peopleWorkspace.errors.saveGroup', async () => {
        const sourcePersonId = await resolveDraggedPersonId(person, sourceClusterId);
        await apiClient.post(apiUrl(routes.photoPersonGroupMembersMove, { id: targetGroup.id }), {
          person_ids: [sourcePersonId],
        });
        await Promise.all([reloadGroups(), onPeopleReload()]);
        showGroup(targetGroup.id);
        setNotice(t('photos.peopleWorkspace.overview.added', {
          person: visiblePersonName(person),
          group: targetGroup.name,
        }));
      }, true);
      return;
    }
    const targetPerson = target.kind === 'person' ? personById.get(target.id) : null;
    if (target.kind === 'person' ? !targetPerson : !clusterById.has(target.id)) return;
    void runChange('photos.peopleWorkspace.errors.createGroup', async () => {
      const [sourcePersonId, targetPersonId] = await Promise.all([
        resolveDraggedPersonId(person, sourceClusterId),
        target.kind === 'person' ? Promise.resolve(target.id) : materializeClusterAsPerson(target.id),
      ]);
      const { data } = await apiClient.post<PersonGroup>(apiUrl(routes.photoPersonGroups), {
        name: t('photos.peopleWorkspace.overview.newFolderName'),
        parent_group_ids: [],
        members: [sourcePersonId, targetPersonId],
        exclusive_members: true,
      });
      await Promise.all([reloadGroups(), onPeopleReload()]);
      showGroup(data.id);
      setNotice(t('photos.peopleWorkspace.overview.created', {
        first: visiblePersonName(person),
        second: targetPerson ? visiblePersonName(targetPerson) : t('photos.unknown.face'),
      }));
    }, true);
  };

  const movePersonOutsideFolder = (person: PeopleWorkspacePerson) => {
    void runChange('photos.peopleWorkspace.errors.saveGroup', async () => {
      await apiClient.post(apiUrl(routes.photoPersonGroupMembersUnassign), { person_ids: [person.id] });
      await reloadGroups();
      folder.close();
      setNotice(t('photos.peopleWorkspace.overview.movedOutside', { person: visiblePersonName(person) }));
    });
  };

  const renameOpenGroup = (name: string) => {
    const group = openGroup;
    if (!group || busy) return Promise.resolve(false);
    return runChange('photos.peopleWorkspace.errors.saveGroup', async () => {
      await apiClient.patch(apiUrl(routes.photoPersonGroup, { id: group.id }), { name });
      await reloadGroups();
      setNotice(t('photos.peopleWorkspace.overview.renamed', { name }));
    });
  };

  const deleteOpenGroup = () => {
    const group = openGroup;
    if (!group || !canEdit || busy) return;
    void runChange('photos.peopleWorkspace.errors.deleteGroup', async () => {
      await apiClient.delete(apiUrl(routes.photoPersonGroup, { id: group.id }));
      folder.close();
      await reloadGroups();
      setNotice(t('photos.peopleWorkspace.overview.deleted', { name: group.name }));
    });
  };

  const { dragVisual, start: startDrag, move: moveDrag, finish: finishDrag, cancel: cancelDrag, clickSuppressed } = usePersonDrag({
    enabled: canEdit && !busy && !loading,
    folderSheetRef,
    onDrop: dropPerson,
    onDropOutsideFolder: movePersonOutsideFolder,
  });

  const targetMatches = (kind: PeopleDropTarget['kind'], id: number) => (
    dragVisual?.target?.kind === kind && dragVisual.target.id === id
  );

  const renderPersonTile = (person: PeopleWorkspacePerson, sourceGroupId: number | null = null) => (
    <PersonTile
      key={`person-${person.id}`}
      kind="person"
      id={person.id}
      person={person}
      sourceGroupId={sourceGroupId}
      label={visiblePersonName(person)}
      faceId={getPersonFaceId(person)}
      avatarSize={avatarSize}
      renderFaceAvatar={renderFaceAvatar}
      canEdit={canEdit}
      dragging={dragVisual?.person.id === person.id}
      dropTarget={targetMatches('person', person.id)}
      onOpen={onPersonOpen}
      onDragStart={startDrag}
      onDragMove={moveDrag}
      onDragEnd={finishDrag}
      onDragCancel={cancelDrag}
      clickSuppressed={clickSuppressed}
    />
  );

  return (
    <div className={styles.workspace}>
      {error && (
        <div className={`people-error ${styles.workspaceError}`}>
          {error}
        </div>
      )}

      <section className={`people-section ${styles.overview}`}>
        {notice && (
          <div className={styles.notice}>
            {notice}
          </div>
        )}

        <div
          className={`people-grid-frame ${styles.overviewGrid} ${busy ? styles.overviewGridBusy : styles.overviewGridReady}`}
          style={{ gridTemplateColumns }}
        >
          {rootGroups.map((group) => (
            <GroupTile
              key={`group-${group.id}`}
              group={group}
              personById={personById}
              faceIdOf={getPersonFaceId}
              avatarSize={avatarSize}
              isMobile={isMobile}
              renderFaceAvatar={renderFaceAvatar}
              dropTarget={targetMatches('group', group.id)}
              onOpen={showGroup}
              clickSuppressed={clickSuppressed}
            />
          ))}
          {/* Not `.map(renderPersonTile)`: map would pass its index as `sourceGroupId`,
              and a person outside every folder would drag as if leaving folder 0, 1, 2… */}
          {visiblePeople.map((person) => renderPersonTile(person))}
          {unnamedClusters.map((cluster) => {
            const dragPerson = clusterDragPeople.get(cluster.id) ?? clusterAsDragPerson(cluster);
            return (
              <PersonTile
                key={`cluster-${cluster.id}`}
                kind="cluster"
                id={cluster.id}
                person={dragPerson}
                sourceGroupId={null}
                label={t('photos.unknown.face')}
                faceId={cluster.representative_face_id}
                avatarSize={avatarSize}
                renderFaceAvatar={renderFaceAvatar}
                canEdit={canEdit}
                dragging={dragVisual?.person.id === dragPerson.id}
                dropTarget={targetMatches('cluster', cluster.id)}
                onOpen={onClusterOpen}
                onDragStart={startDrag}
                onDragMove={moveDrag}
                onDragEnd={finishDrag}
                onDragCancel={cancelDrag}
                clickSuppressed={clickSuppressed}
              />
            );
          })}
          {rootGroups.length === 0
            && visiblePeople.length === 0
            && unnamedClusters.length === 0 && (
            <div className={`people-empty ${styles.overviewEmpty}`}>
              <span className={styles.emptyMessage}>
                <Users size={34} />
                {t('photos.empty.noPeople')}
              </span>
            </div>
          )}
        </div>

        {(loading || busy) && (
          <span
            className={`people-busy-badge ${styles.busyIndicator}`}
            aria-label={busy ? t('photos.peopleWorkspace.overview.moving') : t('common.loading')}
          >
            <Loader2 size={15} className="animate-spin" />
          </span>
        )}

        {openGroup && (
          <PersonFolderDialog
            key={openGroup.id}
            group={openGroup}
            memberCount={openGroupMembers.length}
            canEdit={canEdit}
            busy={busy}
            dragging={dragVisual !== null}
            dragOutside={Boolean(dragVisual?.outsideFolder)}
            sheetRef={folderSheetRef}
            error={error}
            onClose={folder.close}
            onRename={renameOpenGroup}
            onDelete={deleteOpenGroup}
          >
            {openGroupMembers.map((person) => renderPersonTile(person, openGroup.id))}
          </PersonFolderDialog>
        )}

        {dragVisual && (
          <div
            className={`people-drag-ghost ${styles.dragGhost}`}
            aria-hidden="true"
            style={{ left: dragVisual.x, top: dragVisual.y }}
          >
            {renderFaceAvatar(
              getPersonFaceId(dragVisual.person),
              visiblePersonName(dragVisual.person),
              isMobile ? 48 : 58,
            )}
            <span className={`ui-text-ellipsis ${styles.dragGhostName}`}>
              {dragVisual.person.is_unnamed ? ' ' : dragVisual.person.display_name}
            </span>
          </div>
        )}
      </section>
    </div>
  );
};

export default PeopleWorkspace;
