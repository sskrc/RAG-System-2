import React from 'react';
import styles from './InlineMediaPage.module.css';

interface InlineMediaPageProps {
  scrollPageRef: React.Ref<HTMLDivElement>;
  mediaSectionRef: React.Ref<HTMLElement>;
  infoSectionRef: React.Ref<HTMLElement>;
  pageHandlers: Pick<React.HTMLAttributes<HTMLDivElement>, 'onScroll' | 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'>;
  touchHandlers: Pick<React.HTMLAttributes<HTMLDivElement>, 'onTouchStart' | 'onTouchEnd' | 'onTouchCancel'>;
  /** The photo or the video. */
  stage: React.ReactNode;
  /** The information below it; null when there is none. */
  info: React.ReactNode;
}

/** The page a photo or video opens on: the picture above, its information below. */
const InlineMediaPage: React.FC<InlineMediaPageProps> = ({
  scrollPageRef,
  mediaSectionRef,
  infoSectionRef,
  pageHandlers,
  touchHandlers,
  stage,
  info,
}) => (
  <div
    ref={scrollPageRef}
    className={`full-preview-scroll-page scrollbar-hidden ${styles.mediaScrollPage}`}
    {...pageHandlers}
    {...touchHandlers}
  >
    {/* The photo/video stage. It still keeps a fixed neutral
        ground in both themes - an image is judged against a
        constant, the way a light box is - but that is now the
        section's own `--media-ground`, not a `data-theme="dark"`
        island re-pointing every token inside it. The controls
        that float here take the `--on-media-*` family, which is
        fixed for the same reason. */}
    <section
      ref={mediaSectionRef}
      className={`full-preview-scroll-section full-preview-scroll-section--media ${styles.mediaSection}`}
    >
      <div className={styles.mediaStage}>
        {stage}
      </div>
    </section>
    {info && (
      <section
        ref={infoSectionRef}
        className={`full-preview-scroll-section full-preview-scroll-section--info ${styles.infoSection}`}
      >
        {info}
      </section>
    )}
  </div>
);

export default InlineMediaPage;
