import React from 'react';
import { useTranslation } from 'react-i18next';
import { Pause, Play, Repeat } from 'lucide-react';
import styles from './AnimControls.module.css';

const SPEEDS = [0.25, 0.5, 1, 2];

interface AnimControlsProps {
    playing: boolean;
    /** The player is not ready to play yet (a sound font still loading). */
    disabled?: boolean;
    onToggle: () => void;
    /** A position slider (frames); a format without one (Rive) leaves it out. */
    seek?: { value: number; max: number; onChange: (value: number) => void };
    /** The text after the slider: "12 / 60". */
    readout?: string;
    loop?: { value: boolean; onChange: (value: boolean) => void };
    speed?: { value: number; onChange: (value: number) => void };
}

/** Play, position, loop and speed under an animation. The format's own player does the playing; this only asks. */
const AnimControls: React.FC<AnimControlsProps> = ({ playing, disabled = false, onToggle, seek, readout, loop, speed }) => {
    const { t } = useTranslation();
    const nextSpeed = () => {
        if (!speed) return;
        const at = SPEEDS.indexOf(speed.value);
        speed.onChange(SPEEDS[(at + 1) % SPEEDS.length]);
    };
    return (
        <div className="vw-bar vw-bar--bottom">
            <button
                type="button"
                className="ui-icon-button"
                onClick={onToggle}
                disabled={disabled}
                aria-label={playing ? t('preview.animScore.pause') : t('preview.animScore.play')}
                title={playing ? t('preview.animScore.pause') : t('preview.animScore.play')}
            >
                {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            {seek && (
                <input
                    type="range"
                    className={styles.slider}
                    min={0}
                    max={Math.max(0, seek.max)}
                    step={1}
                    value={Math.min(seek.value, Math.max(0, seek.max))}
                    onChange={(e) => seek.onChange(Number(e.target.value))}
                    aria-label={t('preview.animScore.position')}
                />
            )}
            {readout && <span className="vw-bar-note">{readout}</span>}
            <div className="vw-bar-actions">
                {loop && (
                    <button
                        type="button"
                        className={`ui-tab-btn${loop.value ? ' is-active' : ''}`}
                        onClick={() => loop.onChange(!loop.value)}
                        aria-pressed={loop.value}
                        aria-label={t('preview.animScore.loop')}
                        title={t('preview.animScore.loop')}
                    >
                        <Repeat size={14} />
                    </button>
                )}
                {speed && (
                    <button
                        type="button"
                        className="ui-tab-btn"
                        onClick={nextSpeed}
                        aria-label={t('preview.animScore.speed')}
                        title={t('preview.animScore.speed')}
                    >
                        {speed.value}×
                    </button>
                )}
            </div>
        </div>
    );
};

export default AnimControls;
