import React from 'react';
import { useTranslation } from 'react-i18next';
import { Video } from 'lucide-react';
import { useMediaAvailability } from '../../hooks/useMediaAvailability';
import type { CameraShare } from './useCameraShare';
import { SHARE_FRAME_INTERVAL_MS } from './useCameraShare';
import styles from './ComposerCameraShare.module.css';

interface ComposerCameraShareProps {
    share: CameraShare;
    /** The spoken conversation is on: the switch is offered only then. */
    conversationOpen: boolean;
}

/**
 * Showing the camera during the spoken conversation
 * (chat-media-input-2026-10-24.md, H2): the switch, and, whenever the camera
 * is open, the preview with a red "sharing" mark above the box, the same as
 * a recording light. Off, with the reason as its `title`, where the camera
 * cannot be used (plain HTTP, no camera API).
 */
const ComposerCameraShare: React.FC<ComposerCameraShareProps> = ({ share, conversationOpen }) => {
    const { t } = useTranslation();
    const media = useMediaAvailability('camera');
    const label = t('chat.cameraShare.toggle');
    return (
        <>
            {conversationOpen && (
                <button
                    type="button"
                    className={`chat-mode-chip${share.on ? ` ${styles.on}` : ''}`}
                    onClick={() => share.setOn(!share.on)}
                    disabled={!share.on && !media.available}
                    aria-pressed={share.on}
                    aria-label={label}
                    title={!share.on && media.reason ? media.reason : t('chat.cameraShare.hint', { seconds: SHARE_FRAME_INTERVAL_MS / 1000 })}
                >
                    <Video size={14} aria-hidden="true" />
                    <span>{label}</span>
                </button>
            )}
        </>
    );
};

/** The open camera, as the page shows it: the preview and the mark that it is being sent. */
export const CameraShareIndicator: React.FC<{ share: CameraShare }> = ({ share }) => {
    const { t } = useTranslation();
    const { on, setVideo } = share;
    if (!on) return null;
    return (
        <div className={styles.indicator} role="status">
            <video ref={setVideo} className={styles.preview} playsInline muted aria-label={t('chat.camera.preview')} />
            <span className={styles.mark}>
                <span className={styles.dot} aria-hidden="true" />
                {t('chat.cameraShare.live')}
            </span>
        </div>
    );
};

export default ComposerCameraShare;
