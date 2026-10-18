import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../../lib/api';
import type { AiIndexReport } from '../Sidebar/aiIndexTypes';
import type { Inode } from '../../../types';

export const normalizeAiIndexReport = (rawData: unknown): AiIndexReport => {
    const data = (typeof rawData === 'string'
        ? { summary: rawData, units: [] }
        : (rawData || {})) as Partial<AiIndexReport> & Record<string, unknown>;

    return {
        ...data,
        summary: typeof data.summary === 'string' ? data.summary : '',
        units: Array.isArray(data.units) ? data.units : [],
    } as AiIndexReport;
};

export interface AiIndexModalState {
    open: boolean;
    report: AiIndexReport | null;
    loading: boolean;
    error: string | null;
}

export interface UseAiIndexModalResult {
    state: AiIndexModalState;
    /** Opens for the single selected file and fetches its full report. */
    openModal: () => Promise<void>;
    closeModal: () => void;
}

/**
 * The AI index detail modal: its five pieces of state, the fetch that fills
 * them, and the rule that it closes as soon as the selection moves off the
 * file it was opened for.
 *
 * Those five `useState` calls plus a reset that had to be written out twice —
 * once in `onClose` and once in the selection-changed effect — were the single
 * largest state cluster in `FileExplorer`. Keeping them together means the
 * reset exists once and cannot drift.
 */
export function useAiIndexModal(options: {
    enabled: boolean;
    selectedFiles: Inode[];
    /** Sidebar-populated cache, used as a fallback when the full fetch fails. */
    cacheRef: React.MutableRefObject<Map<string, AiIndexReport>>;
}): UseAiIndexModalResult {
    const { enabled, selectedFiles, cacheRef } = options;
    const { t } = useTranslation();

    const [open, setOpen] = useState(false);
    const [report, setReport] = useState<AiIndexReport | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const fileUuidRef = useRef<string | null>(null);

    const closeModal = useCallback(() => {
        setOpen(false);
        setReport(null);
        setError(null);
        setLoading(false);
        fileUuidRef.current = null;
    }, []);

    const openModal = useCallback(async () => {
        if (!enabled) return;
        const selectedFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
        const uuid = selectedFile?.file_uuid;
        if (!uuid) return;

        setOpen(true);
        setError(null);
        fileUuidRef.current = uuid;
        setReport(null);
        setLoading(true);

        try {
            const resp = await apiClient.get(apiUrl(routes.aiSummary, { uuid }), { params: { mode: 'full' } });
            setReport(normalizeAiIndexReport(resp.data));
        } catch (err) {
            console.error('Failed to load full AI index report:', err);
            const fallback = cacheRef.current.get(uuid) || null;
            if (fallback) setReport(fallback);
            setError(t('sidebar.aiIndexModalLoadFailed') || 'Failed to load the full index details.');
        } finally {
            setLoading(false);
        }
    }, [cacheRef, enabled, selectedFiles, t]);

    // The modal describes one file. Once the selection is something else, what
    // it shows is stale, so it closes rather than lying.
    const selectedUuid = selectedFiles.length === 1 ? selectedFiles[0].file_uuid || null : null;
    useEffect(() => {
        if (!open) return;
        if (selectedUuid === fileUuidRef.current) return;
        closeModal();
    }, [closeModal, open, selectedUuid]);

    return { state: { open, report, loading, error }, openModal, closeModal };
}

export default useAiIndexModal;
