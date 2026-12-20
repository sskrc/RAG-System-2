/**
 * The user's own instructions to the AI chat (`GET`/`PUT ai/chat/preferences`,
 * chat-features-2026-10-22.md D), opened from the foot of the conversation list.
 *
 * Kept on the server so they follow the user to every device. The model gets
 * them below its rules; the dialog shows that text as the server builds it.
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import { useChatSettingsNews } from './useChatSettingsNews';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { chatErrorStatus, useChatTransport } from './chatTransport';
import { useChatModalLayer } from './ui/modalLayer';
import type { ChatPreferences } from './types/chatApi.generated';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import styles from './ChatInstructionsDialog.module.css';

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

const ChatInstructionsDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const { t } = useTranslation();
    const titleId = useId();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    const transport = useChatTransport();
    const [saved, setSaved] = useState<ChatPreferences | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);
    const [draft, setDraft] = useState('');
    const [status, setStatus] = useState<Status>({ kind: 'idle' });
    // Saved on another screen: the saved words are read again, and the draft follows them unless it was edited
    // here (code-leftovers-2026-12-20.md L11).
    const heard = useChatSettingsNews('instructions');
    const savedRef = useRef<ChatPreferences | null>(null);
    const draftRef = useRef('');
    useEffect(() => {
        savedRef.current = saved;
        draftRef.current = draft;
    }, [saved, draft]);

    useEffect(() => {
        let cancelled = false;
        transport.getPreferences()
            .then((data) => {
                if (cancelled) return;
                const before = savedRef.current;
                setSaved(data);
                if (before === null || draftRef.current.trim() === before.custom_instructions) setDraft(data.custom_instructions);
            })
            .catch(() => {
                if (!cancelled) setLoadFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [transport, heard]);

    const length = [...draft.trim()].length;
    const tooLong = saved !== null && length > saved.max_chars;
    const unchanged = saved !== null && draft.trim() === saved.custom_instructions;

    const save = async (text: string) => {
        setStatus({ kind: 'saving' });
        try {
            const data = await transport.setCustomInstructions(text);
            setSaved(data);
            setDraft(data.custom_instructions);
            setStatus({ kind: 'saved' });
        } catch (err) {
            setStatus({
                kind: 'error',
                message: chatErrorStatus(err) === 413
                    ? t('chat.instructions.tooLong', { max: saved?.max_chars ?? 0 })
                    : t('chat.instructions.saveFailed'),
            });
        }
    };

    return (
        <ChatPortal>
            <div data-chat-backdrop="" className={`${controls.modalBackdrop} ${controls.modalBackdropCenter} ${styles.overlay}`} onClick={onClose}>
                <div
                    ref={layerRef}
                    onKeyDown={onKeyDown}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby={titleId}
                    className={`${controls.modalSheet} ${styles.dialog}`}
                    onClick={(event) => event.stopPropagation()}
                >
                    <div className={styles.header}>
                        <h3 id={titleId} className={styles.title}>{t('chat.instructions.title')}</h3>
                        <button type="button" className={controls.iconButton} onClick={onClose} aria-label={t('chat.ui.common.close')} title={t('chat.ui.common.close')}>
                            <X size={20} />
                        </button>
                    </div>
                    <div className={styles.body}>
                        <p className={styles.description}>{t('chat.instructions.description')}</p>
                        {loadFailed && <p className={styles.problem} role="alert">{t('chat.instructions.loadFailed')}</p>}
                        {saved && !saved.enabled && <p className={styles.problem} role="note">{t('chat.instructions.off')}</p>}
                        {saved && (
                            <>
                                <label className={controls.fieldLabel} htmlFor={`${titleId}-text`}>
                                    {t('chat.instructions.label')}
                                </label>
                                <textarea
                                    id={`${titleId}-text`}
                                    className={`${controls.glassInput} ${styles.textarea}`}
                                    value={draft}
                                    rows={8}
                                    placeholder={t('chat.instructions.placeholder')}
                                    onChange={(event) => {
                                        setDraft(event.target.value);
                                        setStatus({ kind: 'idle' });
                                    }}
                                />
                                <div className={styles.footer}>
                                    <span className={tooLong ? `${styles.count} ${styles.over}` : styles.count}>
                                        {t('chat.instructions.count', { count: length, max: saved.max_chars })}
                                    </span>
                                    <span className={styles.actions}>
                                        <button
                                            type="button"
                                            className={controls.secondaryAction}
                                            disabled={status.kind === 'saving' || (!draft && !saved.custom_instructions)}
                                            onClick={() => void save('')}
                                        >
                                            {t('chat.instructions.clear')}
                                        </button>
                                        <button
                                            type="button"
                                            className={controls.primaryAction}
                                            disabled={status.kind === 'saving' || tooLong || unchanged}
                                            onClick={() => void save(draft)}
                                        >
                                            {t('chat.ui.common.save')}
                                        </button>
                                    </span>
                                </div>
                                <p className={status.kind === 'saved' ? `${controls.fieldHint} ${styles.saved}` : controls.fieldHint} role="status">
                                    {status.kind === 'saved' && t('chat.instructions.saved')}
                                    {status.kind === 'error' && status.message}
                                    {status.kind !== 'saved' && status.kind !== 'error' && t('chat.instructions.hint')}
                                </p>
                                {saved.prompt_section && (
                                    <details className={styles.preview}>
                                        <summary className={styles.previewSummary}>{t('chat.instructions.preview')}</summary>
                                        <pre className={styles.previewText}>{saved.prompt_section}</pre>
                                    </details>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default ChatInstructionsDialog;
