/**
 * A message's thinking, one line until opened: a line of the trace, in the
 * same quiet type as the tool calls (chat-tool-trace-quiet-2026-10-28.md).
 *
 * Out of `ToolTraceView.tsx` when the thinking stopped coming back with the
 * conversation (chat-history-light-2026-10-23.md): a stored message carries
 * the last line and the length, and the text is fetched when the card is
 * opened. A turn streaming here holds its thinking on the trace and draws
 * only the last lines of it, however long it grows.
 */

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Brain, Loader2 } from 'lucide-react';
import type { Message } from './chatTypes';
import { latestThinkingLine, thinkingTail, THINKING_TAIL_LINES } from './thinkingText';
import styles from './ThinkingPanel.module.css';

interface CardProps {
    /** What the folded card shows. */
    line: string;
    expanded: boolean;
    onToggle: () => void;
    children: React.ReactNode;
}

const ThinkingCard: React.FC<CardProps> = ({ line, expanded, onToggle, children }) => {
    const { t } = useTranslation();
    return (
        <div
            className={styles.card}
            role="button"
            tabIndex={0}
            aria-expanded={expanded}
            aria-label={t('chat.thinking.label')}
            onClick={onToggle}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onToggle();
                }
            }}
        >
            <span className={styles.head}>
                <Brain size={14} className={styles.icon} />
                <span className={styles.label}>{t('chat.thinking.label')}</span>
                {!expanded && <span className={`ui-text-ellipsis ${styles.line}`}>{line}</span>}
            </span>
            {expanded && <span className={styles.text}>{children}</span>}
        </div>
    );
};

/**
 * A thinking card of the trace, the text all here (a turn streamed into
 * this screen). Opened, it draws the last THINKING_TAIL_LINES lines; the
 * rest only when asked for.
 */
export const StreamedThinking: React.FC<{ text: string; expanded: boolean; onToggle: () => void }> = ({ text, expanded, onToggle }) => {
    const { t } = useTranslation();
    const [whole, setWhole] = useState(false);
    if (!text.trim()) return null;
    const tail = thinkingTail(text, THINKING_TAIL_LINES);
    const shown = whole ? text.trimEnd() : tail.text;
    return (
        <div className={styles.block}>
            <ThinkingCard line={latestThinkingLine(text)} expanded={expanded} onToggle={onToggle}>
                {shown}
            </ThinkingCard>
            {expanded && tail.hidden > 0 && (
                <button type="button" className={styles.more} onClick={() => setWhole((value) => !value)}>
                    {whole ? t('chat.thinkingPanel.showTail', { count: THINKING_TAIL_LINES }) : t('chat.thinkingPanel.showAll', { count: tail.hidden })}
                </button>
            )}
        </div>
    );
};

/**
 * The thinking of a stored message: its last line until opened, then the
 * text the server kept (its first 32,000 characters), fetched on the first
 * opening. What the server did not keep is counted, not shown.
 */
export const StoredThinking: React.FC<{ message: Message; onLoad: () => Promise<void> }> = ({ message, onLoad }) => {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
    const text = message.thinking;
    const line = message.thinkingTail ?? (text ? latestThinkingLine(text) : '');
    if (!line.trim() && !text?.trim()) return null;
    const toggle = () => {
        const opening = !expanded;
        setExpanded(opening);
        if (opening && text === undefined && state !== 'loading') {
            setState('loading');
            onLoad().then(() => setState('idle'), () => setState('failed'));
        }
    };
    const left = text !== undefined && message.thinkingChars !== undefined
        ? message.thinkingChars - Array.from(text).length
        : 0;
    return (
        <div className={styles.block}>
            <ThinkingCard line={line} expanded={expanded} onToggle={toggle}>
                {text !== undefined
                    ? text.trimEnd()
                    : state === 'failed'
                        ? t('chat.thinkingPanel.loadFailed')
                        : <Loader2 size={14} className="animate-spin" aria-label={t('chat.thinkingPanel.loading')} />}
            </ThinkingCard>
            {expanded && left > 0 && (
                <div className={styles.omitted}>{t('chat.thinkingPanel.omitted', { count: left })}</div>
            )}
        </div>
    );
};
