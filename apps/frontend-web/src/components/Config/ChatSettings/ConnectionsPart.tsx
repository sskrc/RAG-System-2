import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import type { ChatEngineStatus } from '../../../types/api.generated';
import EditDialog from './EditDialog';
import {
    applyConnectionEdit, hasKey, parseConnections, plainName, serializeConnections,
    type ChatConnection, type ChatModel, type ConnectionKind,
} from './chatSettingsModel';
import styles from './ConnectionsPart.module.css';

const emptyModel = (): ChatModel => ({ id: '', model: '' });
const emptyConnection = (): ChatConnection => ({ name: '', kind: 'openai', url: '', models: [emptyModel()] });

type Edit = { index: number | null; draft: ChatConnection; clearKey: boolean; keyDraft: string };

/** The external APIs the chat's models may be called through (`ai_chat_connections`). */
const ConnectionsPart: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
    /** What the engine heard of each API; null when it has not said. */
    engine: ChatEngineStatus | null;
}> = ({ config, setConfig, engine }) => {
    const { t } = useTranslation();
    const parsed = parseConnections(config.ai_chat_connections);
    const [edit, setEdit] = useState<Edit | null>(null);
    const [error, setError] = useState<string | null>(null);

    const write = (next: ChatConnection[]) => setConfig((prev) => ({ ...prev, ai_chat_connections: serializeConnections(next) }));
    const list = parsed.ok ? parsed.value : [];

    const save = () => {
        if (!edit) return;
        const { draft, index, keyDraft, clearKey } = edit;
        if (!plainName(draft.name) || draft.name === 'router') return setError(t('settings.chat.connections.badName'));
        if (list.some((other, at) => at !== index && other.name === draft.name)) return setError(t('settings.chat.connections.duplicate'));
        if (!/^https?:\/\/.+/.test(draft.url.trim())) return setError(t('settings.chat.connections.badUrl'));
        const models = draft.models.filter((model) => model.id.trim() || model.model.trim());
        if (models.length === 0 || models.some((model) => !plainName(model.id) || !model.model.trim())) return setError(t('settings.chat.connections.badModels'));
        const next = applyConnectionEdit(index === null ? null : list[index], { ...draft, url: draft.url.trim(), models, api_key: keyDraft }, clearKey);
        write(index === null ? [...list, next] : list.map((item, at) => (at === index ? next : item)));
        setEdit(null);
        setError(null);
    };

    const open = (index: number | null) => {
        setError(null);
        setEdit({ index, draft: index === null ? emptyConnection() : structuredClone(list[index]), clearKey: false, keyDraft: '' });
    };
    const patch = (change: Partial<ChatConnection>) => setEdit((prev) => (prev ? { ...prev, draft: { ...prev.draft, ...change } } : prev));
    const patchModel = (at: number, change: Partial<ChatModel>) =>
        setEdit((prev) => (prev ? { ...prev, draft: { ...prev.draft, models: prev.draft.models.map((model, i) => (i === at ? { ...model, ...change } : model)) } } : prev));

    return (
        <div className={styles.part}>
            <div className={styles.partHead}>
                <h4 className={styles.partTitle}>{t('settings.chat.connections.title')}</h4>
                <p className={styles.lead}>{t('settings.chat.connections.lead')}</p>
            </div>
            {!parsed.ok && <p className={styles.error} role="alert">{t('settings.chat.unreadable', { error: parsed.error })}</p>}
            {parsed.ok && list.length === 0 && <p className={styles.note}>{t('settings.chat.connections.none')}</p>}
            {list.length > 0 && (
                <ul className={styles.rows} aria-label={t('settings.chat.connections.title')}>
                    {list.map((connection, index) => (
                        <li key={connection.name} className={styles.row}>
                            <div className={styles.rowMain}>
                                <span className={styles.rowName}>{connection.name}</span>
                                <span className={styles.meta}>{connection.kind}</span>
                                <span className={styles.meta}>{connection.url}</span>
                                <span className={styles.meta}>{hasKey(connection) ? t('settings.chat.connections.keySet') : t('settings.chat.connections.keyNone')}</span>
                                <span className={styles.meta}>{t('settings.chat.connections.models', { count: connection.models.length })}</span>
                                {(() => {
                                    const heard = engine?.connections.find((item) => item.name === connection.name);
                                    if (!heard) return null;
                                    return <span className={heard.state === 'up' ? styles.meta : styles.error}>{t(`settings.chat.status.connection.${heard.state}`)}</span>;
                                })()}
                            </div>
                            <button type="button" className="ui-icon-button" aria-label={t('settings.chat.edit', { name: connection.name })} title={t('settings.chat.edit', { name: connection.name })} onClick={() => open(index)}>
                                <Pencil size={14} aria-hidden="true" />
                            </button>
                            <button type="button" className="ui-icon-button ui-icon-button--danger" aria-label={t('settings.chat.remove', { name: connection.name })} title={t('settings.chat.remove', { name: connection.name })} onClick={() => write(list.filter((_, at) => at !== index))}>
                                <Trash2 size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {parsed.ok && (
                <div>
                    <button type="button" className="ui-secondary-action" onClick={() => open(null)}>
                        <Plus size={14} aria-hidden="true" /> {t('settings.chat.connections.add')}
                    </button>
                </div>
            )}
            {edit && (
                <EditDialog title={t(edit.index === null ? 'settings.chat.connections.addTitle' : 'settings.chat.connections.editTitle')} error={error} onSave={save} onClose={() => setEdit(null)}>
                    <label className="ui-field-label" htmlFor="chat-conn-name">{t('settings.chat.connections.name')}</label>
                    <input id="chat-conn-name" className="glass-input" value={edit.draft.name} autoComplete="off" onChange={(e) => patch({ name: e.target.value })} />
                    <label className="ui-field-label" htmlFor="chat-conn-kind">{t('settings.chat.connections.kind')}</label>
                    <select id="chat-conn-kind" className="glass-input" value={edit.draft.kind} onChange={(e) => patch({ kind: e.target.value as ConnectionKind })}>
                        <option value="openai">openai</option>
                        <option value="anthropic">anthropic</option>
                    </select>
                    <label className="ui-field-label" htmlFor="chat-conn-url">{t('settings.chat.connections.url')}</label>
                    <input id="chat-conn-url" className="glass-input" value={edit.draft.url} autoComplete="off" placeholder="https://api.example.com/v1" onChange={(e) => patch({ url: e.target.value })} />
                    <label className="ui-field-label" htmlFor="chat-conn-key">{t('settings.chat.connections.key')}</label>
                    <input id="chat-conn-key" type="password" autoComplete="new-password" className="glass-input" value={edit.keyDraft}
                        placeholder={edit.index !== null && hasKey(list[edit.index]) && !edit.clearKey ? t('settings.chat.connections.keyKeep') : ''}
                        onChange={(e) => setEdit({ ...edit, keyDraft: e.target.value })} />
                    {edit.index !== null && hasKey(list[edit.index]) && (
                        <label className={styles.check}>
                            <input type="checkbox" checked={edit.clearKey} onChange={(e) => setEdit({ ...edit, clearKey: e.target.checked })} />
                            {t('settings.chat.connections.keyClear')}
                        </label>
                    )}
                    <label className={styles.check}>
                        <input type="checkbox" checked={edit.draft.confirm_reads === true} onChange={(e) => patch({ confirm_reads: e.target.checked })} />
                        {t('settings.chat.connections.confirmReads')}
                    </label>
                    <div className="ui-field-label">{t('settings.chat.connections.modelsTitle')}</div>
                    {edit.draft.models.map((model, at) => (
                        <div key={at} className={styles.modelRow}>
                            <input className="glass-input" aria-label={t('settings.chat.connections.modelId')} placeholder={t('settings.chat.connections.modelId')} value={model.id} onChange={(e) => patchModel(at, { id: e.target.value })} />
                            <input className="glass-input" aria-label={t('settings.chat.connections.modelName')} placeholder={t('settings.chat.connections.modelName')} value={model.model} onChange={(e) => patchModel(at, { model: e.target.value })} />
                            <input className="glass-input" aria-label={t('settings.chat.connections.modelLabel')} placeholder={t('settings.chat.connections.modelLabel')} value={model.label ?? ''} onChange={(e) => patchModel(at, { label: e.target.value || undefined })} />
                            <label className={styles.check}>
                                <input type="checkbox" checked={model.images === true} onChange={(e) => patchModel(at, { images: e.target.checked || undefined })} />
                                {t('settings.chat.connections.modelImages')}
                            </label>
                            <button type="button" className="ui-icon-button ui-icon-button--danger" aria-label={t('settings.chat.connections.modelRemove')} title={t('settings.chat.connections.modelRemove')}
                                onClick={() => setEdit({ ...edit, draft: { ...edit.draft, models: edit.draft.models.filter((_, i) => i !== at) } })}>
                                <Trash2 size={14} aria-hidden="true" />
                            </button>
                        </div>
                    ))}
                    <div>
                        <button type="button" className="ui-secondary-action" onClick={() => setEdit({ ...edit, draft: { ...edit.draft, models: [...edit.draft.models, emptyModel()] } })}>
                            <Plus size={14} aria-hidden="true" /> {t('settings.chat.connections.modelAdd')}
                        </button>
                    </div>
                </EditDialog>
            )}
        </div>
    );
};

export default ConnectionsPart;
