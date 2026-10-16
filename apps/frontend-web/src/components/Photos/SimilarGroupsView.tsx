import React from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Trash2 } from 'lucide-react';
import DuplicateDeleteModal from './DuplicateDeleteModal';
import EmptyState from './EmptyState';
import PhotoAssetTile from './PhotoAssetTile';
import type { SimilarityGroup } from './photoTypes';
import { useDuplicateDelete } from './utils/useDuplicateDelete';
import styles from './SimilarGroupsView.module.css';

interface SimilarGroupsViewProps {
  groups: SimilarityGroup[];
  /**
   * False while grouping is turned off. The tab is hidden then, but Back can
   * still land on it; it says why it is empty rather than "no groups".
   */
  enabled: boolean;
  /** Deleting duplicates prunes the groups here at once, before they are read again. */
  onGroupsChange: (update: (groups: SimilarityGroup[]) => SimilarityGroup[]) => void;
  /** A shared gallery cannot delete. */
  canDelete: boolean;
  gridColumns: string;
  gridGap: string;
  /** After duplicates were deleted: read again what showed them. */
  onDeleted: () => Promise<void>;
  onError: (message: string) => void;
}

/** The similar tab: groups of look-alike photos, each with a way to delete the extra copies. */
const SimilarGroupsView: React.FC<SimilarGroupsViewProps> = ({
  groups,
  enabled,
  onGroupsChange,
  canDelete,
  gridColumns,
  gridGap,
  onDeleted,
  onError,
}) => {
  const { t } = useTranslation();
  const duplicateDelete = useDuplicateDelete({ onGroupsChange, onDeleted, onError, t });
  const reasonLabel = (reason: string) => t(`photos.reasons.${reason}`, reason.replace(/_/g, ' '));

  return (
    <>
      <div className={styles.similarGroups}>
        {groups.map((group) => {
          const groupAssets = group.items.map((item) => item.asset);
          return (
            <section key={group.id} className={`glass ${styles.similarGroup}`}>
              <div className={styles.similarGroupHeader}>
                <div>
                  <strong>{reasonLabel(group.reason)}</strong>
                  <span className={styles.similarScore}>
                    {typeof group.score === 'number' ? `${Math.round(group.score * 100)}%` : ''}
                  </span>
                </div>
                {canDelete && (
                  <button onClick={() => duplicateDelete.open(group)} className="ui-secondary-action">
                    <Trash2 size={15} /> {t('photos.buttons.deleteDuplicates')}
                  </button>
                )}
              </div>
              <div className={styles.photoGrid} style={{ gridTemplateColumns: gridColumns, gap: gridGap }}>
                {group.items.map((item) => <PhotoAssetTile key={item.asset.id} asset={item.asset} items={groupAssets} />)}
              </div>
            </section>
          );
        })}
        {groups.length === 0 && (
          <EmptyState icon={<Layers size={42} />} label={t(enabled ? 'photos.empty.noSimilar' : 'photos.empty.similarityOff')} />
        )}
      </div>

      <DuplicateDeleteModal
        isOpen={!!duplicateDelete.group}
        group={duplicateDelete.group}
        keepIds={duplicateDelete.keepIds}
        deleting={duplicateDelete.deleting}
        onToggleKeep={duplicateDelete.toggleKeep}
        onClose={duplicateDelete.close}
        onConfirm={duplicateDelete.confirm}
      />
    </>
  );
};

export default SimilarGroupsView;
