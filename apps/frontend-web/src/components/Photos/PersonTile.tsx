import React from 'react';
import { useTranslation } from 'react-i18next';
import { Folder } from 'lucide-react';
import type { PeopleWorkspacePerson, RenderFaceAvatar } from './peopleTypes';
import styles from './PersonTile.module.css';

type PointerHandler = (event: React.PointerEvent<HTMLElement>) => void;

interface PersonTileProps {
  /** A person, or an unnamed face cluster dragged as one (`clusterAsDragPerson`). */
  kind: 'person' | 'cluster';
  /** The person or cluster id: what the tile opens and what a drop lands on. */
  id: number;
  person: PeopleWorkspacePerson;
  /** The open folder the tile sits in. */
  sourceGroupId: number | null;
  label: string;
  faceId: number | null | undefined;
  avatarSize: number | string;
  renderFaceAvatar: RenderFaceAvatar;
  canEdit: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onOpen: (id: number) => void;
  onDragStart: (
    event: React.PointerEvent<HTMLElement>,
    person: PeopleWorkspacePerson,
    sourceGroupId: number | null,
    sourceClusterId: number | null,
  ) => void;
  onDragMove: PointerHandler;
  onDragEnd: PointerHandler;
  onDragCancel: PointerHandler;
  /** True right after a drag, when the release would otherwise click the tile. */
  clickSuppressed: () => boolean;
}

/**
 * A face in the people grid or in a folder. Editable tiles drag onto other
 * tiles and folders; read-only ones only open. Memoized: a drag re-renders
 * the grid on every pointer move, and only the dragged tile and the one under
 * it change.
 */
const PersonTile: React.FC<PersonTileProps> = ({
  kind,
  id,
  person,
  sourceGroupId,
  label,
  faceId,
  avatarSize,
  renderFaceAvatar,
  canEdit,
  dragging,
  dropTarget,
  onOpen,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
  clickSuppressed,
}) => {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-photo-gallery-item={person.id}
      data-people-drop-kind={kind}
      data-people-drop-id={id}
      aria-label={label}
      aria-grabbed={dragging}
      title={canEdit ? t('photos.peopleWorkspace.overview.personDragTitle') : label}
      onClick={(event) => {
        if (clickSuppressed()) {
          event.preventDefault();
          return;
        }
        onOpen(id);
      }}
      onPointerDown={(event) => onDragStart(event, person, sourceGroupId, kind === 'cluster' ? id : null)}
      onPointerMove={onDragMove}
      onPointerUp={onDragEnd}
      onPointerCancel={onDragCancel}
      onDragStart={(event) => event.preventDefault()}
      onContextMenu={(event) => canEdit && event.preventDefault()}
      className={`${styles.personTile} ${dropTarget ? styles.personTileDropTarget : styles.personTileUntargeted} ${canEdit ? styles.personTileEditable : styles.personTileReadOnly} ${dragging ? styles.personTileDragging : styles.personTileIdle} ${canEdit ? (dragging ? styles.personTileGrabbing : styles.personTileGrabbable) : styles.personTileClickable}`}
    >
      {dropTarget && (
        <span className={styles.dropFolderBadge}>
          <Folder size={20} />
        </span>
      )}
      {renderFaceAvatar(faceId, label, avatarSize)}
      {kind === 'person' ? (
        <span className={`ui-text-ellipsis ${styles.personName}`}>
          {person.is_unnamed ? ' ' : person.display_name}
        </span>
      ) : (
        <span aria-hidden="true" className={styles.clusterNameSpacer}>
          {' '}
        </span>
      )}
    </button>
  );
};

export default React.memo(PersonTile);
