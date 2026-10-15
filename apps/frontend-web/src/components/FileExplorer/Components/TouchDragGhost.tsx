import React from 'react';
import { Move } from 'lucide-react';
import styles from './TouchDragGhost.module.css';

export interface TouchDragGhostState {
    count: number;
    label: string;
    x: number;
    y: number;
}

interface TouchDragGhostProps {
    ghost: TouchDragGhostState;
    /** The drag moves the ghost by writing its transform here, without drawing again. */
    ghostRef: React.RefObject<HTMLDivElement | null>;
}

/** Under the finger while a touch drag moves files: the file's name, or how many. */
const TouchDragGhost: React.FC<TouchDragGhostProps> = ({ ghost, ghostRef }) => (
    <div
        ref={ghostRef}
        className={styles.touchDragGhost}
        style={{ transform: `translate(${ghost.x}px, ${ghost.y}px)` }}
    >
        <div className={`glass ${styles.dragGhostBadge}`}>
            <Move size={14} className={styles.dragGhostIcon} />
            <span className={styles.dragGhostLabel}>
                {ghost.count === 1 ? ghost.label : ghost.count}
            </span>
        </div>
    </div>
);

export default TouchDragGhost;
