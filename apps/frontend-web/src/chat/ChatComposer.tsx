import React, { useEffect, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRightToLine, CornerDownRight, Folder, Plus, ShieldAlert, ShieldCheck } from 'lucide-react';
import { isImeComposing } from './ui/ime';
import { useHostWords } from './hostWords';
import type { ChatModelOption, ContextUsage, PermissionMode, ThinkingChoice } from './chatTypes';
import type { ChatComposerState } from './useChatComposer';
import type { PendingSteer } from './useChatThread';
import ComposerAttachments from './ComposerAttachments';
import ContextGauge from './ContextGauge';
import ChatModelMenu from './ChatModelMenu';
import ComposerMicButton from './ComposerMicButton';
import ComposerSendButton from './ComposerSendButton';
import type { VoiceConversation } from './useVoiceConversation';
import ComposerCameraButton from './ComposerCameraButton';
import { ComposerBar, ComposerFrame, ComposerNotice, ComposerShell, ComposerSpacer } from './ComposerFrame';
import { controls } from './chatControls';
import styles from './ChatComposer.module.css';

/** About six lines; past it the box scrolls. */
const MAX_INPUT_HEIGHT = 140;

interface ChatComposerProps {
    composer: ChatComposerState;
    /** A turn is answering: what is sent goes to it, and the stop button is shown. */
    loading: boolean;
    onSend: () => void;
    /** Stop the answer (the stop button). */
    onStop: () => void;
    /** Sent while the turn answers, not read by the model yet: shown above the box. */
    steers?: PendingSteer[];
    permissionMode: PermissionMode;
    fullAccessAllowed: boolean;
    onTogglePermission: () => void;
    /** The places the conversation writes under without a click (Issue #28). */
    places?: readonly string[];
    /** Opens the places' dialog; absent where they cannot be chosen (full access, no conversation yet, the admin's switch off). */
    onEditPlaces?: () => void;
    /** The thinking steps, chosen in the model menu. */
    thinking: ThinkingChoice;
    contextUsage: ContextUsage | null;
    models: ChatModelOption[];
    activeModel: ChatModelOption | undefined;
    onSelectModel: (id: string) => void;
    /** Why the last action did nothing (a refused full access, a turn still running). */
    notice: string | null;
    /** The server can turn a recording into words (`voice_input` of what `fetchStatus` answers): the microphone is shown. */
    voiceInput: boolean;
    /** The server can read answers aloud (`speech_output` of what `fetchStatus` answers): with `voiceInput`, the spoken conversation is offered. */
    speechOutput: boolean;
    /** The call can be a dialogue with the model itself (`dialogue` of what `fetchStatus` answers): the call is offered without `voiceInput` and `speechOutput`. */
    dialogueOffered?: boolean;
    /**
     * The message the user is likely to type next (`usePromptSuggestion`): shown faintly in the empty
     * box, and Tab, → or the key button takes it (chat-input-suggestion-2026-11-28.md).
     */
    suggestion?: string | null;
    onTakeSuggestion?: () => void;
    /** The camera button is shown (`cameraOffered`: the picture can reach a model). */
    cameraOffered: boolean;
    /** A line for the notice under the box. */
    onNotice: (message: string) => void;
    /** The spoken conversation, opened by the send button of an empty box. */
    voiceConversation: VoiceConversation;
    autoFocus?: boolean;
}

/**
 * The box at the bottom of the chat: the attachment tray, the text, and the
 * bar under it with attach / permission mode / context gauge / model / send.
 */
