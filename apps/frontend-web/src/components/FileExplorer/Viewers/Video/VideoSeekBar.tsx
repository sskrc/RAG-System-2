import React, { useRef, useState } from 'react';
import SeekPreview from './SeekPreview';
import { previewLeft, seekFraction, storyboardCell } from './storyboardMath';
import { useStoryboard } from './useStoryboard';
import styles from './VideoSeekBar.module.css';

interface VideoSeekBarProps {
    fileUuid: string;
    shareToken?: string;
    /** Seconds; 0 while the length is not known. */
    duration: number;
    currentTime: number;
    onSeek: (seconds: number) => void;
}

/** The popover's width without a frame (the time alone), and its padding, in px. */
const TIME_ONLY_WIDTH = 48;
const PREVIEW_PADDING = 8;

/**
 * The player's seek bar, with the scene at the pointer above it (YouTube's
 * storyboard): on hover with a mouse, while dragging with a finger
 * (chat-features-2026-10-22.md P). The bar stays the browser's range input;
 * the pointer's place is read from its box.
 */
const VideoSeekBar: React.FC<VideoSeekBarProps> = ({ fileUuid, shareToken, duration, currentTime, onSeek }) => {
    const barRef = useRef<HTMLInputElement>(null);
    const [pointer, setPointer] = useState<{ fraction: number; width: number } | null>(null);
    const board = useStoryboard(fileUuid, shareToken, pointer !== null);
    const known = Number.isFinite(duration) && duration > 0;

    const follow = (event: React.PointerEvent<HTMLInputElement>) => {
        const bar = barRef.current;
        if (!bar || !known) return;
        const box = bar.getBoundingClientRect();
        setPointer({ fraction: seekFraction(event.clientX, box), width: box.width });
    };
    const leave = () => setPointer(null);

    const seconds = pointer ? pointer.fraction * duration : 0;
    const cell = pointer && board ? storyboardCell(board.layout, seconds) : null;
    const popoverWidth = (cell?.width ?? TIME_ONLY_WIDTH) + PREVIEW_PADDING * 2;

    return (
        <div className={styles.track}>
            {pointer && (
                <SeekPreview
                    left={previewLeft(pointer.fraction, pointer.width, popoverWidth)}
                    seconds={seconds}
                    frame={cell && board ? { imageUrl: board.imageUrl, cell } : null}
                />
            )}
            <input
                ref={barRef}
                type="range"
                min="0"
                max={duration || 100}
                step="0.1"
                value={currentTime}
                onChange={(e) => onSeek(parseFloat(e.target.value))}
                // A mouse shows the scene while it hovers; a finger only while
                // it presses and drags (a tap that seeks shows nothing after).
                onPointerMove={(e) => {
                    if (e.pointerType === 'mouse' || e.buttons !== 0) follow(e);
                }}
                onPointerDown={follow}
                onPointerLeave={leave}
                onPointerUp={(e) => {
                    if (e.pointerType !== 'mouse') leave();
                }}
                onPointerCancel={leave}
                // On the scrim, over the frame: `--accent-primary` inverts to a dark
                // indigo in the light theme, which is what `--on-media-accent` exists
                // for. The unfilled half is the browser's own.
                className={styles.seekBar}
            />
        </div>
    );
};

export default VideoSeekBar;
