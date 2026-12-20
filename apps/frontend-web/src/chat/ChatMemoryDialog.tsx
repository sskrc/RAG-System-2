/**
 * What the chat remembers of the user across conversations
 * (chat-design-memory-schedule-2026-11-23.md M2), opened from the foot of the
 * conversation list: the notes the model kept (and the user's own), each to
 * remove, one to add, and the switch.
 */

import React, { useEffect, useId, useState } from 'react';
import { useChatSettingsNews } from './useChatSettingsNews';
import { useTranslation } from 'react-i18next';
import { Trash2, X } from 'lucide-react';
import { chatErrorStatus, useChatTransport } from './chatTransport';
import { useChatModalLayer } from './ui/modalLayer';
import type { ChatMemories } from './types/chatApi.generated';
import { ChatPortal } from './chatLayer';
import { controls } from './chatControls';
import styles from './ChatMemoryDialog.module.css';

const ChatMemoryDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const { t } = useTranslation();
    const titleId = useId();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    const memories = useChatTransport().memories;
    const [data, setData] = useState<ChatMemories | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    // A note kept elsewhere (by the model, or on another screen) shows (code-leftovers-2026-12-20.md L11).
    const heard = useChatSettingsNews('memory');

    useEffect(() => {
        if (!memories) return undefined;
        let cancelled = false;
        memories.list()
            .then((answer) => {
                if (!cancelled) setData(answer);
            })
            .catch(() => {
                if (!cancelled) setProblem(t('chat.memory.loadFailed'));
            });
        return () => {
            cancelled = true;
        };
    }, [memories, t, heard]);

    const change = async (call: () => Promise<ChatMemories>, failed: (status: number | undefined) => string) => {
        setBusy(true);
        setProblem(null);
        try {
            setData(await call());
            return true;
        } catch (error) {
            setProblem(failed(chatErrorStatus(error)));
            return false;
        } finally {
            setBusy(false);
        }
    };
    const add = async () => {
        if (!memories || !draft.trim()) return;
        const kept = await change(() => memories.add(draft), (status) => (
            status === 409 ? t('chat.memory.full') : status === 413 ? t('chat.memory.tooLong', { max: data?.max_chars ?? 0 }) : t('chat.memory.saveFailed')
        ));
        if (kept) setDraft('');
    };

    const length = [...draft.trim()].length;
    const tooLong = data !== null && length > data.max_chars;
    const held = data?.memories.reduce((sum, memory) => sum + [...memory.text].length, 0) ?? 0;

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
                        <h3 id={titleId} className={styles.title}>{t('chat.memory.title')}</h3>
                        <button type="button" className={controls.iconButton} onClick={onClose} aria-label={t('chat.ui.common.close')} title={t('chat.ui.common.close')}>
                            <X size={20} />
                        </button>
                    </div>
                    <div className={styles.body}>
                        <p className={styles.description}>{t('chat.memory.description')}</p>
                        {problem && <p className={styles.problem} role="alert">{problem}</p>}
                        {data && !data.allowed && <p className={styles.problem} role="note">{t('chat.memory.off')}</p>}
                        {data && (
                            <>
                                <label className={styles.switchRow}>
                                    <input
                                        type="checkbox"
                                        checked={data.enabled}
                                        disabled={busy || !data.allowed || !memories}
                                        onChange={(event) => {
                                            const enabled = event.target.checked;
                                            if (memories) void change(() => memories.setEnabled(enabled), () => t('chat.memory.saveFailed'));
                                        }}
                                    />
                                    <span>{t('chat.memory.enabled')}</span>
                                </label>
                                {data.memories.length === 0 ? (
                                    <p className={controls.fieldHint}>{t('chat.memory.empty')}</p>
                                ) : (
                                    <ul className={styles.list} aria-label={t('chat.memory.listLabel')}>
                                        {data.memories.map((memory) => (
                                            <li key={memory.id} className={styles.item}>
                                                <span className={styles.text}>{memory.text}</span>
                                                <button
                                                    type="button"
                                                    className={controls.iconButton}
                                                    disabled={busy}
                                                    aria-label={t('chat.memory.forget', { text: memory.text })}
                                                    title={t('chat.memory.forgetShort')}
                                                    onClick={() => memories && void change(() => memories.forget(memory.id), () => t('chat.memory.saveFailed'))}
                                                >
                                                    <Trash2 size={14} />
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                <p className={controls.fieldHint}>{t('chat.memory.held', { count: held, max: data.max_total_chars })}</p>
                                {data.allowed && data.enabled && (
                                    <div className={styles.addRow}>
                                        <input
                                            type="text"
                                            className={`${controls.glassInput} ${styles.input}`}
                                            value={draft}
                                            placeholder={t('chat.memory.placeholder')}
                                            aria-label={t('chat.memory.addLabel')}
                                            onChange={(event) => setDraft(event.target.value)}
                                        />
                                        <button type="button" className={controls.primaryAction} disabled={busy || !draft.trim() || tooLong} onClick={() => void add()}>
                                            {t('chat.memory.add')}
                                        </button>
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default ChatMemoryDialog;
