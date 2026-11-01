import React from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, FolderOpen, Image as ImageIcon, Layers, MapPin, Search, Users } from 'lucide-react';
import DrawerMenuButton from '@rag-system/ui-kit/components/DrawerMenuButton';
import type { PhotoTab } from './photoRoute';
import styles from './PhotoNavigationHeader.module.css';

interface PhotoNavigationHeaderProps {
  /** "N photos · N people · N groups". */
  summary: string;
  tab: PhotoTab;
  /** A shared gallery has no albums and no places. */
  isShared: boolean;
  /** False while similar photos are not grouped: the "similar" tab would only ever be empty. */
  showSimilar: boolean;
  onTab: (tab: PhotoTab) => void;
  onMenuClick?: () => void;
  error: string | null;
}

/** The page name, the counts, the tab strip and the error line above every photo view. */
const PhotoNavigationHeader: React.FC<PhotoNavigationHeaderProps> = ({
  summary,
  tab,
  isShared,
  showSimilar,
  onTab,
  onMenuClick,
  error,
}) => {
  const { t } = useTranslation();

  // Below COMPACT only the selected tab keeps its label (`.photo-tab-label`
  // is hidden there for the rest), so six tabs fit a phone without the strip
  // scrolling. `title`/`aria-label` carry the name the icon-only ones drop.
  const tabButton = (id: PhotoTab, icon: React.ReactNode, label: string) => (
    <button
      key={id}
      onClick={() => onTab(id)}
      title={label}
      aria-label={label}
      className={tab === id ? 'ui-primary-action photo-tab is-active' : 'ui-secondary-action photo-tab'}
    >
      {icon}
      <span className="photo-tab-label">{label}</span>
    </button>
  );

  return (
    <div className="photo-nav-header">
      {/* The page name and the counts. Hidden below COMPACT: "写真" is the
          string the sidebar's nav item already shows, and the summary wrapped
          to two lines at 360px, growing the header rather than informing. */}
      <div className="photo-title-row">
        <div className={styles.titleGroup}>
          <div>
            <h2 className={styles.pageTitle}>
              <ImageIcon size={24} /> {t('sidebar.menu.photos')}
            </h2>
            <div className={styles.summary}>
              {summary}
            </div>
          </div>
        </div>
      </div>

      {/* The drawer button rides with the tabs rather than the title, so the
          row above can go away entirely on a phone without taking the only
          way back to the nav with it. */}
      <div className="photo-tab-bar">
        {onMenuClick && (
          <DrawerMenuButton onClick={onMenuClick} />
        )}
        <div
          className="photo-tabs"
          style={{ gridTemplateColumns: `repeat(${(isShared ? 3 : 5) + (showSimilar ? 1 : 0)}, minmax(100px, 1fr))` }}
        >
          {tabButton('timeline', <CalendarDays size={16} />, t('photos.tabs.timeline'))}
          {!isShared && tabButton('albums', <FolderOpen size={16} />, t('photos.tabs.albums'))}
          {tabButton('people', <Users size={16} />, t('photos.tabs.people'))}
          {!isShared && tabButton('places', <MapPin size={16} />, t('photos.tabs.places'))}
          {tabButton('search', <Search size={16} />, t('photos.tabs.search'))}
          {showSimilar && tabButton('similar', <Layers size={16} />, t('photos.tabs.similar'))}
        </div>
      </div>

      {error && (
        <div className={styles.errorBanner}>
          {error}
        </div>
      )}
    </div>
  );
};

export default PhotoNavigationHeader;
