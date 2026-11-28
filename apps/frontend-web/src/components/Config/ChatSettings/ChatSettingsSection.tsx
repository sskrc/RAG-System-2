import React from 'react';
import { useTranslation } from 'react-i18next';
import { MessagesSquare } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import ConnectionsPart from './ConnectionsPart';
import McpServersPart from './McpServersPart';
import { useChatEngineStatus } from './useChatEngineStatus';
import styles from './ChatSettingsSection.module.css';

type Keys<V> = { [K in keyof UnifiedConfig]: UnifiedConfig[K] extends V ? K : never }[keyof UnifiedConfig] & `ai_chat_${string}`;

/** The built-in tools a switch turns on or off. */
const TOOLS: Keys<boolean>[] = ['ai_chat_code_sandbox', 'ai_chat_http_request', 'ai_chat_yt_dlp', 'ai_chat_web_search', 'ai_chat_browser'];

const TEXTS: Keys<string>[] = [
    'ai_chat_http_allow_hosts', 'ai_chat_yt_dlp_program', 'ai_chat_searxng_url',
    'ai_chat_searxng_user_agent', 'ai_chat_sandbox_broker',
];

const NUMBERS: Keys<number>[] = [
    'ai_chat_max_turns', 'ai_chat_max_turns_per_user', 'ai_chat_agent_max_steps', 'ai_chat_subagent_max_steps',
    'ai_chat_host_call_seconds', 'ai_chat_parallel_reads', 'ai_chat_parallel_subagents', 'ai_chat_media_runs',
    'ai_chat_media_runs_per_user', 'ai_chat_searxng_timeout_seconds', 'ai_chat_mcp_idle_seconds',
    'ai_chat_mcp_timeout_seconds', 'ai_chat_mcp_cache_seconds', 'ai_chat_sandbox_timeout_seconds',
    'ai_chat_sandbox_memory_mb', 'ai_chat_sandbox_concurrent', 'ai_chat_sandbox_concurrent_per_user',
    'ai_chat_engine_files_total_mb', 'ai_chat_engine_file_max_mb', 'ai_chat_engine_files_ttl_seconds',
];

/** The dialogue mode's card (voice-call-dialogue-2026-11-21.md): one-line texts, then the two with a fixed set of values. */
const DIALOGUE_TEXTS: Keys<string>[] = ['ai_chat_dialogue_name', 'ai_chat_dialogue_relationship', 'ai_chat_dialogue_situation', 'ai_chat_dialogue_voice'];
const DIALOGUE_CHOICES: { key: Keys<string>; values: string[] }[] = [
    { key: 'ai_chat_dialogue_gender', values: ['female', 'male'] },
    { key: 'ai_chat_dialogue_backchannel', values: ['low', 'mid', 'high'] },
];

const LISTS: Keys<string[]>[] = ['ai_chat_mcp_enabled', 'ai_chat_mcp_roots'];