const ChatComposer: React.FC<ChatComposerProps> = ({
    composer,
    loading,
    onSend,
    onStop,
    steers = [],
    permissionMode,
    fullAccessAllowed,
    onTogglePermission,
    places = [],
    onEditPlaces,
    thinking,
    contextUsage,
    models,
    activeModel,
    onSelectModel,
    notice,
    voiceInput,
    speechOutput,
    cameraOffered,
    onNotice,
    voiceConversation,
    dialogueOffered = false,
    suggestion = null,
    onTakeSuggestion,
    autoFocus,
}) => {
    const { t } = useTranslation();
    const say = useHostWords();
    const { input, attachments, attachmentNotice, textareaRef, fileInputRef } = composer;
    const full = permissionMode === 'full';
    const hasContent = input.trim() !== '' || attachments.length > 0;

    useEffect(() => {
        if (!autoFocus) return undefined;
        const timer = window.setTimeout(composer.focus, 0);
        return () => window.clearTimeout(timer);
    }, [autoFocus, composer.focus]);

    // Only in an empty box with nothing attached and no answer coming: typing anything hides it.
    const offered = suggestion && onTakeSuggestion && input === '' && attachments.length === 0 && !loading ? suggestion : null;

    // The box grows with its text up to MAX_INPUT_HEIGHT. A suggestion stands in the placeholder,
    // which the height does not count: it is measured as text, so a long one is not cut off.
    const fitHeight = useEffectEvent(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.height = 'auto';
        const measured = offered !== null && textarea.value === '';
        if (measured) textarea.value = offered;
        const height = textarea.scrollHeight;
        if (measured) textarea.value = '';
        textarea.style.height = `${Math.min(height, MAX_INPUT_HEIGHT)}px`;
        textarea.style.overflowY = height > MAX_INPUT_HEIGHT ? 'auto' : 'hidden';
    });
    useEffect(() => {
        fitHeight();
    }, [input, offered]);
    // And again when the box gets narrower or wider (a phone turned, the side chat resized): the lines change.
    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea || typeof ResizeObserver === 'undefined') return undefined;
        let width = textarea.clientWidth;
        const observer = new ResizeObserver(() => {
            if (textarea.clientWidth === width) return;
            width = textarea.clientWidth;
            fitHeight();
        });
        observer.observe(textarea);
        return () => observer.disconnect();
    }, [textareaRef]);
    const placeholder = offered ?? (attachments.some((attachment) => attachment.kind === 'image')
        ? t('chat.placeholderImage')
        : attachments.length > 0 ? t('chat.placeholderAttachment') : t('chat.placeholder'));

    return (
        <ComposerFrame>
            <AnimatePresence>
                {(attachments.length > 0 || attachmentNotice) && (
                    <motion.div
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 8 }}
                    >
                        <ComposerAttachments
                            attachments={attachments}
                            attachmentNotice={attachmentNotice}
                            onRemove={composer.removeAttachment}
                        />
                    </motion.div>
                )}
            </AnimatePresence>

            {steers.length > 0 && (
                <div className={styles.steers} aria-live="polite">
                    {steers.map((steer) => (
                        <div key={steer.id} className={styles.steer}>
                            <CornerDownRight size={12} className={styles.steerIcon} aria-hidden="true" />
                            <span>{steer.text}</span>
                        </div>
                    ))}
                    <div className={styles.steerHint}>{t('chat.steer.waiting')}</div>
                </div>
            )}

            <ComposerShell full={full}>
                <input
                    type="file"
                    ref={fileInputRef}
                    onChange={composer.onFileInput}
                    multiple
                    className={styles.fileInput}
                />
                <textarea
                    className={styles.composerInput}
                    ref={textareaRef}
                    value={input}
                    onChange={composer.onChange}
                    onKeyDown={(e) => {
                        // Tab (or →) takes the suggestion; without one, Tab leaves the box as usual.
                        if (offered && (e.key === 'Tab' || e.key === 'ArrowRight') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !isImeComposing(e)) {
                            e.preventDefault();
                            onTakeSuggestion?.();
                            return;
                        }
                        // The Enter that confirms a conversion is not a send (PA-282).
                        // While an answer is coming, Enter sends to it; an empty box's Enter does not stop it.
                        if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
                            e.preventDefault();
                            if (!loading || hasContent) onSend();
                        }
                    }}
                    onPaste={composer.onPaste}
                    placeholder={placeholder}
                    rows={1}
                />
                <ComposerBar>
                    <button
                        type="button"
                        className={controls.composerIcon}
                        onClick={() => fileInputRef.current?.click()}
                        aria-label={t('chat.attach')}
                        title={t('chat.attach')}
                    >
                        <Plus size={20} />
                    </button>
                    {voiceInput && <ComposerMicButton onWords={composer.insertDictation} onHeard={composer.showDictation} onFailure={onNotice} />}
                    {cameraOffered && <ComposerCameraButton onPicture={(file) => void composer.attachFiles([file])} onNotice={onNotice} />}
                    <button
                        type="button"
                        className={full ? `${controls.modeChip} ${controls.modeChipFull}` : controls.modeChip}
                        onClick={onTogglePermission}
                        // Its words go on a narrow bar (the icon stays): the name does not.
                        aria-label={full ? t('chat.permission.full') : t('chat.permission.ask')}
                        aria-pressed={full}
                        aria-disabled={!fullAccessAllowed}
                        title={!fullAccessAllowed
                            ? t('chat.permission.disabled')
                            : full ? t('chat.permission.fullHint') : t('chat.permission.askHint')}
                    >
                        {full ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
                        <span className={styles.permissionLabel}>{full ? t('chat.permission.full') : t('chat.permission.ask')}</span>
                    </button>
                    {onEditPlaces && !full && (
                        <button
                            type="button"
                            className={controls.modeChip}
                            onClick={onEditPlaces}
                            aria-label={places.length > 0 ? say('placesChipCount', 'chat.places.chipCount', { count: places.length }) : say('placesChip', 'chat.places.chip')}
                            title={places.length > 0 ? say('placesChipHintSome', 'chat.places.chipHintSome', { places: places.join('、') }) : say('placesChipHint', 'chat.places.chipHint')}
                        >
                            <Folder size={14} />
                            <span className={styles.permissionLabel}>{places.length > 0 ? say('placesChipCount', 'chat.places.chipCount', { count: places.length }) : say('placesChip', 'chat.places.chip')}</span>
                        </button>
                    )}
                    {offered && (
                        // The suggestion's key, and its button where there is no Tab (a phone).
                        <button
                            type="button"
                            className={controls.modeChip}
                            onClick={onTakeSuggestion}
                            aria-label={t('chat.suggestion.take')}
                            title={t('chat.suggestion.take')}
                        >
                            <ArrowRightToLine size={14} aria-hidden="true" />
                            <span className={styles.suggestionLabel}>Tab</span>
                        </button>
                    )}
                    <ComposerSpacer />
                    <ContextGauge usage={contextUsage} />
                    <ChatModelMenu
                        models={models}
                        active={activeModel}
                        answering={loading}
                        onSelect={onSelectModel}
                        thinking={thinking}
                    />
                    <ComposerSendButton
                        loading={loading}
                        hasContent={hasContent}
                        onSend={onSend}
                        onStop={onStop}
                        conversation={voiceConversation}
                        serverReady={dialogueOffered || (voiceInput && speechOutput)}
                    />
                </ComposerBar>
            </ComposerShell>
            {notice && <ComposerNotice>{notice}</ComposerNotice>}
        </ComposerFrame>
    );
};

export default ChatComposer;
