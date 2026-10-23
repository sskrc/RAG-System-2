/**
 * The settings card for the user's own instructions to the AI chat
 * (`GET`/`PUT ai/chat/preferences`, chat-features-2026-10-22.md D).
 *
 * Kept on the server so they follow the user to every device. The model gets
 * them below its rules; the card shows that text as the server builds it.
 */

import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquareText } from 'lucide-react';
import { apiClient, apiUrl, isApiError, routes } from '../../lib/api';
import type { ChatPreferences } from '../../types/api.generated';
import styles from './ChatInstructionsCard.module.css';

type Status = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

const ChatInstructionsCard: React.FC = () => {
    const { t } = useTranslation();
    const [saved, setSaved] = useState<ChatPreferences | null>(null);
    const [draft, setDraft] = useState('');
    const [status, setStatus] = useState<Status>({ kind: 'idle' });

    useEffect(() => {
        let cancelled = false;
        apiClient.get<ChatPreferences>(apiUrl(routes.aiChatPreferences))
            .then(({ data }) => {
                if (cancelled) return;
                setSaved(data);
                setDraft(data.custom_instructions);
            })
            .catch(() => {
                // No card rather than a broken one: the chat works without it.
            });
        return () => {
            cancelled = true;
        };
    }, []);

    if (!saved || !saved.enabled) return null;

    const length = [...draft.trim()].length;
    const tooLong = length > saved.max_chars;
    const unchanged = draft.trim() === saved.custom_instructions;

    const save = async (text: string) => {
        setStatus({ kind: 'saving' });
        try {
            const { data } = await apiClient.put<ChatPreferences>(apiUrl(routes.aiChatPreferences), { custom_instructions: text });
            setSaved(data);
            setDraft(data.custom_instructions);
            setStatus({ kind: 'saved' });
        } catch (err) {
            setStatus({
                kind: 'error',
                message: isApiError(err) && err.status === 413
                    ? t('settings.chatInstructions.tooLong', { max: saved?.max_chars ?? 0 })
                    : t('settings.chatInstructions.saveFailed'),
            });
        }
    };

    return (
        <section className="glass settings-card">
            <h3 className={styles.title}>
                <MessageSquareText size={20} /> {t('settings.chatInstructions.title')}
            </h3>
            <p className={styles.description}>{t('settings.chatInstructions.description')}</p>
            <label className="ui-field-label" htmlFor="chat-custom-instructions">
                {t('settings.chatInstructions.label')}
            </label>
            <textarea
                id="chat-custom-instructions"
                className={`glass-input ${styles.textarea}`}
                value={draft}
                rows={6}
                placeholder={t('settings.chatInstructions.placeholder')}
                onChange={(event) => {
                    setDraft(event.target.value);
                    setStatus({ kind: 'idle' });
                }}
            />
            <div className={styles.footer}>
                <span className={tooLong ? `${styles.count} ${styles.over}` : styles.count}>
                    {t('settings.chatInstructions.count', { count: length, max: saved.max_chars })}
                </span>
                <span className={styles.actions}>
                    <button
                        type="button"
                        className="ui-secondary-action"
                        disabled={status.kind === 'saving' || (!draft && !saved.custom_instructions)}
                        onClick={() => void save('')}
                    >
                        {t('settings.chatInstructions.clear')}
                    </button>
                    <button
                        type="button"
                        className="ui-primary-action"
                        disabled={status.kind === 'saving' || tooLong || unchanged}
                        onClick={() => void save(draft)}
                    >
                        {t('common.save')}
                    </button>
                </span>
            </div>
            <p className="ui-field-hint" role="status">
                {status.kind === 'saved' && t('settings.chatInstructions.saved')}
                {status.kind === 'error' && status.message}
                {status.kind !== 'saved' && status.kind !== 'error' && t('settings.chatInstructions.hint')}
            </p>
            {saved.prompt_section && (
                <details className={styles.preview}>
                    <summary className={styles.previewSummary}>{t('settings.chatInstructions.preview')}</summary>
                    <pre className={styles.previewText}>{saved.prompt_section}</pre>
                </details>
            )}
        </section>
    );
};

export default ChatInstructionsCard;