/** Where the chat's tools and connections are set (ai-chat-settings-ui-2026-11-20.md). */
const ChatSettingsSection: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
}> = ({ config, setConfig }) => {
    const { t } = useTranslation();
    const engine = useChatEngineStatus();
    const set = (key: keyof UnifiedConfig, value: unknown) => setConfig((prev) => ({ ...prev, [key]: value }));
    return (
        <div className={styles.section}>
            <h3 className={styles.title}><MessagesSquare size={22} aria-hidden="true" /> {t('settings.chat.title')}</h3>
            <p className={styles.restart} role="note">{t('settings.chat.restart')}</p>

            <ConnectionsPart config={config} setConfig={setConfig} engine={engine} />
            <McpServersPart config={config} setConfig={setConfig} engine={engine} />

            <div className={styles.part}>
                <div className={styles.partHead}>
                    <h4 className={styles.partTitle}>{t('settings.chat.tools.title')}</h4>
                    <p className={styles.lead}>{t('settings.chat.tools.lead')}</p>
                </div>
                <div className={`glass ${styles.fields}`}>
                    {TOOLS.map((key) => (
                        <label key={key} className={styles.check}>
                            <input type="checkbox" name={key} checked={config[key]} onChange={(e) => set(key, e.target.checked)} />
                            {t(`settings.chat.rows.${key}`)}
                        </label>
                    ))}
                </div>
            </div>

            <div className={styles.part}>
                <div className={styles.partHead}>
                    <h4 className={styles.partTitle}>{t('settings.chat.dialogue.title')}</h4>
                    <p className={styles.lead}>{t('settings.chat.dialogue.lead')}</p>
                </div>
                <div className={`glass ${styles.fields}`}>
                    <label className={styles.check}>
                        <input type="checkbox" name="ai_chat_dialogue_enabled" checked={config.ai_chat_dialogue_enabled} onChange={(e) => set('ai_chat_dialogue_enabled', e.target.checked)} />
                        {t('settings.chat.rows.ai_chat_dialogue_enabled')}
                    </label>
                    <div className={styles.field}>
                        <label className="ui-field-label" htmlFor="chat-ai_chat_dialogue_persona">{t('settings.chat.rows.ai_chat_dialogue_persona')}</label>
                        <textarea id="chat-ai_chat_dialogue_persona" className="glass-input" rows={4} maxLength={1000} value={config.ai_chat_dialogue_persona}
                            aria-describedby="chat-ai_chat_dialogue_persona-hint" onChange={(e) => set('ai_chat_dialogue_persona', e.target.value)} />
                        <div id="chat-ai_chat_dialogue_persona-hint" className="ui-field-hint">{t('settings.chat.dialogue.personaHint')}</div>
                    </div>
                    {DIALOGUE_TEXTS.map((key) => (
                        <div key={key} className={styles.field}>
                            <label className="ui-field-label" htmlFor={`chat-${key}`}>{t(`settings.chat.rows.${key}`)}</label>
                            <input id={`chat-${key}`} type="text" className="glass-input" autoComplete="off" maxLength={key === 'ai_chat_dialogue_voice' ? 64 : 1000} value={config[key]} onChange={(e) => set(key, e.target.value)} />
                        </div>
                    ))}
                    {DIALOGUE_CHOICES.map(({ key, values }) => (
                        <div key={key} className={styles.field}>
                            <label className="ui-field-label" htmlFor={`chat-${key}`}>{t(`settings.chat.rows.${key}`)}</label>
                            <select id={`chat-${key}`} className="glass-input" value={config[key]} onChange={(e) => set(key, e.target.value)}>
                                <option value="">{t('settings.chat.dialogue.options.unset')}</option>
                                {values.map((value) => <option key={value} value={value}>{t(`settings.chat.dialogue.options.${value}`)}</option>)}
                            </select>
                        </div>
                    ))}
                </div>
            </div>

            <details className={styles.part}>
                <summary className={styles.partTitle}>{t('settings.chat.more')}</summary>
                <div className={`glass ${styles.fields}`}>
                    {TEXTS.map((key) => (
                        <div key={key} className={styles.field}>
                            <label className="ui-field-label" htmlFor={`chat-${key}`}>{t(`settings.chat.rows.${key}`)}</label>
                            <input id={`chat-${key}`} type="text" className="glass-input" autoComplete="off" value={config[key]} onChange={(e) => set(key, e.target.value)} />
                        </div>
                    ))}
                    {LISTS.map((key) => (
                        <div key={key} className={styles.field}>
                            <label className="ui-field-label" htmlFor={`chat-${key}`}>{t(`settings.chat.rows.${key}`)}</label>
                            <textarea id={`chat-${key}`} className="glass-input" rows={2} value={config[key].join('\n')}
                                onChange={(e) => set(key, e.target.value.split('\n').map((line) => line.trim()).filter(Boolean))} />
                            <div className="ui-field-hint">{t('settings.chat.onePerLine')}</div>
                        </div>
                    ))}
                    {NUMBERS.map((key) => (
                        <div key={key} className={styles.field}>
                            <label className="ui-field-label" htmlFor={`chat-${key}`}>{t(`settings.chat.rows.${key}`)}</label>
                            <input id={`chat-${key}`} type="number" min={0} className="glass-input" value={config[key]}
                                onChange={(e) => set(key, Math.max(0, Math.trunc(Number(e.target.value) || 0)))} />
                        </div>
                    ))}
                </div>
            </details>
        </div>
    );
};

export default ChatSettingsSection;
