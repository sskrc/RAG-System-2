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
        t('photos.peopleWorkspace.errors.loadGroups', 'Failed to load groups'),
      ));
    } finally {
      setGroupsLoading(false);
    }
  }, [apiBasePath, t]);

  useEffect(() => {
    if (!groupsLoaded) {
      void loadGroups();
    }
  }, [groupsLoaded, loadGroups]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', minWidth: 0 }}>
      {workspaceError && (
        <div style={{
          margin: isMobile ? '0 var(--space-5)' : 0,
          padding: 'var(--space-5)',
          borderRadius: 'var(--radius-2)',
          color: 'var(--danger)',
          background: 'var(--danger-soft)',
          border: '1px solid var(--danger-border)',
        }}>
          {workspaceError}
        </div>
      )}

      <PeopleOverview
        apiBasePath={apiBasePath}
        people={people}
        clusters={clusters}
        groups={groups}
        loading={groupsLoading}
        isMobile={isMobile}
        canEdit={canEdit}
        gridTemplateColumns={gridTemplateColumns}
        avatarSize={avatarSize}
        renderFaceAvatar={renderFaceAvatar}
        onPersonOpen={onPersonOpen}
        onClusterOpen={onClusterOpen}
        onReload={loadGroups}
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

const PERSON_GROUP_HISTORY_KEY = '__ragPersonGroup';

const getPersonGroupHistoryId = (state: unknown = window.history.state) => {
  if (!state || typeof state !== 'object') return null;
  const groupId = (state as Record<string, unknown>)[PERSON_GROUP_HISTORY_KEY];
  return typeof groupId === 'number' && Number.isSafeInteger(groupId) && groupId > 0
    ? groupId
    : null;
};

const writePersonGroupHistoryId = (
  method: 'pushState' | 'replaceState',
  groupId: number,
) => {
  const currentState = window.history.state;
  const nextState = currentState && typeof currentState === 'object'
    ? { ...currentState, [PERSON_GROUP_HISTORY_KEY]: groupId }
    : { [PERSON_GROUP_HISTORY_KEY]: groupId };
  window.history[method](
    nextState,
    '',
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );
};

interface PeopleOverviewProps {
  apiBasePath: string;
  people: PeopleWorkspacePerson[];
  clusters: PeopleWorkspaceCluster[];
  groups: PersonGroup[];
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
  const [openGroupId, setOpenGroupId] = useState<number | null>(null);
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
    if (openGroupId != null && !groupById.has(openGroupId)) {
      setOpenGroupId(null);
      setRenamingGroupId(null);
      setGroupNameDraft('');
      setDeleteConfirmOpen(false);
    }
  }, [groupById, openGroupId]);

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
      if (event.key !== 'Escape' || busy) return;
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
        'Renamed the group to “{{name}}”',
        { name: nextName },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.saveGroup', 'Failed to save group'),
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
        'Deleted the group “{{name}}”',
        { name: deletedGroupName },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.deleteGroup', 'Failed to delete group'),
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
      ? t('photos.unknown.face', 'Unknown face')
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
          name: t('photos.peopleWorkspace.overview.newFolderName', 'New group'),
          parent_group_ids: [],
          members: [sourcePersonId, targetPersonId],
          exclusive_members: true,
        });
        await Promise.all([onReload(), onPeopleReload()]);
        showGroup(data.id);
        setNotice(t(
          'photos.peopleWorkspace.overview.created',
          'Created a group for {{first}} and {{second}}',
          {
            first: visiblePersonName(person),
            second: targetPerson
              ? visiblePersonName(targetPerson)
              : t('photos.unknown.face', 'Unknown face'),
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
          'Moved {{person}} to {{group}}',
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
          ? t('photos.peopleWorkspace.errors.createGroup', 'Failed to create group')
          : t('photos.peopleWorkspace.errors.saveGroup', 'Failed to save group'),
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
        'Moved {{person}} out of the group',
        { person: visiblePersonName(person) },
      ));
    } catch (error: unknown) {
      onError(readError(
        error,
        t('photos.peopleWorkspace.errors.saveGroup', 'Failed to save group'),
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
          ? t(
            'photos.peopleWorkspace.overview.personDragTitle',
            'Hold and drag to move this person',
          )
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
        style={{
          width: '100%',
          minWidth: 0,
          padding: 'var(--space-3) var(--space-2) var(--space-4)',
          borderRadius: 'var(--radius-3)',
          border: dropTarget
            ? '2px solid var(--accent-primary)'
            : '2px solid transparent',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
            : 'transparent',
          color: 'var(--text-primary)',
          textAlign: 'center',
          cursor: canEdit ? (dragging ? 'grabbing' : 'grab') : 'pointer',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 'var(--space-3)',
          touchAction: canEdit ? 'pan-y' : 'manipulation',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          opacity: dragging ? 0.35 : 1,
          transform: dropTarget ? 'scale(1.06)' : 'scale(1)',
          transition: 'transform var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard), opacity var(--duration-fast) var(--ease-standard)',
          position: 'relative',
        }}
      >
        {dropTarget && (
          <span style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: 38,
            height: 38,
            borderRadius: 'var(--radius-3)',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--text-on-accent)',
            background: 'var(--accent-primary)',
            border: '3px solid var(--surface-color)',
            boxShadow: 'var(--shadow-md)',
            transform: 'translate(-50%, -65%)',
            zIndex: 2,
            pointerEvents: 'none',
          }}>
            <Folder size={20} />
          </span>
        )}
        {renderFaceAvatar(
          getPersonFaceId(person),
          personLabel,
          avatarSize,
        )}
        <span className="ui-text-ellipsis" style={{
          width: '100%',
          minHeight: '15px',
          color: 'var(--text-primary)',
          fontSize: 'var(--text-2)',
          fontWeight: 'var(--weight-bold)',
          lineHeight: 'var(--leading-tight)',
          pointerEvents: 'none',
}}>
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
          'Open {{name}}',
          { name: group.name },
        )}
        onClick={() => {
          if (!suppressClickRef.current) showGroup(group.id);
        }}
        style={{
          width: '100%',
          minWidth: 0,
          padding: 'var(--space-3) var(--space-2) var(--space-4)',
          borderRadius: 'var(--radius-3)',
          border: dropTarget
            ? '2px solid var(--accent-primary)'
            : '2px solid transparent',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
            : 'transparent',
          color: 'var(--text-primary)',
          textAlign: 'center',
          cursor: 'pointer',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 'var(--space-3)',
          transform: dropTarget ? 'scale(1.08)' : 'scale(1)',
          transition: 'transform var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard)',
        }}
      >
        <span style={{
          width: cssAvatarSize,
          height: typeof avatarSize === 'number' ? cssAvatarSize : undefined,
          aspectRatio: '1 / 1',
          borderRadius: 'var(--radius-4)',
          padding: '11%',
          boxSizing: 'border-box',
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(2, minmax(0, 1fr))',
          gap: '5%',
          alignItems: 'center',
          justifyItems: 'center',
          overflow: 'hidden',
          background: dropTarget
            ? 'color-mix(in srgb, var(--accent-primary) 22%, var(--surface-color))'
            : 'var(--surface-active)',
          border: dropTarget
            ? '1px solid color-mix(in srgb, var(--accent-primary) 60%, var(--border-color))'
            : '1px solid var(--border-color)',
          boxShadow: 'var(--shadow-md)',
          pointerEvents: 'none',
        }}>
          {previewPeople.length > 0
            ? previewPeople.map((person) => (
              <span
                key={person.id}
                style={{ width: '100%', minWidth: 0, aspectRatio: '1 / 1' }}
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
                style={{ gridColumn: '1 / -1', gridRow: '1 / -1' }}
              />
            )}
        </span>
        <span className="ui-text-ellipsis" style={{
          width: '100%',
          color: 'var(--text-primary)',
          fontSize: 'var(--text-2)',
          fontWeight: 'var(--weight-bold)',
          lineHeight: 'var(--leading-tight)',
          pointerEvents: 'none',
}}>
          {group.name}
        </span>
        <span style={{
          marginTop: '-4px',
          color: 'var(--text-muted)',
          fontSize: 'var(--text-1)',
          pointerEvents: 'none',
        }}>
          {t('photos.peopleWorkspace.groups.memberCount', '{{count}} people', {
            count: group.members.length,
          })}
        </span>
      </button>
    );
  };

  return (
    <section style={{ padding: isMobile ? '0 var(--space-5)' : 0, minWidth: 0, position: 'relative' }}>
      {notice && (
        <div style={{
          marginBottom: 'var(--space-4)',
          padding: 'var(--space-4) var(--space-5)',
          borderRadius: 'var(--radius-2)',
          // 三者そろってアクセントのティント組。--accent-on-soft は
          // 「そのティントの上に乗るラベル」で、白混ぜだと light で
          // 淡いインディゴ同士になって読めなくなる。
          color: 'var(--accent-on-soft)',
          background: 'var(--accent-soft)',
          border: '1px solid var(--accent-border)',
          fontSize: 'var(--text-2)',
          fontWeight: 'var(--weight-bold)',
        }}>
          {notice}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns,
          gap: 'var(--space-5) var(--space-4)',
          alignItems: 'start',
          minHeight: isMobile ? 180 : 220,
          opacity: busy ? 0.72 : 1,
          transition: 'opacity var(--duration-fast) var(--ease-standard)',
        }}
      >
        {rootGroups.map(renderGroupTile)}
        {visiblePeople.map(renderPersonTile)}
        {unnamedClusters.map((cluster) => {
          const unknownFaceLabel = t('photos.unknown.face', 'Unknown face');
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
                ? t(
                  'photos.peopleWorkspace.overview.personDragTitle',
                  'Hold and drag to move this person',
                )
                : unknownFaceLabel}
              style={{
                width: '100%',
                minWidth: 0,
                padding: 'var(--space-3) var(--space-2) var(--space-4)',
                border: dropTarget
                  ? '2px solid var(--accent-primary)'
                  : '2px solid transparent',
                borderRadius: 'var(--radius-3)',
                background: dropTarget
                  ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)'
                  : 'transparent',
                color: 'var(--text-primary)',
                textAlign: 'center',
                cursor: canEdit ? (dragging ? 'grabbing' : 'grab') : 'pointer',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 'var(--space-3)',
                touchAction: canEdit ? 'pan-y' : 'manipulation',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                opacity: dragging ? 0.35 : 1,
                transform: dropTarget ? 'scale(1.06)' : 'scale(1)',
                transition: 'transform var(--duration-fast) var(--ease-standard), background var(--duration-fast) var(--ease-standard), opacity var(--duration-fast) var(--ease-standard)',
                position: 'relative',
              }}
            >
              {dropTarget && (
                <span style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 38,
                  height: 38,
                  borderRadius: 'var(--radius-3)',
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--text-on-accent)',
                  background: 'var(--accent-primary)',
                  border: '3px solid var(--surface-color)',
                  boxShadow: 'var(--shadow-md)',
                  transform: 'translate(-50%, -65%)',
                  zIndex: 2,
                  pointerEvents: 'none',
                }}>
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
                style={{
                  width: '100%',
                  minHeight: '15px',
                  color: 'var(--text-primary)',
                  fontSize: 'var(--text-2)',
                  fontWeight: 'var(--weight-bold)',
                  lineHeight: 'var(--leading-tight)',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                }}
              >
                {'\u00a0'}
              </span>
            </button>
          );
        })}
        {rootGroups.length === 0
          && visiblePeople.length === 0
          && unnamedClusters.length === 0 && (
          <div style={{
            gridColumn: '1 / -1',
            minHeight: isMobile ? 170 : 220,
            borderRadius: 'var(--radius-3)',
            border: '1px dashed var(--border-color)',
            color: 'var(--text-muted)',
            display: 'grid',
            placeItems: 'center',
            textAlign: 'center',
          }}>
            <span style={{ display: 'grid', justifyItems: 'center', gap: 'var(--space-4)' }}>
              <Users size={34} />
              {t('photos.empty.noPeople', 'No named people')}
            </span>
          </div>
        )}
      </div>

      {(loading || busy) && (
        <span
          aria-label={busy
            ? t('photos.peopleWorkspace.overview.moving', 'Moving')
            : t('common.loading', 'Loading')}
          style={{
            position: 'absolute',
            top: 8,
            right: isMobile ? 20 : 8,
            width: 30,
            height: 30,
            borderRadius: 'var(--radius-pill)',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--text-muted)',
            background: 'color-mix(in srgb, var(--surface-color) 82%, transparent)',
            border: '1px solid var(--border-color)',
            zIndex: 3,
          }}
        >
          <Loader2 size={15} className="animate-spin" />
        </span>
      )}

      {openGroup && (
        <div
          className="modal-backdrop modal-backdrop--center"
          role="dialog"
          aria-modal="true"
          aria-label={openGroup.name}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !dragVisual && !busy) {
              returnToPeopleList();
            }
          }}
          style={{ padding: 'var(--space-6)', '--backdrop-blur': '10px' }}
        >
          <div
            ref={folderDialogRef}
            className="modal-sheet"
            style={{ width: '100%', maxWidth: '720px', maxHeight: '90vh', background: 'linear-gradient(180deg, var(--sheet-top), var(--sheet-bottom))', borderRadius: 'var(--radius-4)', border: dragVisual?.outsideFolder ? '1px solid var(--accent-primary)' : '1px solid var(--border-color)', transform: dragVisual?.outsideFolder ? 'scale(0.99)' : 'scale(1)', transition: 'border var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard)' }}
          >
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 'var(--space-5)',
              padding: isMobile ? 'var(--space-6)' : 'var(--space-6) var(--space-7)',
              borderBottom: '1px solid var(--border-color)',
              background: 'var(--surface-color)',
              color: 'var(--text-primary)',
            }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-5)',
                minWidth: 0,
                flex: '1 1 auto',
              }}>
                <button
                  type="button"
                  onClick={() => !busy && returnToPeopleList()}
                  disabled={busy}
                  aria-label={t(
                    'photos.peopleWorkspace.groups.back',
                    'Back to people',
                  )}
                  title={t(
                    'photos.peopleWorkspace.groups.back',
                    'Back to people',
                  )}
                  style={{
                    width: 32,
                    height: 32,
                    padding: 0,
                    borderRadius: 'var(--radius-2)',
                    border: '1px solid var(--border-color)',
                    display: 'grid',
                    placeItems: 'center',
                    flex: '0 0 auto',
                    background: 'var(--surface-hover)',
                    color: 'var(--text-secondary)',
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  <ArrowLeft size={18} />
                </button>
                <span style={{
                  width: 36,
                  height: 36,
                  borderRadius: 'var(--radius-2)',
                  display: 'grid',
                  placeItems: 'center',
                  flex: '0 0 auto',
                  color: 'var(--text-on-accent)',
                  background: 'var(--accent-primary)',
                }}>
                  <Folder size={18} />
                </span>
                <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                  {renamingGroupId === openGroup.id ? (
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-3)',
                      maxWidth: '420px',
                    }}>
                      <input
                        type="text"
                        value={groupNameDraft}
                        autoFocus
                        maxLength={100}
                        aria-label={t('photos.peopleWorkspace.groups.name', 'Name')}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => setGroupNameDraft(event.target.value)}
                        onKeyDown={(event) => {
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
                        style={{
                          width: '100%',
                          minWidth: 0,
                          height: 32,
                          padding: '0 var(--space-4)',
                          borderRadius: 'var(--radius-2)',
                          border: '1px solid var(--accent-primary)',
                          // no-outline: autoFocus edit field that exists only while editing; the caret is the mark
                          outline: 'none',
                          color: 'var(--text-primary)',
                          background: 'var(--surface-active)',
                          fontSize: 'var(--text-4)',
                          fontWeight: 'var(--weight-bold)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => void saveGroupName()}
                        disabled={busy || !groupNameDraft.trim()}
                        aria-label={t('common.save', 'Save')}
                        title={t('common.save', 'Save')}
                        style={{
                          width: 30,
                          height: 30,
                          padding: 0,
                          borderRadius: 'var(--radius-2)',
                          border: '1px solid var(--border-color)',
                          display: 'grid',
                          placeItems: 'center',
                          color: 'var(--text-on-accent)',
                          background: 'var(--accent-primary)',
                          cursor: busy || !groupNameDraft.trim() ? 'default' : 'pointer',
                          opacity: busy || !groupNameDraft.trim() ? 0.5 : 1,
                          flex: '0 0 auto',
                        }}
                      >
                        <Check size={15} />
                      </button>
                      <button
                        type="button"
                        onClick={cancelGroupRename}
                        disabled={busy}
                        aria-label={t('common.cancel', 'Cancel')}
                        title={t('common.cancel', 'Cancel')}
                        style={{
                          width: 30,
                          height: 30,
                          padding: 0,
                          borderRadius: 'var(--radius-2)',
                          border: '1px solid var(--border-color)',
                          display: 'grid',
                          placeItems: 'center',
                          color: 'var(--text-secondary)',
                          background: 'var(--surface-hover)',
                          cursor: busy ? 'default' : 'pointer',
                          flex: '0 0 auto',
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ) : (
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-3)',
                      minWidth: 0,
                    }}>
                      <h3 className="ui-text-ellipsis" style={{
                        margin: 0,
                        color: 'var(--text-primary)',
                        fontSize: 'var(--text-4)',
                        fontWeight: 'var(--weight-bold)',
}}>
                        {openGroup.name}
                      </h3>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={startGroupRename}
                          disabled={busy}
                          aria-label={t('common.rename', 'Rename')}
                          title={t('common.rename', 'Rename')}
                          style={{
                            width: 27,
                            height: 27,
                            padding: 0,
                            borderRadius: 'var(--radius-2)',
                            border: 'none',
                            display: 'grid',
                            placeItems: 'center',
                            color: 'var(--text-secondary)',
                            background: 'transparent',
                            cursor: busy ? 'default' : 'pointer',
                            flex: '0 0 auto',
                          }}
                        >
                          <Pencil size={14} />
                        </button>
                      )}
                    </div>
                  )}
                  <span style={{
                    display: 'block',
                    marginTop: 'var(--space-1)',
                    color: 'var(--text-secondary)',
                    fontSize: 'var(--text-2)',
                  }}>
                    {t('photos.peopleWorkspace.groups.memberCount', '{{count}} people', {
                      count: openGroupMembers.length,
                    })}
                  </span>
                </div>
              </div>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-3)',
                flex: '0 0 auto',
              }}>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setDeleteConfirmOpen(true)}
                    disabled={busy}
                    aria-label={t('common.delete', 'Delete')}
                    title={t('common.delete', 'Delete')}
                    style={{
                      height: 32,
                      padding: '0 var(--space-4)',
                      borderRadius: 'var(--radius-2)',
                      border: '1px solid var(--danger-border)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 'var(--space-2)',
                      background: 'var(--danger-soft)',
                      color: 'var(--danger)',
                      cursor: busy ? 'default' : 'pointer',
                      opacity: busy ? 0.5 : 1,
                      fontSize: 'var(--text-2)',
                      fontWeight: 'var(--weight-bold)',
                    }}
                  >
                    <Trash2 size={16} />
                    <span>{t('common.delete', 'Delete')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => !busy && returnToPeopleList()}
                  disabled={busy}
                  aria-label={t('common.close', 'Close')}
                  title={t('common.close', 'Close')}
                  style={{
                    width: 32,
                    height: 32,
                    padding: 0,
                    border: 'none',
                    display: 'grid',
                    placeItems: 'center',
                    background: 'transparent',
                    color: 'var(--text-secondary)',
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  <X size={20} />
                </button>
              </div>
            </div>

            <div
              style={{
                minHeight: isMobile ? 300 : 360,
                padding: isMobile ? 'var(--space-6) var(--space-5) var(--space-7)' : 'var(--space-7) var(--space-8) var(--space-8)',
                overflowY: 'auto',
              }}
            >
              {openGroupMembers.length > 0 ? (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile
                    ? 'repeat(3, minmax(0, 1fr))'
                    : 'repeat(auto-fill, minmax(128px, 1fr))',
                  gap: isMobile ? 'var(--space-6) var(--space-4)' : 'var(--space-6) var(--space-5)',
                  alignItems: 'start',
                }}>
                  {openGroupMembers.map((person) => renderPersonTile(person, openGroup.id))}
                </div>
              ) : (
                <div style={{
                  minHeight: isMobile ? 270 : 320,
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--text-secondary)',
                  textAlign: 'center',
                }}>
                  <span style={{ display: 'grid', justifyItems: 'center', gap: 'var(--space-4)' }}>
                    <Folder size={42} />
                    {t('photos.peopleWorkspace.overview.emptyFolder', 'This group is empty')}
                  </span>
                </div>
              )}
            </div>
          </div>
          {dragVisual?.outsideFolder && (
            <div style={{
              position: 'fixed',
              left: '50%',
              bottom: 28,
              transform: 'translateX(-50%)',
              padding: 'var(--space-4) var(--space-5)',
              borderRadius: 'var(--radius-2)',
              color: 'var(--on-solid)',
              background: 'var(--accent-solid)',
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-lg)',
              fontSize: 'var(--text-2)',
              fontWeight: 'var(--weight-bold)',
              pointerEvents: 'none',
            }}>
              {t('photos.peopleWorkspace.overview.releaseOutside', 'Release to move outside')}
            </div>
          )}
        </div>
      )}

      {openGroup && deleteConfirmOpen && (
        <div
          className="modal-backdrop modal-backdrop--center"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="people-group-delete-title"
          aria-describedby="people-group-delete-description"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) {
              setDeleteConfirmOpen(false);
            }
          }}
          style={{ zIndex: 'var(--z-overlay-stacked)', padding: 'var(--space-7)', '--backdrop-blur': '8px' }}
        >
          <div
            className="modal-content"
            style={{ width: '100%', maxWidth: '420px', padding: isMobile ? 'var(--space-8) var(--space-7) var(--space-7)' : 'var(--space-8)' }}
          >
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 'var(--space-6)',
              textAlign: 'center',
            }}>
              <span style={{
                width: 52,
                height: 52,
                borderRadius: 'var(--radius-4)',
                display: 'grid',
                placeItems: 'center',
                color: 'var(--danger)',
                background: 'var(--danger-soft)',
                border: '1px solid var(--danger-border)',
              }}>
                <Trash2 size={24} />
              </span>
              <div>
                <h3
                  id="people-group-delete-title"
                  style={{
                    margin: 0,
                    fontSize: 'var(--text-5)',
                    fontWeight: 'var(--weight-bold)',
                  }}
                >
                  {t('photos.peopleWorkspace.groups.deleteTitle', 'Delete group')}
                </h3>
                <p
                  id="people-group-delete-description"
                  style={{
                    margin: 'var(--space-4) 0 0',
                    color: 'var(--text-secondary)',
                    fontSize: 'var(--text-3)',
                    lineHeight: 'var(--leading-loose)',
                  }}
                >
                  {t(
                    'photos.peopleWorkspace.groups.deleteConfirm',
                    'Delete “{{name}}”? People and child groups will remain.',
                    { name: openGroup.name },
                  )}
                </p>
              </div>
              <div style={{
                display: 'flex',
                gap: 'var(--space-4)',
                width: '100%',
                marginTop: 'var(--space-2)',
              }}>
                <button
                  type="button"
                  className="ui-secondary-action"
                  autoFocus
                  onClick={() => setDeleteConfirmOpen(false)}
                  disabled={busy}
                  style={{
                    flex: 1,
                    justifyContent: 'center',
                    padding: 'var(--space-4) var(--space-5)',
                  }}
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void deleteOpenGroup()}
                  disabled={busy}
                  style={{
                    flex: 1,
                    minHeight: 40,
                    padding: 'var(--space-4) var(--space-5)',
                    borderRadius: 'var(--radius-2)',
                    border: '1px solid var(--danger-border)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 'var(--space-3)',
                    color: 'var(--on-solid)',
                    background: 'var(--danger-solid)',
                    boxShadow: '0 6px 18px var(--danger-border)',
                    cursor: busy ? 'default' : 'pointer',
                    opacity: busy ? 0.6 : 1,
                    fontSize: 'var(--text-3)',
                    fontWeight: 'var(--weight-bold)',
                  }}
                >
                  {busy
                    ? <Loader2 size={16} className="animate-spin" />
                    : <Trash2 size={16} />}
                  {t('common.delete', 'Delete')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {dragVisual && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: dragVisual.x,
            top: dragVisual.y,
            width: isMobile ? 74 : 92,
            padding: 'var(--space-4)',
            borderRadius: 'var(--radius-3)',
            border: '1px solid var(--accent-primary)',
            background: 'var(--panel-strong)',
            boxShadow: 'var(--shadow-lg)',
            color: 'var(--text-primary)',
            pointerEvents: 'none',
            zIndex: 'var(--z-overlay)',
            transform: 'translate(-50%, -62%) scale(1.02)',
            display: 'grid',
            justifyItems: 'center',
            gap: 'var(--space-2)',
          }}
        >
          {renderFaceAvatar(
            getPersonFaceId(dragVisual.person),
            visiblePersonName(dragVisual.person),
            isMobile ? 48 : 58,
          )}
          <span className="ui-text-ellipsis" style={{
            width: '100%',
            minHeight: '12px',
            fontSize: 'var(--text-1)',
            fontWeight: 'var(--weight-bold)',
            textAlign: 'center',
}}>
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
        name: t('photos.peopleWorkspace.groups.newName', 'New group'),
        parent_group_ids: parentGroupId ? [parentGroupId] : [],
        members: [],
      });
      await onReload();
      setSelectedGroupId(data.id);
      if (parentGroupId) {
        setExpanded((current) => new Set(current).add(parentGroupId));
      }
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.createGroup', 'Failed to create group')));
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
      onError(readError(error, t('photos.peopleWorkspace.errors.saveGroup', 'Failed to save group')));
    } finally {
      setSaving(false);
    }
  };

  const deleteGroup = async () => {
    if (!selectedGroup) return;
    if (!window.confirm(t(
      'photos.peopleWorkspace.groups.deleteConfirm',
      'Delete “{{name}}”? People and child groups will remain.',
      { name: selectedGroup.name },
    ))) return;
    setSaving(true);
    onError(null);
    try {
      await apiClient.delete(`${apiBasePath}/person-groups/${selectedGroup.id}`);
      setSelectedGroupId(null);
      await onReload();
    } catch (error: unknown) {
      onError(readError(error, t('photos.peopleWorkspace.errors.deleteGroup', 'Failed to delete group')));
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
        <div style={{ position: 'relative', paddingLeft: `${depth * 18}px` }}>
          {depth > 0 && (
            <span style={{
              position: 'absolute',
              left: `${(depth * 18) - 10}px`,
              top: 0,
              bottom: 0,
              width: 12,
              borderLeft: '1px solid color-mix(in srgb, var(--text-muted) 30%, transparent)',
              borderBottom: '1px solid color-mix(in srgb, var(--text-muted) 30%, transparent)',
              borderBottomLeftRadius: 'var(--radius-2)',
              pointerEvents: 'none',
            }} />
          )}
          <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'stretch', marginBottom: 'var(--space-2)' }}>
            <button
              type="button"
              onClick={() => children.length > 0 && toggleExpanded(group.id)}
              disabled={children.length === 0}
              aria-label={isExpanded ? 'Collapse' : 'Expand'}
              style={{
                width: 28,
                border: 'none',
                background: 'transparent',
                color: children.length ? 'var(--text-muted)' : 'transparent',
                cursor: children.length ? 'pointer' : 'default',
              }}
            >
              {isExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            <button
              type="button"
              onClick={() => setSelectedGroupId(group.id)}
              style={{
                minWidth: 0,
                flex: 1,
                padding: 'var(--space-4)',
                borderRadius: 'var(--radius-2)',
                border: selected ? '1px solid var(--accent-border)' : '1px solid transparent',
                background: selected ? 'var(--accent-soft)' : 'var(--surface-hover)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-4)',
                textAlign: 'left',
              }}
            >
              <span style={{
                width: 9,
                height: 30,
                borderRadius: 'var(--radius-1)',
                background: 'var(--accent-primary)',
                flex: '0 0 auto',
              }} />
              <span style={{ minWidth: 0, flex: 1 }}>
                <strong className="ui-text-ellipsis" style={{ display: 'block', fontSize: 'var(--text-2)' }}>
                  {group.name}
                </strong>
                <span style={{ display: 'block', fontSize: 'var(--text-1)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
                  {t('photos.peopleWorkspace.groups.memberCount', '{{count}} people', { count: group.members.length })}
                  {group.parent_group_ids.length > 1
                    ? ` · ${t('photos.peopleWorkspace.groups.multiParent', '{{count}} parents', { count: group.parent_group_ids.length })}`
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
      <div style={{ ...panelStyle, minHeight: 260, display: 'grid', placeItems: 'center', margin: isMobile ? '0 var(--space-5)' : 0 }}>
        <Loader2 size={26} className="animate-spin" />
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? '1fr' : 'minmax(270px, 0.8fr) minmax(420px, 1.45fr)',
        gap: 'var(--space-5)',
        padding: isMobile ? '0 var(--space-5)' : 0,
        alignItems: 'start',
      }}
    >
      <section style={{ ...panelStyle, padding: 'var(--space-5)', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
          <div>
            <strong style={{ display: 'block', fontSize: 'var(--text-3)' }}>
              {t('photos.peopleWorkspace.groups.structure', 'Group structure')}
            </strong>
            <span style={{ display: 'block', fontSize: 'var(--text-1)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
              {t('photos.peopleWorkspace.groups.structureHint', 'A group can appear under multiple parents')}
            </span>
          </div>
          {canEdit && (
            <button
              type="button"
              className="ui-primary-action"
              onClick={() => void createGroup()}
              disabled={saving}
              title={t('photos.peopleWorkspace.groups.addRoot', 'Add top-level group')}
              style={{ padding: 'var(--space-4)' }}
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
            </button>
          )}
        </div>

        {groups.length === 0 ? (
          <button
            type="button"
            onClick={() => canEdit && void createGroup()}
            style={{
              width: '100%',
              minHeight: 180,
              borderRadius: 'var(--radius-3)',
              border: '1px dashed var(--border-color)',
              background: 'var(--surface-hover)',
              color: 'var(--text-muted)',
              cursor: canEdit ? 'pointer' : 'default',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <span style={{ display: 'grid', justifyItems: 'center', gap: 'var(--space-4)' }}>
              <FolderTree size={32} />
              {t('photos.peopleWorkspace.groups.empty', 'Create a group')}
            </span>
          </button>
        ) : (
          <div>
            {roots.map((group) => renderTreeNode(group, 0, new Set()))}
          </div>
        )}

        {people.length > 0 && (
          <div style={{ marginTop: 'var(--space-5)', paddingTop: 'var(--space-4)', borderTop: '1px solid var(--border-color)' }}>
            <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>
              {t('photos.peopleWorkspace.groups.unassigned', 'Not in any group')}
              {' · '}
              {people.filter((person) => !assignedPersonIds.has(person.id)).length}
            </span>
          </div>
        )}
      </section>

      <section style={{ ...panelStyle, padding: 'var(--pad-card)', minWidth: 0 }}>
        {!selectedGroup ? (
          <div style={{ minHeight: 300, display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
            <span style={{ display: 'grid', justifyItems: 'center', gap: 'var(--space-4)', textAlign: 'center' }}>
              <GitBranch size={34} />
              {t('photos.peopleWorkspace.groups.select', 'Select a group to edit its relationships')}
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-4)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
                <span style={{ width: 12, height: 42, borderRadius: 'var(--radius-2)', background: 'var(--accent-primary)', flex: '0 0 auto' }} />
                <div style={{ minWidth: 0 }}>
                  <strong className="ui-text-ellipsis" style={{ display: 'block' }}>{selectedGroup.name}</strong>
                  <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>
                    ID {selectedGroup.id} · {selectedGroup.child_group_ids.length} {t('photos.peopleWorkspace.groups.children', 'child groups')}
                  </span>
                </div>
              </div>
              {canEdit && (
                <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
                  <button
                    type="button"
                    className="ui-secondary-action"
                    onClick={() => void createGroup(selectedGroup.id)}
                    disabled={saving}
                    title={t('photos.peopleWorkspace.groups.addChild', 'Add child group')}
                    style={{ padding: 'var(--space-4)' }}
                  >
                    <Plus size={15} />
                    {!isMobile && t('photos.peopleWorkspace.groups.child', 'Child')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteGroup()}
                    disabled={saving}
                    title={t('common.delete', 'Delete')}
                    style={{
                      padding: 'var(--space-4)',
                      borderRadius: 'var(--radius-2)',
                      border: '1px solid var(--danger-border)',
                      background: 'var(--danger-soft)',
                      color: 'var(--danger)',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              )}
            </div>

            <label>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.name', 'Name')}</span>
              <input className="glass-input" value={name} onChange={(event) => setName(event.target.value)} disabled={!canEdit} />
            </label>

            <label>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.description', 'Description')}</span>
              <textarea
                className="glass-input"
                rows={2}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={!canEdit}
                style={{ resize: 'vertical' }}
              />
            </label>

            <div>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.parents', 'Parent groups (multiple allowed)')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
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
                      style={{
                        padding: 'var(--space-3) var(--space-4)',
                        borderRadius: 'var(--radius-pill)',
                        border: checked ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                        background: checked ? 'var(--accent-soft)' : 'var(--surface-hover)',
                        color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
                        cursor: disabled ? 'not-allowed' : 'pointer',
                        fontSize: 'var(--text-2)',
                        opacity: disabled ? 0.45 : 1,
                      }}
                    >
                      {checked && <Check size={11} style={{ marginRight: 'var(--space-2)', verticalAlign: '-2px' }} />}
                      {group.name}
                    </button>
                  );
                })}
                {groups.length <= 1 && (
                  <span style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                    {t('photos.peopleWorkspace.groups.noParents', 'No other groups yet')}
                  </span>
                )}
              </div>
            </div>

            <div>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.members', 'People')}</span>
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(210px, 1fr))',
                gap: 'var(--space-3)',
                maxHeight: 300,
                overflowY: 'auto',
                paddingRight: 'var(--space-1)',
              }}>
                {people.map((person) => {
                  const member = members.includes(person.id);
                  return (
                    <div
                      key={person.id}
                      style={{
                        borderRadius: 'var(--radius-2)',
                        border: member ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                        background: member ? 'var(--accent-soft)' : 'var(--surface-hover)',
                        padding: 'var(--space-4)',
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', cursor: canEdit ? 'pointer' : 'default' }}>
                        <input type="checkbox" checked={member} onChange={() => toggleMember(person.id)} disabled={!canEdit} />
                        <span className="ui-text-ellipsis" style={{ minWidth: 0, fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)' }}>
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
                className="ui-primary-action"
                onClick={() => void saveGroup()}
                disabled={saving || !name.trim()}
                style={{ alignSelf: 'flex-end' }}
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {t('common.save', 'Save')}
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
  isMobile: boolean;
  onPeopleReload: () => Promise<void> | void;
  onError: (message: string | null) => void;
}

export const FaceOrganizer: React.FC<FaceOrganizerProps> = ({
  apiBasePath,
  people,
  clusters,
  isMobile,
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
      onError(readError(error, t('photos.peopleWorkspace.errors.loadFaces', 'Failed to load faces')));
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
      onError(readError(error, t('photos.peopleWorkspace.errors.excludeFaces', 'Failed to exclude faces')));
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
      onError(readError(error, t('photos.peopleWorkspace.errors.assignFaces', 'Failed to assign faces')));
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
      onError(readError(error, t('photos.peopleWorkspace.errors.createPerson', 'Failed to create person')));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? '1fr' : 'minmax(230px, 0.62fr) minmax(520px, 1.5fr)',
        gap: 'var(--space-5)',
        padding: isMobile ? '0 var(--space-5)' : 0,
        alignItems: 'start',
      }}
    >
      <section style={{ ...panelStyle, padding: 'var(--space-5)', minWidth: 0 }}>
        <strong style={{ display: 'block', fontSize: 'var(--text-3)' }}>
          {t('photos.peopleWorkspace.faces.clusters', 'Recognized face groups')}
        </strong>
        <span style={{ display: 'block', marginTop: 'var(--space-1)', marginBottom: 'var(--space-4)', fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>
          {t('photos.peopleWorkspace.faces.clustersHint', 'Choose a group that contains a wrong match')}
        </span>
        <div style={{ display: 'flex', flexDirection: isMobile ? 'row' : 'column', gap: 'var(--space-3)', overflowX: isMobile ? 'auto' : 'visible', maxHeight: isMobile ? undefined : '68vh', overflowY: isMobile ? 'hidden' : 'auto' }}>
          {clusters.map((cluster) => {
            const active = cluster.id === activeClusterId;
            return (
              <button
                key={cluster.id}
                type="button"
                onClick={() => setActiveClusterId(cluster.id)}
                style={{
                  flex: isMobile ? '0 0 210px' : '0 0 auto',
                  padding: 'var(--space-4)',
                  borderRadius: 'var(--radius-3)',
                  border: active ? '1px solid var(--accent-border)' : '1px solid var(--border-color)',
                  background: active ? 'var(--accent-soft)' : 'var(--surface-hover)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  display: 'flex',
                  gap: 'var(--space-4)',
                  alignItems: 'center',
                  textAlign: 'left',
                }}
              >
                <img
                  src={cluster.representative_face_id
                    ? `${apiBasePath}/faces/${cluster.representative_face_id}/thumbnail`
                    : ''}
                  alt=""
                  style={{ width: 42, height: 42, borderRadius: 'var(--radius-3)', objectFit: 'cover', background: 'var(--surface-active)' }}
                />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <strong className="ui-text-ellipsis" style={{ display: 'block', fontSize: 'var(--text-2)' }}>
                    {cluster.person_name || t('photos.peopleWorkspace.faces.unknown', 'Unassigned')}
                  </strong>
                  <span style={{ display: 'block', marginTop: 'var(--space-1)', color: 'var(--text-muted)', fontSize: 'var(--text-1)' }}>
                    {t('photos.peopleWorkspace.faces.faceCount', '{{count}} faces', { count: cluster.face_count })}
                    {' · '}
                    #{cluster.id}
                  </span>
                </span>
                <ChevronRight size={14} style={{ color: 'var(--text-muted)' }} />
              </button>
            );
          })}
        </div>
      </section>

      <section style={{ ...panelStyle, padding: 'var(--pad-card)', minWidth: 0 }}>
        {!activeCluster ? (
          <div style={{ minHeight: 300, display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
            {t('photos.peopleWorkspace.faces.empty', 'No face groups')}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-4)', alignItems: 'center', flexWrap: 'wrap', marginBottom: 'var(--space-5)' }}>
              <div>
                <strong style={{ display: 'block' }}>
                  {activeCluster.person_name || t('photos.peopleWorkspace.faces.unknown', 'Unassigned')}
                </strong>
                <span style={{ display: 'block', fontSize: 'var(--text-1)', color: 'var(--text-muted)', marginTop: 'var(--space-1)' }}>
                  {t('photos.peopleWorkspace.faces.selectHint', 'Select incorrect faces, then exclude or move them')}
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
                  ? t('photos.peopleWorkspace.faces.clearSelection', 'Clear')
                  : t('photos.peopleWorkspace.faces.selectAll', 'Select all')}
              </button>
            </div>

            {loading ? (
              <div style={{ minHeight: 250, display: 'grid', placeItems: 'center' }}>
                <Loader2 size={26} className="animate-spin" />
              </div>
            ) : (
              <div style={{
                display: 'grid',
                gridTemplateColumns: `repeat(auto-fill, minmax(${isMobile ? 84 : 108}px, 1fr))`,
                gap: 'var(--space-4)',
                maxHeight: isMobile ? '44vh' : '52vh',
                overflowY: 'auto',
                padding: 'var(--space-1)',
              }}>
                {faces.map((item) => {
                  const selected = selectedFaceIds.has(item.face.id);
                  return (
                    <button
                      key={item.face.id}
                      type="button"
                      onClick={() => toggleFace(item.face.id)}
                      aria-pressed={selected}
                      title={item.asset.filename}
                      style={{
                        position: 'relative',
                        aspectRatio: '1',
                        padding: 0,
                        borderRadius: 'var(--radius-3)',
                        overflow: 'hidden',
                        border: selected ? '3px solid var(--accent-primary)' : '1px solid var(--border-color)',
                        background: 'var(--surface-active)',
                        cursor: 'pointer',
                      }}
                    >
                      <img
                        src={`${apiBasePath}/faces/${item.face.id}/thumbnail`}
                        alt={item.asset.filename}
                        loading="lazy"
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                      <span style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 21,
                        height: 21,
                        borderRadius: 'var(--radius-pill)',
                        display: 'grid',
                        placeItems: 'center',
                        // 顔サムネの上に乗るので未選択側は --on-media-*
                        // (--border-strong は light で暗い罫線になり、黒いプレートに沈む)。
                        background: selected ? 'var(--accent-solid)' : 'var(--on-media-plate)',
                        border: '1px solid var(--on-media-border)',
                        color: 'var(--on-solid)',
                      }}>
                        {selected && <Check size={13} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{
              marginTop: 'var(--space-5)',
              paddingTop: 'var(--space-5)',
              borderTop: '1px solid var(--border-color)',
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'auto minmax(220px, 1fr) minmax(220px, 1fr)',
              gap: 'var(--space-4)',
              alignItems: 'end',
            }}>
              <button
                type="button"
                onClick={() => void excludeSelected()}
                disabled={selectedIds.length === 0 || busyAction !== null}
                style={{
                  minHeight: 42,
                  padding: 'var(--space-4) var(--space-5)',
                  borderRadius: 'var(--radius-2)',
                  border: '1px solid var(--danger-border)',
                  background: 'var(--danger-soft)',
                  color: 'var(--danger)',
                  cursor: selectedIds.length ? 'pointer' : 'not-allowed',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 'var(--space-3)',
                  fontWeight: 'var(--weight-bold)',
                }}
              >
                {busyAction === 'exclude' ? <Loader2 size={16} className="animate-spin" /> : <ShieldX size={16} />}
                {t('photos.peopleWorkspace.faces.exclude', 'Exclude selected')}
              </button>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.assignExisting', 'Assign to an existing person')}</span>
                <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
                  <select
                    className="glass-input"
                    value={targetPersonId}
                    onChange={(event) => setTargetPersonId(event.target.value ? Number(event.target.value) : '')}
                    style={{ minWidth: 0 }}
                  >
                    <option value="">{t('photos.peopleWorkspace.faces.choosePerson', 'Choose person')}</option>
                    {people.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.is_unnamed ? '\u00a0' : person.display_name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="ui-primary-action"
                    onClick={() => void assignSelected()}
                    disabled={selectedIds.length === 0 || targetPersonId === '' || busyAction !== null}
                    title={t('photos.peopleWorkspace.faces.move', 'Separate and assign')}
                    style={{ padding: 'var(--space-4) var(--space-5)' }}
                  >
                    {busyAction === 'assign' ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.createDifferent', 'Separate as a different person')}</span>
                <div style={{ display: 'flex', gap: 'var(--space-3)' }}>
                  <input
                    className="glass-input"
                    value={newPersonName}
                    onChange={(event) => setNewPersonName(event.target.value)}
                    placeholder={t('photos.peopleWorkspace.faces.newPersonName', 'New person name')}
                    style={{ minWidth: 0 }}
                  />
                  <button
                    type="button"
                    className="ui-primary-action"
                    onClick={() => void createPersonFromSelected()}
                    disabled={selectedIds.length === 0 || !newPersonName.trim() || busyAction !== null}
                    title={t('photos.peopleWorkspace.faces.create', 'Create and assign')}
                    style={{ padding: 'var(--space-4) var(--space-5)' }}
                  >
                    {busyAction === 'create' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                  </button>
                </div>
              </div>
            </div>

            <div style={{ marginTop: 'var(--space-4)', fontSize: 'var(--text-1)', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
              <GitBranch size={12} />
              {t(
                'photos.peopleWorkspace.faces.reversibleHint',
                'Moving selected faces creates a new face group, so merged people can be separated again.',
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
};

export default PeopleWorkspace;
