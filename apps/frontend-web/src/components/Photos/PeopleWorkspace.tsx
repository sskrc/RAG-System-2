import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { apiClient } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderTree,
  GitBranch,
  Loader2,
  Pencil,
  Plus,
  Save,
  ShieldX,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { readError } from './photoShared';
import { getPersonGroupHistoryId, writePersonGroupHistoryId } from './photoUiHistory';
import { isImeComposing } from '../../utils/ime';
import styles from './PeopleWorkspace.module.css';

export interface PeopleWorkspacePerson {
  id: number;
  display_name: string;
  is_unnamed?: boolean;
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

interface PersonGroup {
  id: number;
  name: string;
  description?: string | null;
  parent_group_ids: number[];
  child_group_ids: number[];
  members: number[];
}

interface ClusterFace {
  face: {
    id: number;
    asset_id: number;
    manual_status: string;
    person_id?: number | null;
    person_name?: string | null;
  };
  asset: {
    id: number;
    filename: string;
    captured_at?: string | null;
  };
}

interface PeopleWorkspaceProps {
  apiBasePath: string;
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
  renderFaceAvatar: (
    faceId: number | null | undefined,
    label: string,
    size: number | string,
  ) => React.ReactNode;
  onPersonOpen: (personId: number) => void;
  onClusterOpen: (clusterId: number) => void;
  onPeopleReload: () => Promise<void> | void;
}

const panelStyle: React.CSSProperties = {
  borderRadius: 'var(--radius-3)',
  border: '1px solid var(--border-color)',
  background: 'color-mix(in srgb, var(--surface-color) 82%, transparent)',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 'var(--text-2)',
  fontWeight: 'var(--weight-bold)',
  color: 'var(--text-muted)',
  marginBottom: 'var(--space-3)',
  letterSpacing: '0.02em',
};

const PeopleWorkspace: React.FC<PeopleWorkspaceProps> = ({
  apiBasePath,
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
  const [groups, setGroups] = useState<PersonGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const loadGroups = useCallback(async () => {
    setGroupsLoading(true);
    setWorkspaceError(null);
    try {
      const { data } = await apiClient.get<PersonGroup[]>(`${apiBasePath}/person-groups`);
      setGroups(Array.isArray(data) ? data : []);
      setGroupsLoaded(true);
    } catch (error: unknown) {
      setWorkspaceError(readError(
        error,
        t('photos.peopleWorkspace.errors.loadGroups'),
      ));
    } finally {
      setGroupsLoading(false);
    }
  }, [apiBasePath, t]);

  useEffect(() => {
    if (groupsAvailable && !groupsLoaded) {
      void loadGroups();
    }
  }, [groupsAvailable, groupsLoaded, loadGroups]);

  return (
    <div className={styles.workspace}>
      {workspaceError && (
        <div className={`people-error ${styles.workspaceError}`}>
          {workspaceError}
        </div>
      )}

      <PeopleOverview
        apiBasePath={apiBasePath}
        people={people}
        clusters={clusters}
        groups={groups}
        // Without groups there is nothing to wait for: a folder id in the
        // history closes at once.
        groupsLoaded={groupsLoaded || !groupsAvailable}
        loading={groupsLoading}
        isMobile={isMobile}
        canEdit={canEdit}
        gridTemplateColumns={gridTemplateColumns}
        avatarSize={avatarSize}
        renderFaceAvatar={renderFaceAvatar}
        onPersonOpen={onPersonOpen}
        onClusterOpen={onClusterOpen}
        onReload={groupsAvailable ? loadGroups : () => undefined}
        onPeopleReload={onPeopleReload}
        onError={setWorkspaceError}
      />
    </div>
  );
};

type PeopleDropTarget =
  | { kind: 'person'; id: number }
  | { kind: 'cluster'; id: number }
  | { kind: 'group'; id: number };

interface PersonDragSession {
  pointerId: number;
  pointerType: string;
  person: PeopleWorkspacePerson;
  sourceGroupId: number | null;
  sourceClusterId: number | null;
  element: HTMLButtonElement;
  startX: number;
  startY: number;
  started: boolean;
  target: PeopleDropTarget | null;
  outsideFolder: boolean;
  activationTimer: number | null;
}

interface PersonDragVisual {
  person: PeopleWorkspacePerson;
  x: number;
  y: number;
  target: PeopleDropTarget | null;
  outsideFolder: boolean;
}

interface PeopleOverviewProps {
  apiBasePath: string;
  people: PeopleWorkspacePerson[];
  clusters: PeopleWorkspaceCluster[];
  groups: PersonGroup[];
  /** The groups have been read once; before that an unknown open group is not yet a stale one. */
  groupsLoaded: boolean;
  loading: boolean;
  isMobile: boolean;
  canEdit: boolean;
  gridTemplateColumns: string;
  avatarSize: number | string;
  renderFaceAvatar: (
    faceId: number | null | undefined,
    label: string,
    size: number | string,
  ) => React.ReactNode;
  onPersonOpen: (personId: number) => void;
  onClusterOpen: (clusterId: number) => void;
  onReload: () => Promise<void> | void;
  onPeopleReload: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

const PeopleOverview: React.FC<PeopleOverviewProps> = ({
  apiBasePath,
  people,
  clusters,
  groups,
  groupsLoaded,
  loading,
  isMobile,
  canEdit,
  gridTemplateColumns,
  avatarSize,
  renderFaceAvatar,
  onPersonOpen,
  onClusterOpen,
  onReload,
  onPeopleReload,
  onError,
}) => {
  const { t } = useTranslation();
  // Opened from the history entry: Back out of a person opened from a folder
  // lands on the folder's entry, and this view is mounted afresh there. It
  // used to start closed while the entry still had the folder, so the next
  // Back only closed a folder that was not showing (PA-283).
  const [openGroupId, setOpenGroupId] = useState<number | null>(() => getPersonGroupHistoryId());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragVisual, setDragVisual] = useState<PersonDragVisual | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<number | null>(null);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const dragSessionRef = useRef<PersonDragSession | null>(null);
  const suppressClickRef = useRef(false);
  const folderDialogRef = useRef<HTMLDivElement | null>(null);

  const groupById = useMemo(
    () => new Map(groups.map((group) => [group.id, group])),
    [groups],
  );
  const personById = useMemo(
    () => new Map(people.map((person) => [person.id, person])),
    [people],
  );
  const clusterById = useMemo(
    () => new Map(clusters.map((cluster) => [cluster.id, cluster])),
    [clusters],
  );
  const openGroup = openGroupId != null ? groupById.get(openGroupId) ?? null : null;
  const rootGroups = useMemo(
    () => groups.filter((group) => group.parent_group_ids.length === 0),
    [groups],
  );
  const groupedAtRoot = useMemo(
    () => new Set(groups.flatMap((group) => group.members)),
    [groups],
  );
  const visiblePeople = people.filter((person) => !groupedAtRoot.has(person.id));
  const unnamedClusters = clusters.filter((cluster) => !cluster.person_name);
  const openGroupMembers = openGroup
    ? openGroup.members
      .map((personId) => personById.get(personId))
      .filter((person): person is PeopleWorkspacePerson => Boolean(person))
    : [];

  useEffect(() => {
    if (groupsLoaded && openGroupId != null && !groupById.has(openGroupId)) {
      setOpenGroupId(null);
      setRenamingGroupId(null);
      setGroupNameDraft('');
      setDeleteConfirmOpen(false);
    }
  }, [groupById, groupsLoaded, openGroupId]);

  const returnToPeopleList = useCallback(() => {
    setOpenGroupId(null);
    setRenamingGroupId(null);
    setGroupNameDraft('');
    setDeleteConfirmOpen(false);
    if (getPersonGroupHistoryId() != null) {
      window.history.back();
    }
  }, []);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      setOpenGroupId(getPersonGroupHistoryId(event.state));
      setRenamingGroupId(null);
      setGroupNameDraft('');
      setDeleteConfirmOpen(false);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (!openGroup) return undefined;
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      // Escape that cancels a conversion in the name field is not "close".
      if (event.key !== 'Escape' || busy || isImeComposing(event)) return;
      if (deleteConfirmOpen) {
        setDeleteConfirmOpen(false);
      } else if (renamingGroupId != null) {
        setRenamingGroupId(null);
        setGroupNameDraft('');
      } else {
        returnToPeopleList();
      }
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [busy, deleteConfirmOpen, openGroup, renamingGroupId, returnToPeopleList]);

  useEffect(() => {
    if (!notice) return undefined;
    const timeoutId = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timeoutId);
  }, [notice]);

