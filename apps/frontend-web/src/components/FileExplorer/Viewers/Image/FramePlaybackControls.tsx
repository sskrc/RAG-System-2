import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import type { PlaybackSpeed } from './useFramePlayback';
import styles from './FramePlaybackControls.module.css';

interface FramePlaybackControlsProps {
    /** The step shown, from 0. */
    step: number;
    steps: number;
    /** The frame that step shows, from 0. */
    frame: number;
    frames: number;
    playing: boolean;
    speed: PlaybackSpeed;
    onTogglePlaying: () => void;
    onStep: (delta: number) => void;
    onCycleSpeed: () => void;
}

/** The bar under an animated picture: play or pause, step by hand, the speed, and where it is. */
const FramePlaybackControls: React.FC<FramePlaybackControlsProps> = ({
    step, steps, frame, frames, playing, speed, onTogglePlaying, onStep, onCycleSpeed,
}) => {
    const { t } = useTranslation();
    const playLabel = playing ? t('preview.image.ani.pause') : t('preview.image.ani.play');
    return (
        <div className="vw-bar vw-bar--bottom vw-bar--wrap">
            <div className={styles.buttons}>
                <button type="button" className="ui-icon-button" onClick={() => onStep(-1)} aria-label={t('preview.image.ani.previousStep')} title={t('preview.image.ani.previousStep')}>
                    <ChevronLeft size={18} />
                </button>
                <button type="button" className="ui-icon-button" onClick={onTogglePlaying} aria-pressed={playing} aria-label={playLabel} title={playLabel}>
                    {playing ? <Pause size={18} /> : <Play size={18} />}
                </button>
                <button type="button" className="ui-icon-button" onClick={() => onStep(1)} aria-label={t('preview.image.ani.nextStep')} title={t('preview.image.ani.nextStep')}>
                    <ChevronRight size={18} />
                </button>
                <button type="button" className={`ui-icon-button ${styles.speed}`} onClick={onCycleSpeed} aria-label={t('preview.image.ani.speed')} title={t('preview.image.ani.speed')}>
                    {speed}×
                </button>
            </div>
            <span className="vw-bar-note">{t('preview.image.ani.step', { step: step + 1, steps })}</span>
            <span className="vw-bar-note">{t('preview.image.ani.frame', { frame: frame + 1, frames })}</span>
        </div>
    );
};

export default FramePlaybackControls;
