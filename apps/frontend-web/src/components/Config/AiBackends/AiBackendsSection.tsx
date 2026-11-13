import React from 'react';
import { useTranslation } from 'react-i18next';
import { BrainCircuit } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import AiRouterPart from './AiRouterPart';
import ChatServerPart from './ChatServerPart';
import UsageAssignments from './UsageAssignments';
import { anyPinned, CHAT_SERVER_SETTINGS, isPinned, useAiBackendsReport } from './aiBackendsReport';
import styles from './AiBackendsSection.module.css';

/**
 * The AI the app offers, as two questions (ai-router-2026-11-01.md C5): where
 *   0. is AI-Router, and what can this app use of it (and where is the chat
 *      server, its pair for the chat: ai-chat-settings-s1-2026-11-12.md);
 *   1. what is each used for -- the uses, each with a model of AI-Router's.
 * Where each AI service runs (the endpoint rows) is the router's, edited on its
 * own admin screen.
 */
const AiBackendsSection: React.FC<{
    mode: 'bootstrap' | 'runtime';
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
}> = ({ mode, config, setConfig }) => {
    const { t } = useTranslation();
    const report = useAiBackendsReport(mode === 'runtime');

    return (
        <div className={styles.section}>
            <h3 className={styles.title}><BrainCircuit size={22} aria-hidden="true" /> {t('settings.aiBackends.title')}</h3>

            <AiRouterPart
                config={config}
                setConfig={setConfig}
                status={report?.router}
                pinned={isPinned(report, 'ai_router_url') !== null || isPinned(report, 'ai_router_token') !== null}
            />

            <ChatServerPart
                config={config}
                setConfig={setConfig}
                status={report?.chat_server}
                pinned={anyPinned(report, CHAT_SERVER_SETTINGS)}
            />

            <div className={styles.part}>
                <div className={styles.partHead}>
                    <h4 className={styles.partTitle}>{t('settings.aiBackends.usesTitle')}</h4>
                </div>
                <UsageAssignments
                    report={report}
                    assignments={config.ai_assignments}
                    disabled={isPinned(report, 'ai_assignments') !== null}
                    onAssignments={(ai_assignments) => setConfig((prev) => ({ ...prev, ai_assignments }))}
                />
            </div>
        </div>
    );
};

export default AiBackendsSection;