  const getPersonFaceId = useCallback((person: PeopleWorkspacePerson) => {
    if (person.representative_face_id) return person.representative_face_id;
    for (const clusterId of person.cluster_ids) {
      const faceId = clusterById.get(clusterId)?.representative_face_id;
      if (faceId) return faceId;
    }
    return clusters.find(
      (cluster) => cluster.person_id === person.id && cluster.representative_face_id,
    )?.representative_face_id ?? null;
  }, [clusterById, clusters]);

  const showGroup = (groupId: number) => {
    writePersonGroupHistoryId(
      getPersonGroupHistoryId() == null ? 'pushState' : 'replaceState',
      groupId,
    );
    setOpenGroupId(groupId);
    setNotice(null);
    setRenamingGroupId(null);
    setGroupNameDraft('');
    setDeleteConfirmOpen(false);
  };

  const startGroupRename = () => {
    if (!openGroup || !canEdit || busy) return;
    setGroupNameDraft(openGroup.name);
    setRenamingGroupId(openGroup.id);
  };

  const cancelGroupRename = () => {
    if (busy) return;
    setRenamingGroupId(null);
    setGroupNameDraft('');
  };

  const saveGroupName = async () => {
    if (!openGroup || renamingGroupId !== openGroup.id || busy) return;
    const nextName = groupNameDraft.trim();
    if (!nextName) return;
    if (nextName === openGroup.name) {
      cancelGroupRename();
      return;
    }
    setBusy(true);
    onError(null);
    try {
      await apiClient.patch(`${apiBasePath}/person-groups/${openGroup.id}`, {
        name: nextName,
      });
      await onReload();
      setRenamingGroupId(null);
      setGroupNameDraft('');
      setNotice(t(
        'photos.peopleWorkspace.overview.renamed',
        { name: nextName },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.saveGroup'),
      ));
    } finally {
      setBusy(false);
    }
  };

  const deleteOpenGroup = async () => {
    if (!openGroup || !canEdit || busy) return;
    const deletedGroupName = openGroup.name;
    setBusy(true);
    onError(null);
    try {
      await apiClient.delete(`${apiBasePath}/person-groups/${openGroup.id}`);
      setDeleteConfirmOpen(false);
      returnToPeopleList();
      await onReload();
      setNotice(t(
        'photos.peopleWorkspace.overview.deleted',
        { name: deletedGroupName },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.deleteGroup'),
      ));
    } finally {
      setBusy(false);
    }
  };

  const dropTargetFromElement = (element: Element | null): PeopleDropTarget | null => {
    const dropElement = element
      ?.closest<HTMLElement>('[data-people-drop-kind][data-people-drop-id]');
    const kind = dropElement?.dataset.peopleDropKind;
    const id = Number(dropElement?.dataset.peopleDropId);
    if (!Number.isInteger(id)) return null;
    if (kind === 'person' || kind === 'cluster' || kind === 'group') return { kind, id };
    return null;
  };

  const canUseDropTarget = (
    session: PersonDragSession,
    target: PeopleDropTarget | null,
  ): target is PeopleDropTarget => {
    if (!target) return false;
    if (session.sourceGroupId != null && target.kind !== 'group') return false;
    if (
      target.kind === 'person'
      && session.sourceClusterId == null
      && target.id === session.person.id
    ) {
      return false;
    }
    if (target.kind === 'cluster' && target.id === session.sourceClusterId) {
      return false;
    }
    return true;
  };

  const resolveDropTarget = (
    session: PersonDragSession,
    clientX: number,
    clientY: number,
  ): PeopleDropTarget | null => {
    for (const element of document.elementsFromPoint(clientX, clientY)) {
      const target = dropTargetFromElement(element);
      if (canUseDropTarget(session, target)) return target;
    }

    // Root-level tiles behave like phone home-screen icons: overlapping the
    // dragged tile with another tile is enough even when the pointer itself
    // finishes just outside the target's bounds.
    if (session.sourceGroupId != null) return null;
    const sourceBounds = session.element.getBoundingClientRect();
    const footprintWidth = Math.min(96, Math.max(64, sourceBounds.width * 0.78));
    const footprintHeight = Math.min(96, Math.max(64, sourceBounds.height * 0.78));
    const footprint = {
      left: clientX - footprintWidth / 2,
      right: clientX + footprintWidth / 2,
      top: clientY - footprintHeight / 2,
      bottom: clientY + footprintHeight / 2,
      area: footprintWidth * footprintHeight,
    };
    let bestTarget: PeopleDropTarget | null = null;
    let bestOverlapRatio = 0;

    document
      .querySelectorAll<HTMLElement>('[data-people-drop-kind][data-people-drop-id]')
      .forEach((element) => {
        const target = dropTargetFromElement(element);
        if (!canUseDropTarget(session, target)) return;
        const bounds = element.getBoundingClientRect();
        const overlapWidth = Math.max(
          0,
          Math.min(footprint.right, bounds.right) - Math.max(footprint.left, bounds.left),
        );
        const overlapHeight = Math.max(
          0,
          Math.min(footprint.bottom, bounds.bottom) - Math.max(footprint.top, bounds.top),
        );
        const overlapArea = overlapWidth * overlapHeight;
        const targetArea = bounds.width * bounds.height;
        const overlapRatio = overlapArea / Math.min(footprint.area, targetArea);
        if (overlapRatio >= 0.28 && overlapRatio > bestOverlapRatio) {
          bestTarget = target;
          bestOverlapRatio = overlapRatio;
        }
      });

    return bestTarget;
  };

