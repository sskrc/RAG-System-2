import React, { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderTree,
  GitBranch,
  Loader2,
  Network,
  Plus,
  Save,
  ScanFace,
  ShieldX,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { readError } from './photoShared';

export interface PeopleWorkspacePerson {
  id: number;
  display_name: string;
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

interface PersonGroupMember {
  person_id: number;
  role?: string | null;
}

interface PersonGroup {
  id: number;
  name: string;
  description?: string | null;
  kind: 'family' | 'group';
  color: string;
  parent_group_ids: number[];
  child_group_ids: number[];
  members: PersonGroupMember[];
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

type PeopleSection = 'overview' | 'relationships' | 'faces';

interface PeopleWorkspaceProps {
  apiBasePath: string;
  people: PeopleWorkspacePerson[];
  clusters: PeopleWorkspaceCluster[];
  overview: React.ReactNode;
  isMobile: boolean;
  canEdit: boolean;
  onPeopleReload: () => Promise<void> | void;
}

const panelStyle: React.CSSProperties = {
  borderRadius: '14px',
  border: '1px solid var(--border-color)',
  background: 'color-mix(in srgb, var(--surface-color) 82%, transparent)',
};

const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '11px',
  fontWeight: 800,
  color: 'var(--text-muted)',
  marginBottom: '6px',
  letterSpacing: '0.02em',
};

const PeopleWorkspace: React.FC<PeopleWorkspaceProps> = ({
  apiBasePath,
  people,
  clusters,
  overview,
  isMobile,
  canEdit,
  onPeopleReload,
}) => {
  const { t } = useTranslation();
  const [section, setSection] = useState<PeopleSection>('overview');
  const [groups, setGroups] = useState<PersonGroup[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(false);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const loadGroups = useCallback(async () => {
    setGroupsLoading(true);
    setWorkspaceError(null);
    try {
      const { data } = await axios.get<PersonGroup[]>(`${apiBasePath}/person-groups`);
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
    if (section === 'relationships' && !groupsLoaded) void loadGroups();
  }, [groupsLoaded, loadGroups, section]);

  const sectionButton = (
    value: PeopleSection,
    icon: React.ReactNode,
    label: string,
    description: string,
  ) => {
    const active = section === value;
    return (
      <button
        type="button"
        onClick={() => setSection(value)}
        aria-pressed={active}
        style={{
          flex: isMobile ? '0 0 auto' : '1 1 0',
          minWidth: isMobile ? '150px' : 0,
          padding: isMobile ? '10px 12px' : '12px 14px',
          borderRadius: '12px',
          border: active ? '1px solid color-mix(in srgb, var(--accent-primary) 70%, white)' : '1px solid var(--border-color)',
          background: active ? 'color-mix(in srgb, var(--accent-primary) 18%, transparent)' : 'var(--surface-color)',
          color: 'var(--text-primary)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          textAlign: 'left',
        }}
      >
        <span style={{
          width: 34,
          height: 34,
          borderRadius: '10px',
          display: 'grid',
          placeItems: 'center',
          color: active ? 'white' : 'var(--text-muted)',
          background: active ? 'var(--accent-primary)' : 'rgba(148,163,184,0.10)',
          flex: '0 0 auto',
        }}>
          {icon}
        </span>
        <span style={{ minWidth: 0 }}>
          <strong style={{ display: 'block', fontSize: '13px' }}>{label}</strong>
          {!isMobile && (
            <span style={{ display: 'block', marginTop: '2px', fontSize: '10px', color: 'var(--text-muted)' }}>
              {description}
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0 }}>
      <div
        className={isMobile ? 'scrollbar-hidden' : undefined}
        style={{
          display: 'flex',
          gap: '8px',
          overflowX: isMobile ? 'auto' : 'visible',
          padding: isMobile ? '0 12px' : 0,
        }}
      >
        {sectionButton(
          'overview',
          <Users size={17} />,
          t('photos.peopleWorkspace.tabs.overview', 'People'),
          t('photos.peopleWorkspace.tabs.overviewHint', 'The familiar people list'),
        )}
        {sectionButton(
          'relationships',
          <Network size={17} />,
          t('photos.peopleWorkspace.tabs.relationships', 'Relationships'),
          t('photos.peopleWorkspace.tabs.relationshipsHint', 'Families and nested groups'),
        )}
        {canEdit && sectionButton(
          'faces',
          <ScanFace size={17} />,
          t('photos.peopleWorkspace.tabs.faces', 'Organize faces'),
          t('photos.peopleWorkspace.tabs.facesHint', 'Exclude, assign and separate'),
        )}
      </div>

      {workspaceError && (
        <div style={{
          margin: isMobile ? '0 12px' : 0,
          padding: '11px 13px',
          borderRadius: '10px',
          color: '#fecaca',
          background: 'rgba(239,68,68,0.12)',
          border: '1px solid rgba(239,68,68,0.25)',
        }}>
          {workspaceError}
        </div>
      )}

      {section === 'overview' && overview}
      {section === 'relationships' && (
        <RelationshipsView
          apiBasePath={apiBasePath}
          people={people}
          groups={groups}
          loading={groupsLoading}
          isMobile={isMobile}
          canEdit={canEdit}
          onReload={loadGroups}
          onError={setWorkspaceError}
        />
      )}
      {section === 'faces' && canEdit && (
        <FaceOrganizer
          apiBasePath={apiBasePath}
          people={people}
          clusters={clusters}
          isMobile={isMobile}
          onPeopleReload={onPeopleReload}
          onError={setWorkspaceError}
        />
      )}
    </div>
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

const RelationshipsView: React.FC<RelationshipsViewProps> = ({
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
  const [kind, setKind] = useState<'family' | 'group'>('family');
  const [color, setColor] = useState('#6366f1');
  const [parentIds, setParentIds] = useState<number[]>([]);
  const [members, setMembers] = useState<PersonGroupMember[]>([]);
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
    () => new Set(groups.flatMap((group) => group.members.map((member) => member.person_id))),
    [groups],
  );

  useEffect(() => {
    if (!selectedGroup) {
      setName('');
      setDescription('');
      setKind('family');
      setColor('#6366f1');
      setParentIds([]);
      setMembers([]);
      return;
    }
    setName(selectedGroup.name);
    setDescription(selectedGroup.description ?? '');
    setKind(selectedGroup.kind);
    setColor(selectedGroup.color);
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
      const { data } = await axios.post<PersonGroup>(`${apiBasePath}/person-groups`, {
        name: t('photos.peopleWorkspace.groups.newName', 'New group'),
        kind: 'family',
        color: '#6366f1',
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
      await axios.patch(`${apiBasePath}/person-groups/${selectedGroup.id}`, {
        name: name.trim(),
        description,
        kind,
        color,
        parent_group_ids: parentIds,
        members,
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
      await axios.delete(`${apiBasePath}/person-groups/${selectedGroup.id}`);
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
      current.some((member) => member.person_id === personId)
        ? current.filter((member) => member.person_id !== personId)
        : [...current, { person_id: personId, role: '' }]
    ));
  };

  const setMemberRole = (personId: number, role: string) => {
    setMembers((current) => current.map((member) => (
      member.person_id === personId ? { ...member, role } : member
    )));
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
              borderBottomLeftRadius: '7px',
              pointerEvents: 'none',
            }} />
          )}
          <div style={{ display: 'flex', gap: '5px', alignItems: 'stretch', marginBottom: '5px' }}>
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
                padding: '9px 10px',
                borderRadius: '10px',
                border: selected ? `1px solid ${group.color}` : '1px solid transparent',
                background: selected ? `${group.color}22` : 'rgba(148,163,184,0.06)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '9px',
                textAlign: 'left',
              }}
            >
              <span style={{
                width: 9,
                height: 30,
                borderRadius: '6px',
                background: group.color,
                flex: '0 0 auto',
              }} />
              <span style={{ minWidth: 0, flex: 1 }}>
                <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '12px' }}>
                  {group.name}
                </strong>
                <span style={{ display: 'block', fontSize: '10px', color: 'var(--text-muted)', marginTop: '2px' }}>
                  {group.kind === 'family'
                    ? t('photos.peopleWorkspace.groups.family', 'Family')
                    : t('photos.peopleWorkspace.groups.group', 'Group')}
                  {' · '}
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
      <div style={{ ...panelStyle, minHeight: 260, display: 'grid', placeItems: 'center', margin: isMobile ? '0 12px' : 0 }}>
        <Loader2 size={26} className="animate-spin" />
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? '1fr' : 'minmax(270px, 0.8fr) minmax(420px, 1.45fr)',
        gap: '12px',
        padding: isMobile ? '0 12px' : 0,
        alignItems: 'start',
      }}
    >
      <section style={{ ...panelStyle, padding: '12px', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '12px' }}>
          <div>
            <strong style={{ display: 'block', fontSize: '13px' }}>
              {t('photos.peopleWorkspace.groups.structure', 'Group structure')}
            </strong>
            <span style={{ display: 'block', fontSize: '10px', color: 'var(--text-muted)', marginTop: '3px' }}>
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
              style={{ padding: '8px 10px' }}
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
              borderRadius: '12px',
              border: '1px dashed var(--border-color)',
              background: 'rgba(148,163,184,0.04)',
              color: 'var(--text-muted)',
              cursor: canEdit ? 'pointer' : 'default',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <span style={{ display: 'grid', justifyItems: 'center', gap: '8px' }}>
              <FolderTree size={32} />
              {t('photos.peopleWorkspace.groups.empty', 'Create a family or group')}
            </span>
          </button>
        ) : (
          <div>
            {roots.map((group) => renderTreeNode(group, 0, new Set()))}
          </div>
        )}

        {people.length > 0 && (
          <div style={{ marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--border-color)' }}>
            <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
              {t('photos.peopleWorkspace.groups.unassigned', 'Not in any group')}
              {' · '}
              {people.filter((person) => !assignedPersonIds.has(person.id)).length}
            </span>
          </div>
        )}
      </section>

      <section style={{ ...panelStyle, padding: isMobile ? '13px' : '16px', minWidth: 0 }}>
        {!selectedGroup ? (
          <div style={{ minHeight: 300, display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
            <span style={{ display: 'grid', justifyItems: 'center', gap: '9px', textAlign: 'center' }}>
              <GitBranch size={34} />
              {t('photos.peopleWorkspace.groups.select', 'Select a group to edit its relationships')}
            </span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                <span style={{ width: 12, height: 42, borderRadius: '8px', background: color, flex: '0 0 auto' }} />
                <div style={{ minWidth: 0 }}>
                  <strong style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedGroup.name}</strong>
                  <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                    ID {selectedGroup.id} · {selectedGroup.child_group_ids.length} {t('photos.peopleWorkspace.groups.children', 'child groups')}
                  </span>
                </div>
              </div>
              {canEdit && (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="ui-secondary-action"
                    onClick={() => void createGroup(selectedGroup.id)}
                    disabled={saving}
                    title={t('photos.peopleWorkspace.groups.addChild', 'Add child group')}
                    style={{ padding: '8px 10px' }}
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
                      padding: '8px 10px',
                      borderRadius: '9px',
                      border: '1px solid rgba(239,68,68,0.3)',
                      background: 'rgba(239,68,68,0.08)',
                      color: '#fca5a5',
                      cursor: 'pointer',
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1.2fr 0.8fr 68px', gap: '9px' }}>
              <label>
                <span style={labelStyle}>{t('photos.peopleWorkspace.groups.name', 'Name')}</span>
                <input className="glass-input" value={name} onChange={(event) => setName(event.target.value)} disabled={!canEdit} />
              </label>
              <label>
                <span style={labelStyle}>{t('photos.peopleWorkspace.groups.type', 'Type')}</span>
                <select className="glass-input" value={kind} onChange={(event) => setKind(event.target.value as 'family' | 'group')} disabled={!canEdit}>
                  <option value="family">{t('photos.peopleWorkspace.groups.family', 'Family')}</option>
                  <option value="group">{t('photos.peopleWorkspace.groups.group', 'Group')}</option>
                </select>
              </label>
              <label>
                <span style={labelStyle}>{t('photos.peopleWorkspace.groups.color', 'Color')}</span>
                <input
                  type="color"
                  value={color}
                  onChange={(event) => setColor(event.target.value)}
                  disabled={!canEdit}
                  style={{ width: '100%', height: 42, padding: 3, borderRadius: '9px', border: '1px solid var(--border-color)', background: 'transparent' }}
                />
              </label>
            </div>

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
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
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
                        padding: '7px 9px',
                        borderRadius: '999px',
                        border: checked ? `1px solid ${group.color}` : '1px solid var(--border-color)',
                        background: checked ? `${group.color}22` : 'rgba(148,163,184,0.05)',
                        color: disabled ? 'var(--text-muted)' : 'var(--text-primary)',
                        cursor: disabled ? 'not-allowed' : 'pointer',
                        fontSize: '11px',
                        opacity: disabled ? 0.45 : 1,
                      }}
                    >
                      {checked && <Check size={11} style={{ marginRight: 4, verticalAlign: '-2px' }} />}
                      {group.name}
                    </button>
                  );
                })}
                {groups.length <= 1 && (
                  <span style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                    {t('photos.peopleWorkspace.groups.noParents', 'No other groups yet')}
                  </span>
                )}
              </div>
            </div>

            <div>
              <span style={labelStyle}>{t('photos.peopleWorkspace.groups.members', 'People and roles')}</span>
              <div style={{
                display: 'grid',
                gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(210px, 1fr))',
                gap: '7px',
                maxHeight: 300,
                overflowY: 'auto',
                paddingRight: 2,
              }}>
                {people.map((person) => {
                  const member = members.find((candidate) => candidate.person_id === person.id);
                  return (
                    <div
                      key={person.id}
                      style={{
                        borderRadius: '10px',
                        border: member ? `1px solid ${color}99` : '1px solid var(--border-color)',
                        background: member ? `${color}16` : 'rgba(148,163,184,0.04)',
                        padding: '8px',
                      }}
                    >
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: canEdit ? 'pointer' : 'default' }}>
                        <input type="checkbox" checked={Boolean(member)} onChange={() => toggleMember(person.id)} disabled={!canEdit} />
                        <span style={{ minWidth: 0, fontSize: '12px', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {person.display_name}
                        </span>
                      </label>
                      {member && (
                        <input
                          value={member.role ?? ''}
                          onChange={(event) => setMemberRole(person.id, event.target.value)}
                          disabled={!canEdit}
                          placeholder={kind === 'family'
                            ? t('photos.peopleWorkspace.groups.roleFamily', 'Role, e.g. parent')
                            : t('photos.peopleWorkspace.groups.roleGroup', 'Role, e.g. member')}
                          className="glass-input"
                          style={{ marginTop: '7px', padding: '7px 9px', fontSize: '11px' }}
                        />
                      )}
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

const FaceOrganizer: React.FC<FaceOrganizerProps> = ({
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
      const { data } = await axios.get<{ faces?: ClusterFace[] }>(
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
    const { data } = await axios.post<PeopleWorkspaceCluster>(`${apiBasePath}/face-clusters/split`, {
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
        axios.post(`${apiBasePath}/faces/${faceId}/ignore`, { note: 'people_workspace_excluded' })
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
      await axios.post(`${apiBasePath}/face-clusters/${cluster.id}/person`, {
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
      await axios.post(`${apiBasePath}/people`, {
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
        gap: '12px',
        padding: isMobile ? '0 12px' : 0,
        alignItems: 'start',
      }}
    >
      <section style={{ ...panelStyle, padding: '12px', minWidth: 0 }}>
        <strong style={{ display: 'block', fontSize: '13px' }}>
          {t('photos.peopleWorkspace.faces.clusters', 'Recognized face groups')}
        </strong>
        <span style={{ display: 'block', marginTop: '3px', marginBottom: '10px', fontSize: '10px', color: 'var(--text-muted)' }}>
          {t('photos.peopleWorkspace.faces.clustersHint', 'Choose a group that contains a wrong match')}
        </span>
        <div style={{ display: 'flex', flexDirection: isMobile ? 'row' : 'column', gap: '6px', overflowX: isMobile ? 'auto' : 'visible', maxHeight: isMobile ? undefined : '68vh', overflowY: isMobile ? 'hidden' : 'auto' }}>
          {clusters.map((cluster) => {
            const active = cluster.id === activeClusterId;
            return (
              <button
                key={cluster.id}
                type="button"
                onClick={() => setActiveClusterId(cluster.id)}
                style={{
                  flex: isMobile ? '0 0 210px' : '0 0 auto',
                  padding: '8px',
                  borderRadius: '11px',
                  border: active ? '1px solid rgba(99,102,241,0.75)' : '1px solid var(--border-color)',
                  background: active ? 'rgba(99,102,241,0.14)' : 'rgba(148,163,184,0.04)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  display: 'flex',
                  gap: '9px',
                  alignItems: 'center',
                  textAlign: 'left',
                }}
              >
                <img
                  src={cluster.representative_face_id
                    ? `${apiBasePath}/faces/${cluster.representative_face_id}/thumbnail`
                    : ''}
                  alt=""
                  style={{ width: 42, height: 42, borderRadius: '12px', objectFit: 'cover', background: 'rgba(148,163,184,0.12)' }}
                />
                <span style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ display: 'block', fontSize: '12px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {cluster.person_name || t('photos.peopleWorkspace.faces.unknown', 'Unassigned')}
                  </strong>
                  <span style={{ display: 'block', marginTop: '3px', color: 'var(--text-muted)', fontSize: '10px' }}>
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

      <section style={{ ...panelStyle, padding: isMobile ? '12px' : '15px', minWidth: 0 }}>
        {!activeCluster ? (
          <div style={{ minHeight: 300, display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
            {t('photos.peopleWorkspace.faces.empty', 'No face groups')}
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '12px' }}>
              <div>
                <strong style={{ display: 'block' }}>
                  {activeCluster.person_name || t('photos.peopleWorkspace.faces.unknown', 'Unassigned')}
                </strong>
                <span style={{ display: 'block', fontSize: '10px', color: 'var(--text-muted)', marginTop: '3px' }}>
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
                gap: '8px',
                maxHeight: isMobile ? '44vh' : '52vh',
                overflowY: 'auto',
                padding: '2px',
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
                        borderRadius: '13px',
                        overflow: 'hidden',
                        border: selected ? '3px solid #818cf8' : '1px solid var(--border-color)',
                        background: 'rgba(148,163,184,0.08)',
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
                        borderRadius: '999px',
                        display: 'grid',
                        placeItems: 'center',
                        background: selected ? '#6366f1' : 'rgba(0,0,0,0.55)',
                        border: '1px solid rgba(255,255,255,0.55)',
                        color: 'white',
                      }}>
                        {selected && <Check size={13} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{
              marginTop: '14px',
              paddingTop: '13px',
              borderTop: '1px solid var(--border-color)',
              display: 'grid',
              gridTemplateColumns: isMobile ? '1fr' : 'auto minmax(220px, 1fr) minmax(220px, 1fr)',
              gap: '9px',
              alignItems: 'end',
            }}>
              <button
                type="button"
                onClick={() => void excludeSelected()}
                disabled={selectedIds.length === 0 || busyAction !== null}
                style={{
                  minHeight: 42,
                  padding: '8px 12px',
                  borderRadius: '10px',
                  border: '1px solid rgba(239,68,68,0.32)',
                  background: 'rgba(239,68,68,0.10)',
                  color: '#fca5a5',
                  cursor: selectedIds.length ? 'pointer' : 'not-allowed',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '7px',
                  fontWeight: 800,
                }}
              >
                {busyAction === 'exclude' ? <Loader2 size={16} className="animate-spin" /> : <ShieldX size={16} />}
                {t('photos.peopleWorkspace.faces.exclude', 'Exclude selected')}
              </button>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.assignExisting', 'Assign to an existing person')}</span>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <select
                    className="glass-input"
                    value={targetPersonId}
                    onChange={(event) => setTargetPersonId(event.target.value ? Number(event.target.value) : '')}
                    style={{ minWidth: 0 }}
                  >
                    <option value="">{t('photos.peopleWorkspace.faces.choosePerson', 'Choose person')}</option>
                    {people.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
                  </select>
                  <button
                    type="button"
                    className="ui-primary-action"
                    onClick={() => void assignSelected()}
                    disabled={selectedIds.length === 0 || targetPersonId === '' || busyAction !== null}
                    title={t('photos.peopleWorkspace.faces.move', 'Separate and assign')}
                    style={{ padding: '8px 11px' }}
                  >
                    {busyAction === 'assign' ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <span style={labelStyle}>{t('photos.peopleWorkspace.faces.createDifferent', 'Separate as a different person')}</span>
                <div style={{ display: 'flex', gap: '6px' }}>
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
                    style={{ padding: '8px 11px' }}
                  >
                    {busyAction === 'create' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}
                  </button>
                </div>
              </div>
            </div>

            <div style={{ marginTop: '9px', fontSize: '10px', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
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
