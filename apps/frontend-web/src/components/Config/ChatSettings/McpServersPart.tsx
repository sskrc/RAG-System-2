import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import type { ChatEngineStatus } from '../../../types/api.generated';
import EditDialog from './EditDialog';
import {
    formatPairs, parseLines, parseMcpServers, parsePairs, serializeMcpServers, type McpServer,
} from './chatSettingsModel';
import styles from './McpServersPart.module.css';

const emptyServer = (): McpServer => ({
    name: '', transport: 'stdio', command: '', args: [], url: '', env: {}, headers: {}, network: false, enabled: true,
    requireApproval: true, exposeResources: true, exposePrompts: true, allowTools: [], denyTools: [], autoApprove: [], rest: {},
});

/** The text fields of the dialog, as the user types them (lines), before they are parsed on save. */
interface Texts { args: string; env: string; headers: string; allow: string; deny: string; auto: string }
type Edit = { index: number | null; draft: McpServer; texts: Texts };

const textsOf = (server: McpServer): Texts => ({
    args: server.args.join('\n'),
    env: formatPairs(server.env, '='),
    headers: formatPairs(server.headers, ':'),
    allow: server.allowTools.join('\n'),
    deny: server.denyTools.join('\n'),
    auto: server.autoApprove.join('\n'),
});

