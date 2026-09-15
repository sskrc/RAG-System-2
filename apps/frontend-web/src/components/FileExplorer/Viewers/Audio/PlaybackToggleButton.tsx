import React from 'react';
import { Play, Pause } from 'lucide-react';

interface PlaybackToggleButtonProps {
    isPlaying: boolean;
    onClick: () => void;
    size?: number;
    iconSize?: number;
    disabled?: boolean;
    style?: React.CSSProperties;
}

const PlaybackToggleButton: React.FC<PlaybackToggleButtonProps> = ({
    isPlaying,
    onClick,
    size = 40,
    iconSize = 16,
    disabled = false,
    style,
}) => {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            className="ui-playback-toggle"
            style={{ width: size, height: size, flexShrink: 0, aspectRatio: 1, ...style }}
        >
            {isPlaying
                ? <Pause size={iconSize} fill="#fff" />
                : <Play size={iconSize} fill="#fff" style={{ marginLeft: 'var(--space-1)' }} />}
        </button>
    );
};

export default PlaybackToggleButton;
