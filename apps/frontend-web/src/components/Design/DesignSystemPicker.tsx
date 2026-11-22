import React, { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus, Settings2, Trash2, Upload, X } from 'lucide-react';
import SelectMenu from '../../chat/ui/SelectMenu';
import { ChatPortal } from '../../chat/chatLayer';
import { useChatModalLayer } from '../../chat/ui/modalLayer';
import { controls } from '../../chat/chatControls';
import type { ChatSessionSummary } from '../../chat/chatSessionsApi';
import type { DesignSystemRow } from '../../chat/types/chatApi.generated';
import { createDesignSystem, deleteDesignSystem, listDesignSystems, setSessionDesignSystem, updateDesignSystem } from './designApi';
import styles from './DesignSystemPicker.module.css';

const NONE = '';

const failure = (error: unknown): string => {
    const detail = (error as { response?: { data?: { message?: unknown; error?: unknown } } })?.response?.data;
    const said = typeof detail?.message === 'string' ? detail.message : typeof detail?.error === 'string' ? detail.error : null;
    return said ?? (error instanceof Error ? error.message : String(error));
};

interface DesignSystemPickerProps {
    sessionId: string;
    /** The one the conversation is made with. */
    chosen: string | null;
    onChanged: (session: ChatSessionSummary) => void;
    notify: (text: string) => void;
}

/**
 * Which design system the design conversation is made with
 * (design-workspace-2026-11-23.md D3, D4): the app's or one of the user's, or
 * none (the model then picks a direction and says which). The user's own are
 * written and removed in the dialog the gear opens.
 */
const DesignSystemPicker: React.FC<DesignSystemPickerProps> = ({ sessionId, chosen, onChanged, notify }) => {
    const { t } = useTranslation();
    const [systems, setSystems] = useState<DesignSystemRow[]>([]);
    const [maxChars, setMaxChars] = useState(16000);
    const [managing, setManaging] = useState(false);
    const [reload, setReload] = useState(0);

    useEffect(() => {
        let cancelled = false;
        listDesignSystems()
            .then((list) => {
                if (cancelled) return;
                setSystems(list.systems);
                setMaxChars(list.max_chars);
            })
            .catch((error) => !cancelled && notify(t('design.system.loadFailed', { error: failure(error) })));
        return () => {
            cancelled = true;
        };
    }, [reload, notify, t]);

    const choose = async (value: string) => {
        try {
            onChanged(await setSessionDesignSystem(sessionId, value === NONE ? null : value));
        } catch (error) {
            notify(t('design.system.chooseFailed', { error: failure(error) }));
        }
    };

    const options = [
        { value: NONE, label: t('design.system.none') },
        ...systems.map((system) => ({ value: system.id, label: system.builtin ? system.name : t('design.system.own', { name: system.name }) })),
    ];
    const value = chosen && systems.some((system) => system.id === chosen) ? chosen : NONE;
    return (
        <span className={styles.picker}>
            <SelectMenu compact ariaLabel={t('design.system.label')} value={value} onChange={(next) => void choose(next)} options={options} />
            <button
                type="button"
                className={controls.iconButton}
                aria-label={t('design.system.manage')}
                title={t('design.system.manage')}
                onClick={() => setManaging(true)}
            >
                <Settings2 size={15} />
            </button>
            {managing && (
                <DesignSystemsDialog
                    systems={systems}
                    maxChars={maxChars}
                    onClose={() => setManaging(false)}
                    onChanged={() => setReload((count) => count + 1)}
                    notify={notify}
                />
            )}
        </span>
    );
};

interface DialogProps {
    systems: DesignSystemRow[];
    maxChars: number;
    onClose: () => void;
    onChanged: () => void;
    notify: (text: string) => void;
}

