import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines, Brain, PhoneOff, Video, VideoOff } from 'lucide-react';
import { useMediaAvailability } from '../../hooks/useMediaAvailability';
import { speakable } from '../../lib/speech/speechText';
import type { Message, ThinkingChoice } from './chatTypes';
import type { CameraShare } from './useCameraShare';
import { SHARE_FRAME_INTERVAL_MS } from './useCameraShare';
import type { VoiceConversation } from './useVoiceConversation';
import ThinkingEffortSlider from './ThinkingEffortSlider';
import styles from './VoiceCallView.module.css';

interface VoiceCallViewProps {
    conversation: VoiceConversation;
    /** The camera shown to the model while the call is on. */
    cameraShare: CameraShare;
    /** The call's own thinking steps (`useChatAgentSettings`: "off" when it opens). */
    thinking: ThinkingChoice;
    /** The conversation on screen: its last line is the caption. */
    messages: readonly Message[];
    /** Why the last thing did not work (the microphone, the camera, the words). */
    notice: string | null;
}

/** The last line of the conversation as the call shows it: the answer as it is read, or the words that were sent. */
const captionOf = (messages: readonly Message[]): { text: string; mine: boolean } | null => {
    const last = messages[messages.length - 1];
    if (!last) return null;
    const text = (last.role === 'assistant' ? speakable(last.content ?? '') : last.content ?? '').trim();
    return text ? { text, mine: last.role === 'user' } : null;
};

/**
 * The spoken conversation as a call (chat-voice-call-2026-10-24.md): it takes
 * the place of the thread and the box while it is on. In the middle, a mark
 * that moves with the phase and says it (listening, hearing you, writing your
 * words, answering, reading) — the microphone is open all the time, and the
 * screen says so as long as it is. Under it, the last line as a caption. In
 * the corner, the camera when it is shown, with its red "sending" light. At
 * the bottom, round buttons: the camera, the thinking of this call, and the
 * end of the call.
 */
const VoiceCallView: React.FC<VoiceCallViewProps> = ({ conversation, cameraShare, thinking, messages, notice }) => {
    const { t } = useTranslation();
    const camera = useMediaAvailability('camera');
    // Apart, or the ref callback makes the whole share a ref to the compiler.
    const { on: cameraOn, setOn: setCameraOn, setVideo } = cameraShare;
    const [thinkingOpen, setThinkingOpen] = useState(false);
    const caption = captionOf(messages);
    const phase = conversation.phase;
    const choosable = thinking.efforts.length > 1;
    const effortName = thinking.effort ? t(`chat.thinking.efforts.${thinking.effort}`) : t('chat.thinking.unset');
    const effortIndex = thinking.effort ? thinking.efforts.indexOf(thinking.effort) : -1;
    const cameraLabel = t('chat.cameraShare.toggle');

    return (
        <section className={styles.call} aria-label={t('chat.voiceChat.title')}>
            <div className={styles.stage}>
                <div className={styles.orb} data-phase={phase} aria-hidden="true">
                    <AudioLines size={40} />
                </div>
                {phase !== 'off' && (
                    <p className={styles.phase} role="status">{t(`chat.voiceChat.phases.${phase}`)}</p>
                )}
                {caption && (
                    <p className={`${styles.caption}${caption.mine ? ` ${styles.captionMine}` : ''}`}>{caption.text}</p>
                )}
            </div>

            {cameraOn && (
                <div className={styles.self}>
                    <video ref={setVideo} className={styles.selfVideo} playsInline muted aria-label={t('chat.camera.preview')} />
                    <span className={styles.live} role="status">
                        <span className={styles.liveDot} aria-hidden="true" />
                        {t('chat.cameraShare.live')}
                    </span>
                </div>
            )}

            {notice && <div className={styles.notice} role="status">{notice}</div>}

            {thinkingOpen && choosable && (
                <div className={styles.thinking}>
                    <div className={styles.thinkingHead}>
                        <span>{t('chat.thinking.label')}</span>
                        <span className={styles.thinkingValue}>{effortName}</span>
                    </div>
                    <ThinkingEffortSlider
                        labels={thinking.efforts.map((effort) => t(`chat.thinking.efforts.${effort}`))}
                        index={effortIndex >= 0 ? effortIndex : null}
                        label={t('chat.thinking.label')}
                        onChange={(index) => thinking.select(thinking.efforts[index])}
                    />
                </div>
            )}

            <div className={styles.controls}>
                <button
                    type="button"
                    className={`${styles.control}${cameraOn ? ` ${styles.controlOn}` : ''}`}
                    onClick={() => setCameraOn(!cameraOn)}
                    disabled={!cameraOn && !camera.available}
                    aria-pressed={cameraOn}
                    title={!cameraOn && camera.reason ? camera.reason : t('chat.cameraShare.hint', { seconds: SHARE_FRAME_INTERVAL_MS / 1000 })}
                >
                    <span className={styles.controlIcon}>
                        {cameraOn ? <Video size={22} aria-hidden="true" /> : <VideoOff size={22} aria-hidden="true" />}
                    </span>
                    <span className={styles.controlLabel}>{cameraLabel}</span>
                </button>
                {choosable && (
                    <button
                        type="button"
                        className={`${styles.control}${thinkingOpen ? ` ${styles.controlOn}` : ''}`}
                        onClick={() => setThinkingOpen((open) => !open)}
                        aria-expanded={thinkingOpen}
                        title={t('chat.thinking.hint')}
                    >
                        <span className={styles.controlIcon}>
                            <Brain size={22} aria-hidden="true" />
                        </span>
                        <span className={styles.controlLabel}>{t('chat.voiceChat.thinking', { effort: effortName })}</span>
                    </button>
                )}
                <button
                    type="button"
                    className={`${styles.control} ${styles.end}`}
                    onClick={conversation.toggle}
                    title={t('chat.voiceChat.offHint')}
                >
                    <span className={styles.controlIcon}>
                        <PhoneOff size={22} aria-hidden="true" />
                    </span>
                    <span className={styles.controlLabel}>{t('chat.voiceChat.end')}</span>
                </button>
            </div>
        </section>
    );
};

export default VoiceCallView;
