import { apiUrl, routes } from '../../../lib/api';
import { useApiResource } from '../../../hooks/useApiResource';
import type { AiBackendsReport } from '../../../types/api.generated';

/**
 * What the backend knows about AI-Router right now: the router's state, the
 * models a use can be assigned, where each use goes, and the settings the
 * environment sets. Read from `GET /api/fs/config/ai-backends`, which reads the
 * liveness sweep's copy -- it never asks the router inside the request. The
 * endpoint rows are not here: they are the router's, edited on its own
 * admin screen (ai-router-2026-11-01.md C5).
 */
export function useAiBackendsReport(enabled: boolean): AiBackendsReport | undefined {
    return useApiResource<AiBackendsReport>(enabled ? apiUrl(routes.configAiBackends) : null).data;
}

/** The settings the environment sets: edits to them are replaced at the next start. */
export const isPinned = (report: AiBackendsReport | undefined, key: string): string | null =>
    report?.pinned.find((setting) => setting.key === key)?.env ?? null;

/** The settings of the chat server's part (ai-chat-settings-s1-2026-11-12.md): one the environment sets locks the part. */
export const CHAT_SERVER_SETTINGS = ['ai_chat_url', 'ai_chat_token', 'ai_chat_allow_plaintext'] as const;

/** Whether the environment sets any of `keys`. */
export const anyPinned = (report: AiBackendsReport | undefined, keys: readonly string[]): boolean =>
    keys.some((key) => isPinned(report, key) !== null);
