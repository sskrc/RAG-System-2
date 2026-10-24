import { apiUrl, routes } from '../../../lib/api';
import { useApiResource } from '../../../hooks/useApiResource';
import type { AiBackendRow, AiBackendsReport } from '../../../types/api.generated';

/**
 * What the backend knows about each saved row right now: the answers the
 * screen shows beside the fields (W "自動の項目は、今の答えを横に出す" and
 * "行ごとの状態を出す"). Read from `GET /api/fs/config/ai-backends`, which
 * reads the liveness sweep's copy -- it never asks a service inside the request.
 */
export type AiBackendRowStatus = AiBackendRow;

/** The report, and each row's part of it by the row's id. Nothing on the setup page (no services run yet). */
export function useAiBackendsReport(enabled: boolean): { report: AiBackendsReport | undefined; byId: Map<string, AiBackendRowStatus> } {
    const { data } = useApiResource<AiBackendsReport>(enabled ? apiUrl(routes.configAiBackends) : null);
    const byId = new Map((data?.rows ?? []).map((row) => [row.id, row] as const));
    return { report: data, byId };
}

/** The settings the environment sets: edits to them are replaced at the next start. */
export const isPinned = (report: AiBackendsReport | undefined, key: string): string | null =>
    report?.pinned.find((setting) => setting.key === key)?.env ?? null;