/** The user's own design systems: a list, and the one being written (a new one, or one picked from the list). */
const DesignSystemsDialog: React.FC<DialogProps> = ({ systems, maxChars, onClose, onChanged, notify }) => {
    const { t } = useTranslation();
    const titleId = useId();
    const { layerRef, onKeyDown } = useChatModalLayer<HTMLDivElement>(onClose);
    const own = systems.filter((system) => !system.builtin);
    const [editing, setEditing] = useState<{ id: string | null; name: string; body: string }>({ id: null, name: '', body: '' });
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState('');

    const startFrom = (system: DesignSystemRow, copy: boolean) => setEditing({
        id: copy ? null : system.id,
        name: copy ? t('design.system.copyName', { name: system.name }) : system.name,
        body: system.body,
    });

    const readFile = async (file: File | undefined) => {
        if (!file) return;
        const text = await file.text();
        setEditing((current) => ({ ...current, name: current.name || file.name.replace(/\.(md|markdown|txt)$/i, ''), body: text }));
    };

    const save = async () => {
        setBusy(true);
        setSaid('');
        try {
            const input = { name: editing.name, body: editing.body };
            const saved = editing.id ? await updateDesignSystem(editing.id, input) : await createDesignSystem(input);
            setEditing({ id: saved.id, name: saved.name, body: saved.body });
            setSaid(t('design.system.savedOne'));
            onChanged();
        } catch (error) {
            setSaid(t('design.system.saveFailed', { error: failure(error) }));
        } finally {
            setBusy(false);
        }
    };

    const remove = async (system: DesignSystemRow) => {
        try {
            await deleteDesignSystem(system.id);
            if (editing.id === system.id) setEditing({ id: null, name: '', body: '' });
            onChanged();
        } catch (error) {
            notify(t('design.system.deleteFailed', { error: failure(error) }));
        }
    };

    const chars = editing.body.length;
    return (
        <ChatPortal>
            <div data-chat-backdrop="" className={`${controls.modalBackdrop} ${controls.modalBackdropCenter}`}>
                <div ref={layerRef} onKeyDown={onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} className={`${controls.modalSheet} ${styles.dialog}`}>
                    <div className={styles.dialogHeader}>
                        <h3 id={titleId} className={styles.dialogTitle}>{t('design.system.dialogTitle')}</h3>
                        <button type="button" className={controls.iconButton} aria-label={t('design.system.close')} title={t('design.system.close')} onClick={onClose}>
                            <X size={16} />
                        </button>
                    </div>
                    <div className={styles.dialogBody}>
                        <div className={styles.list}>
                            <span className={controls.fieldLabel}>{t('design.system.builtinList')}</span>
                            {systems.filter((system) => system.builtin).map((system) => (
                                <div key={system.id} className={styles.row}>
                                    <span className={styles.rowText}>
                                        <span className={styles.rowName}>{system.name}</span>
                                        <span className={`${controls.ellipsis} ${styles.rowSummary}`}>{system.summary}</span>
                                    </span>
                                    <button type="button" className={controls.quietAction} onClick={() => startFrom(system, true)}>{t('design.system.copy')}</button>
                                </div>
                            ))}
                            <span className={controls.fieldLabel}>{t('design.system.ownList')}</span>
                            {own.length === 0 && <span className={controls.fieldHint}>{t('design.system.noneOwn')}</span>}
                            {own.map((system) => (
                                <div key={system.id} className={styles.row}>
                                    <button type="button" className={`${controls.plainButton} ${styles.rowText}`} onClick={() => startFrom(system, false)}>
                                        <span className={styles.rowName}>{system.name}</span>
                                        <span className={`${controls.ellipsis} ${styles.rowSummary}`}>{system.summary}</span>
                                    </button>
                                    <button
                                        type="button"
                                        className={`${controls.iconButton} ${controls.iconButtonDanger}`}
                                        aria-label={t('design.system.delete', { name: system.name })}
                                        title={t('design.system.delete', { name: system.name })}
                                        onClick={() => void remove(system)}
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>
                            ))}
                            <button type="button" className={controls.secondaryAction} onClick={() => setEditing({ id: null, name: '', body: '' })}>
                                <Plus size={14} />
                                {t('design.system.new')}
                            </button>
                        </div>
                        <div className={styles.editor}>
                            <label className={controls.fieldLabel}>
                                {t('design.system.name')}
                                <input
                                    className={controls.glassInput}
                                    value={editing.name}
                                    maxLength={80}
                                    onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                                />
                            </label>
                            <label className={`${controls.fieldLabel} ${styles.bodyLabel}`}>
                                {t('design.system.body')}
                                <textarea
                                    className={`${controls.glassInput} ${styles.bodyInput}`}
                                    value={editing.body}
                                    placeholder={t('design.system.bodyPlaceholder')}
                                    onChange={(event) => setEditing({ ...editing, body: event.target.value })}
                                />
                            </label>
                            <span className={chars > maxChars ? styles.over : controls.fieldHint}>{t('design.system.chars', { chars, max: maxChars })}</span>
                            <p className={controls.fieldHint}>{t('design.system.fromCode')}</p>
                            <div className={styles.editorActions}>
                                <label className={controls.secondaryAction}>
                                    <Upload size={14} />
                                    {t('design.system.import')}
                                    <input type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" className={styles.fileInput} onChange={(event) => void readFile(event.target.files?.[0])} />
                                </label>
                                <span className={styles.said} role="status">{said}</span>
                                <button
                                    type="button"
                                    className={controls.primaryAction}
                                    disabled={busy || !editing.name.trim() || !editing.body.trim() || chars > maxChars}
                                    onClick={() => void save()}
                                >
                                    {editing.id ? t('design.system.update') : t('design.system.create')}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </ChatPortal>
    );
};

export default DesignSystemPicker;