/** The MCP servers the chat connects to (`ai_chat_mcp_servers`). */
const McpServersPart: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
    /** What the engine heard of each server; null when it has not said. */
    engine: ChatEngineStatus | null;
}> = ({ config, setConfig, engine }) => {
    const { t } = useTranslation();
    const parsed = parseMcpServers(config.ai_chat_mcp_servers);
    const list = parsed.ok ? parsed.value : [];
    const [edit, setEdit] = useState<Edit | null>(null);
    const [error, setError] = useState<string | null>(null);
    const write = (next: McpServer[]) => setConfig((prev) => ({ ...prev, ai_chat_mcp_servers: serializeMcpServers(next) }));

    const open = (index: number | null) => {
        setError(null);
        const draft = index === null ? emptyServer() : list[index];
        setEdit({ index, draft, texts: textsOf(draft) });
    };
    const patch = (change: Partial<McpServer>) => setEdit((prev) => (prev ? { ...prev, draft: { ...prev.draft, ...change } } : prev));
    const text = (change: Partial<Texts>) => setEdit((prev) => (prev ? { ...prev, texts: { ...prev.texts, ...change } } : prev));

    const save = () => {
        if (!edit) return;
        const { draft, texts, index } = edit;
        if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/.test(draft.name)) return setError(t('settings.chat.mcp.badName'));
        if (list.some((other, at) => at !== index && other.name === draft.name)) return setError(t('settings.chat.mcp.duplicate'));
        if (draft.transport === 'stdio' && !draft.command.trim()) return setError(t('settings.chat.mcp.needCommand'));
        if (draft.transport !== 'stdio' && !/^https?:\/\/.+/.test(draft.url.trim())) return setError(t('settings.chat.mcp.needUrl'));
        const next: McpServer = {
            ...draft,
            command: draft.command.trim(),
            url: draft.url.trim(),
            args: parseLines(texts.args),
            env: parsePairs(texts.env, '='),
            headers: parsePairs(texts.headers, ':'),
            allowTools: parseLines(texts.allow),
            denyTools: parseLines(texts.deny),
            autoApprove: parseLines(texts.auto),
        };
        write(index === null ? [...list, next] : list.map((item, at) => (at === index ? next : item)));
        setEdit(null);
        setError(null);
    };

    const stdio = edit?.draft.transport === 'stdio';
    return (
        <div className={styles.part}>
            <div className={styles.partHead}>
                <h4 className={styles.partTitle}>{t('settings.chat.mcp.title')}</h4>
                <p className={styles.lead}>{t('settings.chat.mcp.lead')}</p>
            </div>
            {!parsed.ok && <p className={styles.error} role="alert">{t('settings.chat.unreadable', { error: parsed.error })}</p>}
            {parsed.ok && list.length === 0 && <p className={styles.note}>{t('settings.chat.mcp.none')}</p>}
            {list.length > 0 && (
                <ul className={styles.rows} aria-label={t('settings.chat.mcp.title')}>
                    {list.map((server, index) => (
                        <li key={server.name} className={styles.row}>
                            <div className={styles.rowMain}>
                                <span className={styles.rowName}>{server.name}</span>
                                <span className={styles.meta}>{server.transport}</span>
                                <span className={styles.meta}>{server.transport === 'stdio' ? server.command : server.url}</span>
                                {server.transport === 'stdio' && server.network && <span className={styles.meta}>{t('settings.chat.mcp.networkOn')}</span>}
                                {Object.keys(server.env).length > 0 && <span className={styles.meta}>{t('settings.chat.mcp.envKeys', { keys: Object.keys(server.env).join(', ') })}</span>}
                                {!server.enabled && <span className={styles.meta}>{t('settings.chat.mcp.off')}</span>}
                                {(() => {
                                    const heard = engine?.mcp_servers.find((item) => item.name === server.name);
                                    if (!heard) return null;
                                    if (heard.state === 'failed') {
                                        return (
                                            <div className={styles.failure}>
                                                <span className={styles.error}>{t(heard.code ? `settings.chat.status.mcp.failure.${heard.code}` : 'settings.chat.status.mcp.failed')}</span>
                                                {heard.error && (
                                                    <details className={styles.detail}>
                                                        <summary className={styles.detailSummary}>{t('settings.chat.status.mcp.detail')}</summary>
                                                        <code className={styles.meta}>{heard.error}</code>
                                                    </details>
                                                )}
                                            </div>
                                        );
                                    }
                                    return <span className={styles.meta}>{t(`settings.chat.status.mcp.${heard.state}`, { count: heard.tool_count })}</span>;
                                })()}
                            </div>
                            <button type="button" className="ui-icon-button" aria-label={t('settings.chat.edit', { name: server.name })} title={t('settings.chat.edit', { name: server.name })} onClick={() => open(index)}>
                                <Pencil size={14} aria-hidden="true" />
                            </button>
                            <button type="button" className="ui-icon-button ui-icon-button--danger" aria-label={t('settings.chat.remove', { name: server.name })} title={t('settings.chat.remove', { name: server.name })} onClick={() => write(list.filter((_, at) => at !== index))}>
                                <Trash2 size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {parsed.ok && (
                <div>
                    <button type="button" className="ui-secondary-action" onClick={() => open(null)}>
                        <Plus size={14} aria-hidden="true" /> {t('settings.chat.mcp.add')}
                    </button>
                </div>
            )}
            {edit && (
                <EditDialog title={t(edit.index === null ? 'settings.chat.mcp.addTitle' : 'settings.chat.mcp.editTitle')} error={error} onSave={save} onClose={() => setEdit(null)}>
                    <label className="ui-field-label" htmlFor="chat-mcp-name">{t('settings.chat.mcp.name')}</label>
                    <input id="chat-mcp-name" className="glass-input" value={edit.draft.name} autoComplete="off" onChange={(e) => patch({ name: e.target.value })} />
                    <label className="ui-field-label" htmlFor="chat-mcp-transport">{t('settings.chat.mcp.transport')}</label>
                    <select id="chat-mcp-transport" className="glass-input" value={edit.draft.transport} onChange={(e) => patch({ transport: e.target.value as McpServer['transport'] })}>
                        <option value="stdio">stdio</option>
                        <option value="streamable_http">streamable_http</option>
                        <option value="sse">sse</option>
                    </select>
                    {stdio ? (
                        <>
                            <label className="ui-field-label" htmlFor="chat-mcp-command">{t('settings.chat.mcp.command')}</label>
                            <input id="chat-mcp-command" className="glass-input" value={edit.draft.command} autoComplete="off" onChange={(e) => patch({ command: e.target.value })} />
                            <label className="ui-field-label" htmlFor="chat-mcp-args">{t('settings.chat.mcp.args')}</label>
                            <textarea id="chat-mcp-args" className="glass-input" rows={3} value={edit.texts.args} onChange={(e) => text({ args: e.target.value })} />
                            <label className={styles.check}>
                                <input type="checkbox" checked={edit.draft.network} onChange={(e) => patch({ network: e.target.checked })} />
                                {t('settings.chat.mcp.network')}
                            </label>
                            <div className="ui-field-hint">{t('settings.chat.mcp.networkHint')}</div>
                        </>
                    ) : (
                        <>
                            <label className="ui-field-label" htmlFor="chat-mcp-url">{t('settings.chat.mcp.url')}</label>
                            <input id="chat-mcp-url" className="glass-input" value={edit.draft.url} autoComplete="off" onChange={(e) => patch({ url: e.target.value })} />
                            <label className="ui-field-label" htmlFor="chat-mcp-headers">{t('settings.chat.mcp.headers')}</label>
                            <textarea id="chat-mcp-headers" className="glass-input" rows={3} autoComplete="off" value={edit.texts.headers} placeholder="Authorization: Bearer ..." onChange={(e) => text({ headers: e.target.value })} />
                        </>
                    )}
                    <label className="ui-field-label" htmlFor="chat-mcp-env">{t('settings.chat.mcp.env')}</label>
                    <textarea id="chat-mcp-env" className="glass-input" rows={3} autoComplete="off" value={edit.texts.env} placeholder="API_KEY=..." onChange={(e) => text({ env: e.target.value })} />
                    <label className={styles.check}>
                        <input type="checkbox" checked={edit.draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
                        {t('settings.chat.mcp.enabled')}
                    </label>
                    <label className={styles.check}>
                        <input type="checkbox" checked={edit.draft.requireApproval} onChange={(e) => patch({ requireApproval: e.target.checked })} />
                        {t('settings.chat.mcp.requireApproval')}
                    </label>
                    <label className="ui-field-label" htmlFor="chat-mcp-auto">{t('settings.chat.mcp.autoApprove')}</label>
                    <textarea id="chat-mcp-auto" className="glass-input" rows={2} value={edit.texts.auto} onChange={(e) => text({ auto: e.target.value })} />
                    <label className="ui-field-label" htmlFor="chat-mcp-allow">{t('settings.chat.mcp.allowTools')}</label>
                    <textarea id="chat-mcp-allow" className="glass-input" rows={2} value={edit.texts.allow} onChange={(e) => text({ allow: e.target.value })} />
                    <label className="ui-field-label" htmlFor="chat-mcp-deny">{t('settings.chat.mcp.denyTools')}</label>
                    <textarea id="chat-mcp-deny" className="glass-input" rows={2} value={edit.texts.deny} onChange={(e) => text({ deny: e.target.value })} />
                    <label className={styles.check}>
                        <input type="checkbox" checked={edit.draft.exposeResources} onChange={(e) => patch({ exposeResources: e.target.checked })} />
                        {t('settings.chat.mcp.exposeResources')}
                    </label>
                    <label className={styles.check}>
                        <input type="checkbox" checked={edit.draft.exposePrompts} onChange={(e) => patch({ exposePrompts: e.target.checked })} />
                        {t('settings.chat.mcp.exposePrompts')}
                    </label>
                </EditDialog>
            )}
        </div>
    );
};

export default McpServersPart;