  const startPersonDrag = (
    event: React.PointerEvent<HTMLButtonElement>,
    person: PeopleWorkspacePerson,
    sourceGroupId: number | null,
    sourceClusterId: number | null = null,
  ) => {
    if (!canEdit || busy || loading) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const session: PersonDragSession = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      person,
      sourceGroupId,
      sourceClusterId,
      element: event.currentTarget,
      startX: event.clientX,
      startY: event.clientY,
      started: false,
      target: null,
      outsideFolder: false,
      activationTimer: null,
    };
    dragSessionRef.current = session;
    if (event.pointerType === 'mouse') {
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    session.activationTimer = window.setTimeout(() => {
      if (dragSessionRef.current !== session) return;
      session.started = true;
      suppressClickRef.current = true;
      try {
        session.element.setPointerCapture(session.pointerId);
      } catch {
        dragSessionRef.current = null;
        suppressClickRef.current = false;
        return;
      }
      setDragVisual({
        person: session.person,
        x: session.startX,
        y: session.startY,
        target: null,
        outsideFolder: false,
      });
    }, 260);
  };

  const movePersonDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const distance = Math.hypot(
      event.clientX - session.startX,
      event.clientY - session.startY,
    );
    if (!session.started) {
      if (session.pointerType !== 'mouse') {
        if (distance > 10) cancelPersonDrag(event.pointerId);
        return;
      }
      if (distance < 7) return;
      session.started = true;
      suppressClickRef.current = true;
    }
    event.preventDefault();
    session.target = resolveDropTarget(session, event.clientX, event.clientY);
    const folderBounds = session.sourceGroupId != null
      ? folderDialogRef.current?.getBoundingClientRect()
      : null;
    session.outsideFolder = Boolean(
      folderBounds
      && (
        event.clientX < folderBounds.left
        || event.clientX > folderBounds.right
        || event.clientY < folderBounds.top
        || event.clientY > folderBounds.bottom
      ),
    );
    setDragVisual({
      person: session.person,
      x: event.clientX,
      y: event.clientY,
      target: session.target,
      outsideFolder: session.outsideFolder,
    });
  };

  const cancelPersonDrag = (pointerId: number) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== pointerId) return;
    if (session.activationTimer != null) {
      window.clearTimeout(session.activationTimer);
    }
    if (session.element.hasPointerCapture(pointerId)) {
      session.element.releasePointerCapture(pointerId);
    }
    dragSessionRef.current = null;
    setDragVisual(null);
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const materializeClusterAsPerson = async (clusterId: number) => {
    const cluster = clusterById.get(clusterId);
    if (!cluster) throw new Error('Face cluster not found');
    if (cluster.person_id != null) return cluster.person_id;
    const { data } = await apiClient.post<PeopleWorkspacePerson>(`${apiBasePath}/people`, {
      display_name: cluster.cluster_key,
      is_unnamed: true,
      aliases: [],
      cluster_ids: [cluster.id],
    });
    return data.id;
  };

  const resolveDraggedPersonId = (
    person: PeopleWorkspacePerson,
    clusterId: number | null,
  ) => (clusterId == null ? Promise.resolve(person.id) : materializeClusterAsPerson(clusterId));

  const visiblePersonName = (person: PeopleWorkspacePerson) => (
    person.is_unnamed
      ? t('photos.unknown.face')
      : person.display_name
  );

  const dropPerson = async (
    person: PeopleWorkspacePerson,
    sourceClusterId: number | null,
    target: PeopleDropTarget,
  ) => {
    setBusy(true);
    setNotice(null);
    onError(null);
    try {
      if (target.kind === 'person' || target.kind === 'cluster') {
        const targetPerson = target.kind === 'person' ? personById.get(target.id) : null;
        const targetCluster = target.kind === 'cluster' ? clusterById.get(target.id) : null;
        if (target.kind === 'person' && !targetPerson) return;
        if (target.kind === 'cluster' && !targetCluster) return;
        const [sourcePersonId, targetPersonId] = await Promise.all([
          resolveDraggedPersonId(person, sourceClusterId),
          target.kind === 'person'
            ? Promise.resolve(target.id)
            : materializeClusterAsPerson(target.id),
        ]);
        const { data } = await apiClient.post<PersonGroup>(`${apiBasePath}/person-groups`, {
          name: t('photos.peopleWorkspace.overview.newFolderName'),
          parent_group_ids: [],
          members: [sourcePersonId, targetPersonId],
          exclusive_members: true,
        });
        await Promise.all([onReload(), onPeopleReload()]);
        showGroup(data.id);
        setNotice(t(
          'photos.peopleWorkspace.overview.created',
          {
            first: visiblePersonName(person),
            second: targetPerson
              ? visiblePersonName(targetPerson)
              : t('photos.unknown.face'),
          },
        ));
      } else {
        const targetGroup = groupById.get(target.id);
        if (!targetGroup) return;
        const sourcePersonId = await resolveDraggedPersonId(person, sourceClusterId);
        await apiClient.post(`${apiBasePath}/person-groups/${targetGroup.id}/members/move`, {
          person_ids: [sourcePersonId],
        });
        await Promise.all([onReload(), onPeopleReload()]);
        showGroup(targetGroup.id);
        setNotice(t(
          'photos.peopleWorkspace.overview.added',
          { person: visiblePersonName(person), group: targetGroup.name },
        ));
      }
    } catch (error: unknown) {
      try {
        await Promise.all([onReload(), onPeopleReload()]);
      } catch {
        // Keep the original drop error visible if refreshing the partial result also fails.
      }
      onError(readError(
        error,
        target.kind !== 'group'
          ? t('photos.peopleWorkspace.errors.createGroup')
          : t('photos.peopleWorkspace.errors.saveGroup'),
      ));
    } finally {
      setBusy(false);
    }
  };

  const movePersonOutsideFolder = async (person: PeopleWorkspacePerson) => {
    setBusy(true);
    setNotice(null);
    onError(null);
    try {
      await apiClient.post(`${apiBasePath}/person-groups/members/unassign`, {
        person_ids: [person.id],
      });
      await onReload();
      returnToPeopleList();
      setNotice(t(
        'photos.peopleWorkspace.overview.movedOutside',
        { person: visiblePersonName(person) },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.saveGroup'),
      ));
    } finally {
      setBusy(false);
    }
  };

  const finishPersonDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    const releaseTarget = session.started
      ? resolveDropTarget(session, event.clientX, event.clientY)
      : null;
    if (session.activationTimer != null) {
      window.clearTimeout(session.activationTimer);
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragSessionRef.current = null;
    setDragVisual(null);
    if (session.started) {
      event.preventDefault();
      if (releaseTarget) {
        void dropPerson(session.person, session.sourceClusterId, releaseTarget);
      } else if (session.sourceGroupId != null && session.outsideFolder) {
        void movePersonOutsideFolder(session.person);
      }
    }
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const targetMatches = (kind: PeopleDropTarget['kind'], id: number) => (
    dragVisual?.target?.kind === kind && dragVisual.target.id === id
  );

  const renderPersonTile = (
    person: PeopleWorkspacePerson,
    sourceGroupId: number | null = null,
  ) => {
    const dragging = dragVisual?.person.id === person.id;
    const dropTarget = targetMatches('person', person.id);
    const personLabel = visiblePersonName(person);
    return (
      <button
        key={`person-${person.id}`}
        type="button"
        data-photo-gallery-item={person.id}
        data-people-drop-kind="person"
        data-people-drop-id={person.id}
        aria-label={personLabel}
        aria-grabbed={dragging}
        title={canEdit
          ? t('photos.peopleWorkspace.overview.personDragTitle')
          : personLabel}
        onClick={(event) => {
          if (suppressClickRef.current) {
            event.preventDefault();
            return;
          }
          onPersonOpen(person.id);
        }}
        onPointerDown={(event) => startPersonDrag(event, person, sourceGroupId)}
        onPointerMove={movePersonDrag}
        onPointerUp={finishPersonDrag}
        onPointerCancel={(event) => cancelPersonDrag(event.pointerId)}
        onTouchMove={(event) => {
          if (dragSessionRef.current?.started) event.preventDefault();
        }}
        onDragStart={(event) => event.preventDefault()}
        onContextMenu={(event) => canEdit && event.preventDefault()}
        className={styles.personTile}
        style={{
          borderRadius: 'var(--radius-3)',
          border: dropTarget
            ? '2px solid var(--accent-primary)'
            : '2px solid transparent',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
            : 'transparent',
          cursor: canEdit ? (dragging ? 'grabbing' : 'grab') : 'pointer',
          touchAction: canEdit ? 'pan-y' : 'manipulation',
          opacity: dragging ? 0.35 : 1,
          transform: dropTarget ? 'scale(1.06)' : 'scale(1)',
        }}
      >
        {dropTarget && (
          <span className={styles.dropFolderBadge}>
            <Folder size={20} />
          </span>
        )}
        {renderFaceAvatar(
          getPersonFaceId(person),
          personLabel,
          avatarSize,
        )}
        <span className={`ui-text-ellipsis ${styles.personName}`}>
          {person.is_unnamed ? '\u00a0' : person.display_name}
        </span>
      </button>
    );
  };

  const renderGroupTile = (group: PersonGroup) => {
    const previewPeople = group.members
      .map((personId) => personById.get(personId))
      .filter((person): person is PeopleWorkspacePerson => Boolean(person))
      .slice(0, 4);
    const dropTarget = targetMatches('group', group.id);
    const cssAvatarSize = typeof avatarSize === 'number' ? `${avatarSize}px` : avatarSize;
    return (
      <button
        key={`group-${group.id}`}
        type="button"
        data-people-drop-kind="group"
        data-people-drop-id={group.id}
        aria-label={t(
          'photos.peopleWorkspace.overview.openFolder',
          { name: group.name },
        )}
        onClick={() => {
          if (!suppressClickRef.current) showGroup(group.id);
        }}
        className={styles.groupTile}
        style={{
          borderRadius: 'var(--radius-3)',
          border: dropTarget
            ? '2px solid var(--accent-primary)'
            : '2px solid transparent',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
            : 'transparent',
          transform: dropTarget ? 'scale(1.08)' : 'scale(1)',
        }}
      >
        <span className={styles.groupCover} style={{
          width: cssAvatarSize,
          height: typeof avatarSize === 'number' ? cssAvatarSize : undefined,
          borderRadius: 'var(--radius-4)',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 22%, var(--surface-color))'
            : 'var(--surface-active)',
          border: dropTarget
            ? '1px solid color-mix(in srgb, var(--accent-primary) 60%, var(--border-color))'
            : '1px solid var(--border-color)',
        }}>
          {previewPeople.length > 0
            ? previewPeople.map((person) => (
              <span
                key={person.id}
                className={styles.groupCoverFace}
              >
                {renderFaceAvatar(
                  getPersonFaceId(person),
                  visiblePersonName(person),
                  '100%',
                )}
              </span>
            ))
            : (
              <Folder
                size={isMobile ? 34 : 44}
                className={styles.groupCoverIcon}
              />
            )}
        </span>
        <span className={`ui-text-ellipsis ${styles.groupName}`}>
          {group.name}
        </span>
        <span className={styles.groupMemberCount}>
          {t('photos.peopleWorkspace.groups.memberCount', {
            count: group.members.length,
          })}
        </span>
      </button>
    );
  };

  return (
    <section className={`people-section ${styles.overview}`}>
      {notice && (
        <div className={styles.notice}>
          {notice}
        </div>
      )}

      <div className={`people-grid-frame ${styles.overviewGrid}`}
        style={{
          gridTemplateColumns,
          opacity: busy ? 0.72 : 1,
        }}
      >
        {rootGroups.map(renderGroupTile)}
        {/* Not `.map(renderPersonTile)`: map would pass its index as `sourceGroupId`,
            and a person outside every folder would drag as if leaving folder 0, 1, 2… */}
        {visiblePeople.map((person) => renderPersonTile(person))}
        {unnamedClusters.map((cluster) => {
          const unknownFaceLabel = t('photos.unknown.face');
          const dragPerson: PeopleWorkspacePerson = {
            id: -cluster.id,
            display_name: '',
            is_unnamed: true,
            representative_face_id: cluster.representative_face_id,
            cluster_ids: [cluster.id],
            asset_count: cluster.asset_count,
            face_count: cluster.face_count,
          };
          const dragging = dragVisual?.person.id === dragPerson.id;
          const dropTarget = targetMatches('cluster', cluster.id);
          return (
            <button
              key={`cluster-${cluster.id}`}
              data-photo-gallery-item={-cluster.id}
              data-people-drop-kind="cluster"
              data-people-drop-id={cluster.id}
              type="button"
              onClick={(event) => {
                if (suppressClickRef.current) {
                  event.preventDefault();
                  return;
                }
                onClusterOpen(cluster.id);
              }}
              onPointerDown={(event) => startPersonDrag(event, dragPerson, null, cluster.id)}
              onPointerMove={movePersonDrag}
              onPointerUp={finishPersonDrag}
              onPointerCancel={(event) => cancelPersonDrag(event.pointerId)}
              onTouchMove={(event) => {
                if (dragSessionRef.current?.started) event.preventDefault();
              }}
              onDragStart={(event) => event.preventDefault()}
              onContextMenu={(event) => canEdit && event.preventDefault()}
              aria-label={unknownFaceLabel}
              aria-grabbed={dragging}
              title={canEdit
                ? t('photos.peopleWorkspace.overview.personDragTitle')
                : unknownFaceLabel}
              className={styles.personTile}
              style={{
                border: dropTarget
                  ? '2px solid var(--accent-primary)'
                  : '2px solid transparent',
                borderRadius: 'var(--radius-3)',
                background: dropTarget
                  ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
                  : 'transparent',
                cursor: canEdit ? (dragging ? 'grabbing' : 'grab') : 'pointer',
                touchAction: canEdit ? 'pan-y' : 'manipulation',
                opacity: dragging ? 0.35 : 1,
                transform: dropTarget ? 'scale(1.06)' : 'scale(1)',
              }}
            >
              {dropTarget && (
                <span className={styles.dropFolderBadge}>
                  <Folder size={20} />
                </span>
              )}
              {renderFaceAvatar(
                cluster.representative_face_id,
                unknownFaceLabel,
                avatarSize,
              )}
              <span
                aria-hidden="true"
                className={styles.clusterNameSpacer}
              >
                {'\u00a0'}
              </span>
            </button>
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
        <span className={`people-busy-badge ${styles.busyIndicator}`}
          aria-label={busy
            ? t('photos.peopleWorkspace.overview.moving')
            : t('common.loading')}
        >
          <Loader2 size={15} className="animate-spin" />
        </span>
      )}

      {openGroup && (
        <div
          className={`modal-backdrop modal-backdrop--center ${styles.folderBackdrop}`}
          role="dialog"
          aria-modal="true"
          aria-label={openGroup.name}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !dragVisual && !busy) {
              returnToPeopleList();
            }
          }}
        >
          <div
            ref={folderDialogRef}
            className={`modal-sheet ${styles.folderSheet}`}
            style={{ border: dragVisual?.outsideFolder ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)', transform: dragVisual?.outsideFolder ? 'scale(0.99)' : 'scale(1)' }}
          >
            <div className={`people-sheet-header ${styles.folderHeader}`}>
              <div className={styles.folderHeaderMain}>
                <button
                  type="button"
                  onClick={() => !busy && returnToPeopleList()}
                  disabled={busy}
                  aria-label={t('photos.peopleWorkspace.groups.back')}
                  title={t('photos.peopleWorkspace.groups.back')}
                  className={styles.backButton}
                  style={{
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  <ArrowLeft size={18} />
                </button>
                <span className={styles.folderIcon}>
                  <Folder size={18} />
                </span>
                <div className={styles.folderTitleBlock}>
                  {renamingGroupId === openGroup.id ? (
                    <div className={styles.renameRow}>
                      <input
                        type="text"
                        value={groupNameDraft}
                        autoFocus
                        maxLength={100}
                        aria-label={t('photos.peopleWorkspace.groups.name')}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => setGroupNameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          // Enter / Escape that confirm or cancel a
                          // conversion are the IME's, not "save" / "cancel" (PA-282).
                          if (isImeComposing(event)) return;
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void saveGroupName();
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            event.stopPropagation();
                            cancelGroupRename();
                          }
                        }}
                        disabled={busy}
                        className={styles.renameInput}
                      />
                      <button
                        type="button"
                        onClick={() => void saveGroupName()}
                        disabled={busy || !groupNameDraft.trim()}
                        aria-label={t('common.save')}
                        title={t('common.save')}
                        className={styles.renameSaveButton}
                        style={{
                          cursor: busy || !groupNameDraft.trim() ? 'default' : 'pointer',
                          opacity: busy || !groupNameDraft.trim() ? 0.5 : 1,
                        }}
                      >
                        <Check size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={cancelGroupRename}
                        disabled={busy}
                        aria-label={t('common.cancel')}
                        title={t('common.cancel')}
                        className={styles.renameCancelButton}
                        style={{
                          cursor: busy ? 'default' : 'pointer',
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ) : (
                    <div className={styles.folderTitleRow}>
                      <h3 className={`ui-text-ellipsis ${styles.folderTitle}`}>
                        {openGroup.name}
                      </h3>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={startGroupRename}
                          disabled={busy}
                          aria-label={t('common.rename')}
                          title={t('common.rename')}
                          className={styles.renameButton}
                          style={{
                            cursor: busy ? 'default' : 'pointer',
                          }}
                        >
                          <Pencil size={14} />
                        </button>
                      )}
                    </div>
                  )}
                  <span className={styles.folderMemberCount}>
                    {t('photos.peopleWorkspace.groups.memberCount', {
                      count: openGroupMembers.length,
                    })}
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
                    className={styles.folderDeleteButton}
                    style={{
                      cursor: busy ? 'default' : 'pointer',
                      opacity: busy ? 0.5 : 1,
                    }}
                  >
                    <Trash2 size={16} />
                    <span>{t('common.delete')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => !busy && returnToPeopleList()}
                  disabled={busy}
                  aria-label={t('common.close')}
                  title={t('common.close')}
                  className={styles.closeButton}
                  style={{
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            <div className={`people-group-body ${styles.folderBody}`}
            >
              {openGroupMembers.length > 0 ? (
                <div className={`people-member-grid ${styles.folderMemberGrid}`}>
                  {openGroupMembers.map((person) => renderPersonTile(person, openGroup.id))}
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
          {dragVisual?.outsideFolder && (
            <div className={styles.releaseOutsideHint}>
              {t('photos.peopleWorkspace.overview.releaseOutside')}
            </div>
          )}
        </div>
      )}

      {openGroup && deleteConfirmOpen && (
        <div
          className={`modal-backdrop modal-backdrop--center ${styles.deleteConfirmBackdrop}`}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="people-group-delete-title"
          aria-describedby="people-group-delete-description"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) {
              setDeleteConfirmOpen(false);
            }
          }}
        >
          <div
            className={`modal-content people-dialog-card ${styles.deleteConfirmCard}`}
          >
            <div className={styles.deleteConfirmBody}>
              <span className={styles.deleteConfirmIcon}>
                <Trash2 size={24} />
              </span>
              <div>
                <h3
                  id="people-group-delete-title"
                  className={styles.deleteConfirmTitle}
                >
                  {t('photos.peopleWorkspace.groups.deleteTitle')}
                </h3>
                <p
                  id="people-group-delete-description"
                  className={styles.deleteConfirmText}
                >
                  {t(
                    'photos.peopleWorkspace.groups.deleteConfirm',
                    { name: openGroup.name },
                  )}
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
                  onClick={() => void deleteOpenGroup()}
                  disabled={busy}
                  className={styles.deleteConfirmButton}
                  style={{
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.6 : 1,
                  }}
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

      {dragVisual && (
        <div className={`people-drag-ghost ${styles.dragGhost}`}
          aria-hidden="true"
          style={{
            left: dragVisual.x,
            top: dragVisual.y,
          }}
        >
          {renderFaceAvatar(
            getPersonFaceId(dragVisual.person),
            visiblePersonName(dragVisual.person),
            isMobile ? 48 : 58,
          )}
          <span className={`ui-text-ellipsis ${styles.dragGhostName}`}>
            {dragVisual.person.is_unnamed ? '\u00a0' : dragVisual.person.display_name}
          </span>
        </div>
      )}
    </section>
  );
};

interface RelationshipsViewProps {
  apiBasePath: string;
  people: PeopleWorkspacePerson[];
  groups: PersonGroup[];
  loading: boolean;
  isMobile: boolean;
  canEdit: boolean;
  onReload: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

export const RelationshipsView: React.FC<RelationshipsViewProps> = ({
  apiBasePath,
  people,
  groups,
  loading,
  isMobile,
  canEdit,
  onReload,
  onError,
}) => {
  const { t } = useTranslation();
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [parentIds, setParentIds] = useState<number[]>([]);
  const [members, setMembers] = useState<number[]>([]);
  const selectedGroup = groups.find((group) => group.id === selectedGroupId) ?? null;
  const groupById = useMemo(
    () => new Map(groups.map((group) => [group.id, group])),
    [groups],
  );
  const roots = useMemo(
    () => groups.filter((group) => group.parent_group_ids.length === 0),
    [groups],
  );
  const assignedPersonIds = useMemo(
    () => new Set(groups.flatMap((group) => group.members)),
    [groups],
  );

  useEffect(() => {
    if (!selectedGroup) {
      setName('');
      setDescription('');
      setParentIds([]);
      setMembers([]);
      return;
    }
    setName(selectedGroup.name);
    setDescription(selectedGroup.description ?? '');
    setParentIds(selectedGroup.parent_group_ids);
    setMembers(selectedGroup.members);
  }, [selectedGroup]);

  useEffect(() => {
    if (selectedGroupId != null && !groups.some((group) => group.id === selectedGroupId)) {
      setSelectedGroupId(null);
    }
  }, [groups, selectedGroupId]);

  const descendantIds = useMemo(() => {
    const result = new Set<number>();
    if (selectedGroupId == null) return result;
    const visit = (id: number) => {
      const group = groupById.get(id);
      for (const childId of group?.child_group_ids ?? []) {
        if (result.has(childId)) continue;
        result.add(childId);
        visit(childId);
      }
    };
    visit(selectedGroupId);
    return result;
  }, [groupById, selectedGroupId]);

  const createGroup = async (parentGroupId?: number) => {
    setSaving(true);
    onError(null);
    try {
      const { data } = await apiClient.post<PersonGroup>(`${apiBasePath}/person-groups`, {
        name: t('photos.peopleWorkspace.groups.newName'),
        parent_group_ids: parentGroupId ? [parentGroupId] : [],
        members: [],
      });
      await onReload();
      setSelectedGroupId(data.id);
      if (parentGroupId) {
        setExpanded((current) => new Set(current).add(parentGroupId));
      }
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.createGroup')));
    } finally {
      setSaving(false);
    }
  };

  const saveGroup = async () => {
    if (!selectedGroup || !name.trim()) return;
    setSaving(true);
    onError(null);
    try {
      await apiClient.patch(`${apiBasePath}/person-groups/${selectedGroup.id}`, {
        name: name.trim(),
        description,
        parent_group_ids: parentIds,
        members,
        exclusive_members: true,
      });
      await onReload();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.saveGroup')));
    } finally {
      setSaving(false);
    }
  };

  const deleteGroup = async () => {
    if (!selectedGroup) return;
    if (!window.confirm(t(
      'photos.peopleWorkspace.groups.deleteConfirm',
      { name: selectedGroup.name },
    ))) return;
    setSaving(true);
    onError(null);
    try {
      await apiClient.delete(`${apiBasePath}/person-groups/${selectedGroup.id}`);
      setSelectedGroupId(null);
      await onReload();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.deleteGroup')));
    } finally {
      setSaving(false);
    }
  };

  const toggleMember = (personId: number) => {
    setMembers((current) => (
      current.includes(personId)
        ? current.filter((id) => id !== personId)
        : [...current, personId]
    ));
  };

  const toggleParent = (groupId: number) => {
    setParentIds((current) => (
      current.includes(groupId)
        ? current.filter((id) => id !== groupId)
        : [...current, groupId]
    ));
  };

  const toggleExpanded = (groupId: number) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const renderTreeNode = (group: PersonGroup, depth: number, path: Set<number>): React.ReactNode => {
    if (path.has(group.id)) return null;
    const nextPath = new Set(path).add(group.id);
    const children = group.child_group_ids
      .map((id) => groupById.get(id))
      .filter((candidate): candidate is PersonGroup => Boolean(candidate));
    const isExpanded = expanded.has(group.id);
    const selected = group.id === selectedGroupId;
    return (
      <div key={`${Array.from(path).join('-')}-${group.id}`}>
        <div className={styles.treeNodeIndent} style={{ paddingLeft: `${depth * 18}px` }}>
          {depth > 0 && (
            <span className={styles.treeConnector} style={{
              left: `${(depth * 18) - 10}px`,
            }} />
          )}
          <div className={styles.treeNodeRow}>
            <button
              type="button"
              onClick={() => children.length > 0 && toggleExpanded(group.id)}
              disabled={children.length === 0}
              aria-label={isExpanded ? 'Collapse' : 'Expand'}
              className={styles.expandToggle}
              style={{
                color: children.length ? 'var(--text-muted)' : 'transparent',
                cursor: children.length ? 'pointer' : 'default',
              }}
            >
              {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            <button
              type="button"
              onClick={() => setSelectedGroupId(group.id)}
              className={styles.treeNodeButton}
              style={{
                borderRadius: 'var(--radius-2)',
                border: selected ? '1px solid var(--accent-border)' : '1px solid transparent',
                background: selected ? 'var(--accent-soft)' : 'var(--surface-hover)',
              }}
            >
              <span className={styles.treeNodeMarker} />
              <span className={styles.treeNodeText}>
                <strong className={`ui-text-ellipsis ${styles.treeNodeName}`}>
                  {group.name}
                </strong>
                <span className={styles.treeNodeMeta}>
                  {t('photos.peopleWorkspace.groups.memberCount', { count: group.members.length })}
                  {group.parent_group_ids.length > 1
                    ? ` · ${t('photos.peopleWorkspace.groups.multiParent', { count: group.parent_group_ids.length })}`
                    : ''}
                </span>
              </span>
            </button>
          </div>
        </div>
        {isExpanded && children.map((child) => renderTreeNode(child, depth + 1, nextPath))}
      </div>
    );
  };

  if (loading && groups.length === 0) {
    return (
      <div className="people-groups-loading" style={{ ...panelStyle, minHeight: 260, display: 'grid', placeItems: 'center' }}>
        <Loader2 size={26} className="animate-spin" />
      </div>
    );
  }

  return (
    <div className={`people-groups-layout ${styles.relationshipsLayout}`}
    >
      <section style={{ ...panelStyle, padding: 'var(--space-5)', minWidth: 0 }}>
        <div className={styles.structureHeader}>
          <div>
            <strong className={styles.structureTitle}>
              {t('photos.peopleWorkspace.groups.structure')}
            </strong>
            <span className={styles.structureHint}>
              {t('photos.peopleWorkspace.groups.structureHint')}
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              className={`ui-primary-action ${styles.addRootButton}`}
              onClick={() => void createGroup()}
              disabled={saving}
              title={t('photos.peopleWorkspace.groups.addRoot')}
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
            </button>
          )}
        </div>

        {groups.length === 0 ? (
          <button
            type="button"
            onClick={() => canEdit && void createGroup()}
            className={styles.emptyTreeButton}
            style={{
              cursor: canEdit ? 'pointer' : 'default',
            }}
          >
            <span className={styles.emptyMessage}>
              <FolderTree size={32} />
              {t('photos.peopleWorkspace.groups.empty')}
            </span>
          </button>
        ) : (
          <div>
            {roots.map((group) => renderTreeNode(group, 0, new Set()))}
          </div>
        )}

        {people.length > 0 && (
          <div className={styles.unassignedFooter}>
            <span className={styles.unassignedCount}>
              {t('photos.peopleWorkspace.groups.unassigned')}
              {' · '}
              {people.filter((person) => !assignedPersonIds.has(person.id)).length}
            </span>
          </div>
        )}
      </section>

      <section style={{ ...panelStyle, padding: 'var(--pad-card)', minWidth: 0 }}>
        {!selectedGroup ? (
          <div className={styles.detailPlaceholder}>
            <span className={styles.detailPlaceholderMessage}>
              <GitBranch size={34} />
              {t('photos.peopleWorkspace.groups.select')}
            </span>
          </div>
        ) : (
          <div className={styles.detailForm}>
            <div className={styles.detailHeader}>
              <div className={styles.detailHeading}>
                <span className={styles.detailMarker} />
                <div className={styles.detailTitleBlock}>
                  <strong className={`ui-text-ellipsis ${styles.detailName}`}>{selectedGroup.name}</strong>
                  <span className={styles.detailMeta}>
                    ID {selectedGroup.id} · {selectedGroup.child_group_ids.length} {t('photos.peopleWorkspace.groups.children')}
                  </span>
                </div>
              </div>
              {canEdit && (
                <div className={styles.detailActions}>
                  <button
                    type="button"
                    className={`ui-secondary-action ${styles.addChildButton}`}
                    onClick={() => void createGroup(selectedGroup.id)}
                    disabled={saving}
                    title={t('photos.peopleWorkspace.groups.addChild')}
                  >
                    <Plus size={15} />
                    {!isMobile && t('photos.peopleWorkspace.groups.child')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteGroup()}
                    disabled={saving}
                    title={t('common.delete')}
                    className={styles.deleteGroupButton}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              )}
            </div>

            <label>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.name')}</span>
              <input className="glass-input" value={name} onChange={(event) => setName(event.target.value)} disabled={!canEdit} />
            </label>

            <label>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.description')}</span>
              <textarea
                className={`glass-input ${styles.descriptionInput}`}
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={!canEdit}
              />
            </label>

            <div>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.parents')}</span>
              <div className={styles.parentList}>
                {groups.filter((group) => group.id !== selectedGroup.id).map((group) => {
                  const disabled = descendantIds.has(group.id);
                  const checked = parentIds.includes(group.id);
                  return (
                    <button
                      key={group.id}
                      type="button"
                      onClick={() => !disabled && canEdit && toggleParent(group.id)}
                      disabled={disabled || !canEdit}
                      aria-pressed={checked}
                      className={styles.parentChip}
                      style={{
                        borderRadius: 'var(--radius-pill)',
                        border: checked ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                        background: checked ? 'var(--accent-soft)' : 'var(--surface-hover)',
                        color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
                        cursor: disabled ? 'not-allowed' : 'pointer',
                        opacity: disabled ? 0.45 : 1,
                      }}
                    >
                      {checked && <Check size={11} className={styles.parentChipCheck} />}
                      {group.name}
                    </button>
                  );
                })}
                {groups.length <= 1 && (
                  <span className={styles.noParentsNote}>
                    {t('photos.peopleWorkspace.groups.noParents')}
                  </span>
                )}
              </div>
            </div>

            <div>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.members')}</span>
              <div className={`people-group-members-grid ${styles.memberList}`}>
                {people.map((person) => {
                  const member = members.includes(person.id);
                  return (
                    <div
                      key={person.id}
                      className={styles.memberCard}
                      style={{
                        borderRadius: 'var(--radius-2)',
                        border: member ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                        background: member ? 'var(--accent-soft)' : 'var(--surface-hover)',
                      }}
                    >
                      <label className={styles.memberLabel} style={{ cursor: canEdit ? 'pointer' : 'default' }}>
                        <input type="checkbox" checked={member} onChange={() => toggleMember(person.id)} disabled={!canEdit} />
                        <span className={`ui-text-ellipsis ${styles.memberName}`}>
                          {person.is_unnamed ? '\u00a0' : person.display_name}
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            </div>

            {canEdit && (
              <button
                type="button"
                className={`ui-primary-action ${styles.saveButton}`}
                onClick={() => void saveGroup()}
                disabled={saving || !name.trim()}
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {t('common.save')}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
};

interface FaceOrganizerProps {
  apiBasePath: string;
  people: PeopleWorkspacePerson[];
  clusters: PeopleWorkspaceCluster[];
  onPeopleReload: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

export const FaceOrganizer: React.FC<FaceOrganizerProps> = ({
  apiBasePath,
  people,
  clusters,
  onPeopleReload,
  onError,
}) => {
  const { t } = useTranslation();
  const [activeClusterId, setActiveClusterId] = useState<number | null>(clusters[0]?.id ?? null);
  const [faces, setFaces] = useState<ClusterFace[]>([]);
  const [selectedFaceIds, setSelectedFaceIds] = useState<Set<number>>(() => new Set());
  const [targetPersonId, setTargetPersonId] = useState<number | ''>('');
  const [newPersonName, setNewPersonName] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'exclude' | 'assign' | 'create' | null>(null);
  const activeCluster = clusters.find((cluster) => cluster.id === activeClusterId) ?? null;

  useEffect(() => {
    if (activeClusterId != null && clusters.some((cluster) => cluster.id === activeClusterId)) return;
    setActiveClusterId(clusters[0]?.id ?? null);
  }, [activeClusterId, clusters]);

  const loadFaces = useCallback(async (clusterId: number) => {
    setLoading(true);
    onError(null);
    try {
      const { data } = await apiClient.get<{ faces?: ClusterFace[] }>(
        `${apiBasePath}/face-clusters/${clusterId}/faces`,
        { params: { limit: 500 } },
      );
      setFaces(Array.isArray(data?.faces) ? data.faces : []);
      setSelectedFaceIds(new Set());
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.loadFaces')));
    } finally {
      setLoading(false);
    }
  }, [apiBasePath, onError, t]);

  useEffect(() => {
    if (activeClusterId != null) void loadFaces(activeClusterId);
    else {
      setFaces([]);
      setSelectedFaceIds(new Set());
    }
  }, [activeClusterId, loadFaces]);

  const selectedIds = Array.from(selectedFaceIds);
  const allSelected = faces.length > 0 && faces.every((item) => selectedFaceIds.has(item.face.id));

  const toggleFace = (faceId: number) => {
    setSelectedFaceIds((current) => {
      const next = new Set(current);
      if (next.has(faceId)) next.delete(faceId);
      else next.add(faceId);
      return next;
    });
  };

  const splitSelected = async () => {
    const { data } = await apiClient.post<PeopleWorkspaceCluster>(`${apiBasePath}/face-clusters/split`, {
      face_ids: selectedIds,
      note: 'people_workspace_reassignment',
    });
    return data;
  };

  const clusterForSelectedFaces = async () => {
    if (activeCluster && allSelected) return activeCluster;
    return splitSelected();
  };

  const refreshAfterAction = async () => {
    if (activeClusterId != null) await loadFaces(activeClusterId);
    await onPeopleReload();
  };

  const excludeSelected = async () => {
    if (selectedIds.length === 0) return;
    setBusyAction('exclude');
    onError(null);
    try {
      await Promise.all(selectedIds.map((faceId) => (
        apiClient.post(`${apiBasePath}/faces/${faceId}/ignore`, { note: 'people_workspace_excluded' })
      )));
      await refreshAfterAction();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.excludeFaces')));
    } finally {
      setBusyAction(null);
    }
  };

  const assignSelected = async () => {
    if (selectedIds.length === 0 || targetPersonId === '') return;
    setBusyAction('assign');
    onError(null);
    try {
      const cluster = await clusterForSelectedFaces();
      await apiClient.post(`${apiBasePath}/face-clusters/${cluster.id}/person`, {
        person_id: targetPersonId,
        relation: 'confirmed',
      });
      await refreshAfterAction();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.assignFaces')));
    } finally {
      setBusyAction(null);
    }
  };

  const createPersonFromSelected = async () => {
    if (selectedIds.length === 0 || !newPersonName.trim()) return;
    setBusyAction('create');
    onError(null);
    try {
      const cluster = await clusterForSelectedFaces();
      await apiClient.post(`${apiBasePath}/people`, {
        display_name: newPersonName.trim(),
        aliases: [],
        cluster_ids: [cluster.id],
      });
      setNewPersonName('');
      await refreshAfterAction();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.createPerson')));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className={`people-faces-layout ${styles.faceOrganizerLayout}`}
    >
      <section style={{ ...panelStyle, padding: 'var(--space-5)', minWidth: 0 }}>
        <strong className={styles.clustersTitle}>
          {t('photos.peopleWorkspace.faces.clusters')}
        </strong>
        <span className={styles.clustersHint}>
          {t('photos.peopleWorkspace.faces.clustersHint')}
        </span>
        <div className={`people-cluster-list ${styles.clusterList}`}>
          {clusters.map((cluster) => {
            const active = cluster.id === activeClusterId;
            return (
              <button className={`people-cluster-item ${styles.clusterItem}`}
                key={cluster.id}
                type="button"
                onClick={() => setActiveClusterId(cluster.id)}
                style={{
                  borderRadius: 'var(--radius-3)',
                  border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                  background: active ? 'var(--accent-soft)' : 'var(--surface-hover)',
                }}
              >
                <img
                  src={cluster.representative_face_id
                    ? `${apiBasePath}/faces/${cluster.representative_face_id}/thumbnail`
                    : ''}
                  alt=""
                  className={styles.clusterThumb}
                />
                <span className={styles.clusterText}>
                  <strong className={`ui-text-ellipsis ${styles.clusterName}`}>
                    {cluster.person_name || t('photos.peopleWorkspace.faces.unknown')}
                  </strong>
                  <span className={styles.clusterMeta}>
                    {t('photos.peopleWorkspace.faces.faceCount', { count: cluster.face_count })}
                    {' · '}
                    #{cluster.id}
                  </span>
                </span>
                <ChevronRight size={14} className={styles.clusterChevron} />
              </button>
            );
          })}
        </div>
      </section>

      <section style={{ ...panelStyle, padding: 'var(--pad-card)', minWidth: 0 }}>
        {!activeCluster ? (
          <div className={styles.facesEmpty}>
            {t('photos.peopleWorkspace.faces.empty')}
          </div>
        ) : (
          <>
            <div className={styles.facesHeader}>
              <div>
                <strong className={styles.activeClusterName}>
                  {activeCluster.person_name || t('photos.peopleWorkspace.faces.unknown')}
                </strong>
                <span className={styles.selectHint}>
                  {t('photos.peopleWorkspace.faces.selectHint')}
                </span>
              </div>
              <button
                type="button"
                className="ui-secondary-action"
                onClick={() => setSelectedFaceIds(allSelected ? new Set() : new Set(faces.map((item) => item.face.id)))}
                disabled={faces.length === 0}
              >
                <Check size={15} />
                {allSelected
                  ? t('photos.peopleWorkspace.faces.clearSelection')
                  : t('photos.peopleWorkspace.faces.selectAll')}
              </button>
            </div>

            {loading ? (
              <div className={styles.facesLoading}>
                <Loader2 size={26} className="animate-spin" />
              </div>
            ) : (
              <div className={`people-face-grid ${styles.faceGrid}`}>
                {faces.map((item) => {
                  const selected = selectedFaceIds.has(item.face.id);
                  return (
                    <button
                      key={item.face.id}
                      type="button"
                      onClick={() => toggleFace(item.face.id)}
                      aria-pressed={selected}
                      title={item.asset.filename}
                      className={styles.faceTile}
                      style={{
                        borderRadius: 'var(--radius-3)',
                        border: selected ? '3px solid var(--accent-primary)' : '1px solid var(--border-color)',
                      }}
                    >
                      <img
                        src={`${apiBasePath}/faces/${item.face.id}/thumbnail`}
                        alt={item.asset.filename}
                        loading="lazy"
                        className={styles.faceThumb}
                      />
                      <span className={styles.faceCheck} style={{
                        // 顔サムネの上に乗るので未選択側は --on-media-*
                        // (--border-strong は light で暗い罫線になり、黒いプレートに沈む)。
                        background: selected ? 'var(--accent-solid)' : 'var(--on-media-plate)',
                      }}>
                        {selected && <Check size={13} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className={`people-face-actions ${styles.faceActions}`}>
              <button
                type="button"
                onClick={() => void excludeSelected()}
                disabled={selectedIds.length === 0 || busyAction !== null}
                className={styles.excludeButton}
                style={{
                  cursor: selectedIds.length ? 'pointer' : 'not-allowed',
                }}
              >
                {busyAction === 'exclude' ? <Loader2 size={16} className="animate-spin" /> : <ShieldX size={16} />}
                {t('photos.peopleWorkspace.faces.exclude')}
              </button>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.assignExisting')}</span>
                <div className={styles.fieldRow}>
                  <select
                    className="glass-input"
                    value={targetPersonId}
                    onChange={(event) => setTargetPersonId(event.target.value ? Number(event.target.value) : '')}
                  >
                    <option value="">{t('photos.peopleWorkspace.faces.choosePerson')}</option>
                    {people.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.is_unnamed ? '\u00a0' : person.display_name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={`ui-primary-action ${styles.fieldSubmit}`}
                    onClick={() => void assignSelected()}
                    disabled={selectedIds.length === 0 || targetPersonId === '' || busyAction !== null}
                    title={t('photos.peopleWorkspace.faces.move')}
                  >
                    {busyAction === 'assign' ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.createDifferent')}</span>
                <div className={styles.fieldRow}>
                  <input
                    className="glass-input"
                    value={newPersonName}
                    onChange={(event) => setNewPersonName(event.target.value)}
                    placeholder={t('photos.peopleWorkspace.faces.newPersonName')}
                  />
                  <button
                    type="button"
                    className={`ui-primary-action ${styles.fieldSubmit}`}
                    onClick={() => void createPersonFromSelected()}
                    disabled={selectedIds.length === 0 || !newPersonName.trim() || busyAction !== null}
                    title={t('photos.peopleWorkspace.faces.create')}
                  >
                    {busyAction === 'create' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                  </button>
                </div>
              </div>
            </div>

            <div className={styles.reversibleHint}>
              <GitBranch size={12} />
              {t('photos.peopleWorkspace.faces.reversibleHint')}
            </div>
          </>
        )}
      </section>
    </div>
  );
};

export default PeopleWorkspace;
