import React from 'react';
import { useTranslation } from 'react-i18next';
import { Folder } from 'lucide-react';
import type { PeopleWorkspacePerson, PersonGroup, RenderFaceAvatar } from './peopleTypes';
import styles from './GroupTile.module.css';

interface GroupTileProps {
  group: PersonGroup;
  personById: ReadonlyMap<number, PeopleWorkspacePerson>;
  faceIdOf: (person: PeopleWorkspacePerson) => number | null;
  avatarSize: number | string;
  isMobile: boolean;
  renderFaceAvatar: RenderFaceAvatar;
  dropTarget: boolean;
  onOpen: (groupId: number) => void;
  /** True right after a drag, when the release would otherwise click the tile. */
  clickSuppressed: () => boolean;
}

/** A person folder in the people grid: up to four faces of its members on a cover. */
const GroupTile: React.FC<GroupTileProps> = ({
  group,
  personById,
  faceIdOf,
  avatarSize,
  isMobile,
  renderFaceAvatar,
  dropTarget,
  onOpen,
  clickSuppressed,
}) => {
  const { t } = useTranslation();
  const previewPeople = group.members
    .map((personId) => personById.get(personId))
    .filter((person): person is PeopleWorkspacePerson => Boolean(person))
    .slice(0, 4);
  const cssAvatarSize = typeof avatarSize === 'number' ? `${avatarSize}px` : avatarSize;
  return (
    <button
      type="button"
      data-people-drop-kind="group"
      data-people-drop-id={group.id}
      aria-label={t('photos.peopleWorkspace.overview.openFolder', { name: group.name })}
      onClick={() => {
        if (!clickSuppressed()) onOpen(group.id);
      }}
      className={`${styles.groupTile} ${dropTarget ? styles.groupTileDropTarget : styles.groupTileUntargeted}`}
    >
      <span
        className={`${styles.groupCover} ${dropTarget ? styles.groupCoverDropTarget : styles.groupCoverUntargeted}`}
        style={{
          width: cssAvatarSize,
          height: typeof avatarSize === 'number' ? cssAvatarSize : undefined,
        }}
      >
        {previewPeople.length > 0
          ? previewPeople.map((person) => (
            <span key={person.id} className={styles.groupCoverFace}>
              {renderFaceAvatar(
                faceIdOf(person),
                person.is_unnamed ? t('photos.unknown.face') : person.display_name,
                '100%',
              )}
            </span>
          ))
          : <Folder size={isMobile ? 34 : 44} className={styles.groupCoverIcon} />}
      </span>
      <span className={`ui-text-ellipsis ${styles.groupName}`}>
        {group.name}
      </span>
      <span className={styles.groupMemberCount}>
        {t('photos.peopleWorkspace.groups.memberCount', { count: group.members.length })}
      </span>
    </button>
  );
};

export default React.memo(GroupTile);
