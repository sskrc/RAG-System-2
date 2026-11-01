import React from 'react';
import { formatMediaTime } from '@rag-system/ui-kit/utils/fileUtils';
import type { StoryboardCell } from './storyboardMath';
import styles from './SeekPreview.module.css';

interface SeekPreviewProps {
    /** From the bar's left edge, in px. */
    left: number;
    seconds: number;
    /** The storyboard's frame for the moment, when the video has a storyboard. */
    frame: { imageUrl: string; cell: StoryboardCell } | null;
}

/**
 * The frame and the time above the seek bar where the pointer is (or the
 * finger, while it drags). The frame is a cell of the storyboard's one
 * picture, cut out by `background-position`; without a storyboard (not made
 * yet, or none) the time alone.
 */
const SeekPreview: React.FC<SeekPreviewProps> = ({ left, seconds, frame }) => (
    <div className={`vw-plate ${styles.preview}`} style={{ left }} aria-hidden="true">
        {frame && (
            <div
                className={styles.frame}
                style={{
                    width: frame.cell.width,
                    height: frame.cell.height,
                    backgroundImage: `url("${frame.imageUrl}")`,
                    backgroundPosition: `-${frame.cell.x}px -${frame.cell.y}px`,
                }}
            />
        )}
        <span className={styles.time}>{formatMediaTime(seconds)}</span>
    </div>
);

export default SeekPreview;
