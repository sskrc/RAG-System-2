import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiClient, errorStatus, apiUrl, routes } from '../../../lib/api';
import { useReconnectingEventSource } from '../../../hooks/useReconnectingEventSource';
import type { AiIndexReport } from '../Sidebar/aiIndexTypes';
import type { Inode } from '../../../types';
import { useRichMetadata, type RichMetadata } from '../richMetadata';
import {
    normalizeAiIndexReport,
    useAiIndexModal,
    type AiIndexModalState,
} from './useAiIndexModal';

export type SidebarSummaryStatus = 'none' | 'queued' | 'indexing' | 'completed' | 'stale' | 'error';

/**
 * How long the summary panel stays off after the AI summary endpoint itself
 * failed (no answer, or a 5xx). A refusal for one file (403, 404) does not
 * pause anything: it says nothing about the next file (PA-106).
 */
const AI_SUMMARY_PAUSE_MS = 60_000;

export interface UseSidebarFileDetailsOptions {
    /**
     * `config.ai_processing_enabled` — the server-side switch only. The
     * client-side "the AI service is failing, stop asking for a minute" pause
     * lives in this hook and is folded into the returned `aiSummaryEnabled`.
     */
    aiProcessingEnabled: boolean;
    selectedFiles: Inode[];
    /** The desktop sidebar or the mobile info sheet is actually on screen. */
    sidebarDetailsVisible: boolean;
    /** Document visibility: a hidden tab holds no SSE connection open. */
    pageVisible: boolean;
}

export interface UseSidebarFileDetailsResult {
    /** Config switch AND the AI service still answering. */
    aiSummaryEnabled: boolean;
    aiIndexReport: AiIndexReport | null;
    summaryLoading: boolean;
    summaryStatus: SidebarSummaryStatus;
    /** The selected file's rich metadata (`useRichMetadata`). */
    richMetadata: RichMetadata | null;
    metadataLoading: boolean;
    aiIndexModal: AiIndexModalState;
    openAiIndexModal: () => Promise<void>;
    closeAiIndexModal: () => void;
    /**
     * Forget everything the sidebar is showing, and let no in-flight request
     * publish into it.
     */
    clearSidebarDetails: () => void;
    /**
     * The selection moved, but which file the sidebar will settle on is not
     * decided yet (a multi-select, or a click whose double-click window has
     * not closed). Nothing is cleared — the panel keeps showing what it has —
     * but replies to requests already in flight are dropped, so a slow answer
     * for the previous file cannot land on the new one.
     */
    detachSidebarDetails: () => void;
    /**
     * The sidebar is being activated for exactly `file`. Resets the panel when
     * that is a different file than the one already loaded, and marks `file`
     * as the owner of subsequent replies.
     *
     * Returns true when this is a fresh file, which the caller uses to reset
     * state it owns (the MIDI player handoff).
     */
    beginSidebarActivation: (file: Inode) => boolean;
}

/**
 * Everything the file sidebar shows *about* the selected file that has to be
 * fetched: the AI index summary (plus its live SSE progress and its detail
 * modal) and the rich media metadata.
 *
 * Two rules hold the cluster together and are the reason it is one hook rather
 * than several:
 *
 * 1. **One owner for late replies.** Selection can move faster than the API
 *    answers, so every fetch checks `activeUuidRef` before calling `setState`.
 *    Split the state across hooks and that check has to be duplicated per
 *    hook, where it silently rots.
 * 2. **One reset.** The same eight-line reset was written out four times in
 *    `FileExplorer` (`clearSidebarDetails` plus three copies inside the
 *    sidebar-activation path). It exists once here.
 *
 * Selection state stays with the caller on purpose: this hook reads
 * `selectedFiles`, never writes it.
 */
export function useSidebarFileDetails(
    options: UseSidebarFileDetailsOptions,
): UseSidebarFileDetailsResult {
    const { aiProcessingEnabled, selectedFiles, sidebarDetailsVisible, pageVisible } = options;

    const [aiIndexReport, setAiIndexReport] = useState<AiIndexReport | null>(null);
    const [summaryLoading, setSummaryLoading] = useState(false);
    const [summaryStatus, setSummaryStatus] = useState<SidebarSummaryStatus>('none');
    const [aiSummaryFetchStopped, setAiSummaryFetchStopped] = useState(false);

    const aiIndexCacheRef = useRef<Map<string, AiIndexReport>>(new Map());
    // Only the sidebar activation that survived the double-click window may
    // publish API results; quick selection changes can leave older requests alive.
    const activeUuidRef = useRef<string | null>(null);
    const loadedKeyRef = useRef<string | null>(null);
    // A first read whose reply was dropped because the panel had let go of
    // the file (the click of a double-click). Activating the same file again
    // asks again: the effect below does not, the key being unchanged, and the
    // panel stayed on "読み込み中" for good (Issue #24-7,
    // github-issues-19-30-2026-12-04.md).
    const droppedUuidRef = useRef<string | null>(null);

    const aiSummaryEnabled = aiProcessingEnabled && !aiSummaryFetchStopped;

    useEffect(() => {
        if (!aiSummaryFetchStopped) return;
        const timer = window.setTimeout(() => setAiSummaryFetchStopped(false), AI_SUMMARY_PAUSE_MS);
        return () => window.clearTimeout(timer);
    }, [aiSummaryFetchStopped]);

    const {
        state: aiIndexModal,
        openModal: openAiIndexModal,
        closeModal: closeAiIndexModal,
    } = useAiIndexModal({
        enabled: aiSummaryEnabled,
        selectedFiles,
        cacheRef: aiIndexCacheRef,
    });

    const fetchAiSummary = useCallback(async (uuid: string, background = false, bypassCache = false) => {
        if (!aiSummaryEnabled) {
            if (activeUuidRef.current === uuid) {
                setAiIndexReport(null);
                setSummaryStatus('none');
                setSummaryLoading(false);
            }
            return;
        }

        if (!bypassCache) {
            const cached = aiIndexCacheRef.current.get(uuid);
            if (cached) {
                if (activeUuidRef.current === uuid) {
                    setAiIndexReport(cached);
                    setSummaryStatus('completed');
                    if (!background) {
                        setSummaryLoading(false);
                    }
                }
                return;
            }
        }

        if (!background && activeUuidRef.current === uuid) {
            setSummaryLoading(true);
            setAiIndexReport(null);
            setSummaryStatus('none');
        }
        if (!background && droppedUuidRef.current === uuid) droppedUuidRef.current = null;
        /** The reply is not for the panel any more: the next activation of this file asks again. */
        const drop = () => {
            if (!background) droppedUuidRef.current = uuid;
        };

        try {
            const resp = await apiClient.get(apiUrl(routes.aiSummary, { uuid }), {
                params: { mode: 'preview' },
                // A hung answer would hold the panel on "読み込み中" as well.
                timeout: 30_000,
            });
            const data = normalizeAiIndexReport(resp.data);
            const summaryText = typeof data.summary === 'string' ? data.summary : '';
            const units = Array.isArray(data.units) ? data.units : [];
            const hasIndexData = units.length > 0 || (typeof data.point_count === 'number' && data.point_count > 0);
            // The backend says where the summary stands; "no summary" is a
            // status, not a sentence to recognise (AR-35).
            const hasSummary = data.summary_status === 'ready';

            if (data.summary_status === 'stale') {
                // Indexed before the file changed: nothing of it is shown, and
                // the reindex the change asked for is on its way.
                if (activeUuidRef.current !== uuid) return drop();
                aiIndexCacheRef.current.delete(uuid);
                setAiIndexReport(null);
                setSummaryStatus('stale');
            } else if (hasSummary || hasIndexData) {
                const report: AiIndexReport = {
                    ...data,
                    summary: summaryText,
                    units,
                };
                aiIndexCacheRef.current.set(uuid, report);
                if (activeUuidRef.current !== uuid) return drop();
                setAiIndexReport(report);
                setSummaryStatus('completed');
            } else if (data.summary_status === 'failed' || data.summary_status === 'not_indexed') {
                // Indexed (or failed) with nothing to show: there is nothing
                // to wait for, so no 'queued' and no progress stream.
                if (activeUuidRef.current !== uuid) return drop();
                setAiIndexReport(null);
                setSummaryStatus(data.summary_status === 'failed' ? 'error' : 'none');
            } else {
                if (activeUuidRef.current !== uuid) return drop();
                if (!background) {
                    // Queued or already being indexed: 'queued' opens the SSE
                    // that reports 'generating' and the tokens. This used to
                    // ask tasks/pending first, an admin-only route whose answer
                    // led to 'queued' either way; for everyone else its 403
                    // switched the summary panel off for the session (PA-106).
                    setSummaryStatus('queued');
                    setAiIndexReport(null);
                }
            }
        } catch (err) {
            console.error('Failed to fetch AI summary:', err);
            if (activeUuidRef.current !== uuid) drop();
            if (!background && activeUuidRef.current === uuid) {
                setAiIndexReport(null);
                setSummaryStatus('none');
                setSummaryLoading(false);
                // Only a failing endpoint pauses the panel; a 4xx is about
                // this file alone.
                const status = errorStatus(err);
                if (status === undefined || status >= 500) {
                    setAiSummaryFetchStopped(true);
                }
            }
            return;
        }

        if (!background && activeUuidRef.current === uuid) {
            setSummaryLoading(false);
        } else {
            drop();
        }
    }, [aiSummaryEnabled]);

    /**
     * The state half of the reset. Kept separate from the refs because React
     * forbids touching refs during render, and the render-time correction
     * below needs exactly this half.
     */
    const resetSidebarDetailsState = useCallback(() => {
        setAiIndexReport(null);
        closeAiIndexModal();
        setSummaryStatus('none');
        setSummaryLoading(false);
    }, [closeAiIndexModal]);

    const clearSidebarDetails = useCallback(() => {
        loadedKeyRef.current = null;
        activeUuidRef.current = null;
        resetSidebarDetailsState();
    }, [resetSidebarDetailsState]);

    const detachSidebarDetails = useCallback(() => {
        activeUuidRef.current = null;
    }, []);

    const beginSidebarActivation = useCallback((file: Inode): boolean => {
        const nextUuid = file.file_uuid?.trim() || null;

        if (file.kind === 'Directory' || !nextUuid) {
            clearSidebarDetails();
            return false;
        }

        // The bytes' version too: an overwritten file's summary is read again (code-leftovers-2026-12-20.md L10).
        const nextDetailsKey = `${file.id}:${nextUuid}:${file.kind}:${file.name}:${file.content_version ?? ''}`;
        const isNewFile = loadedKeyRef.current !== nextDetailsKey;
        if (isNewFile) {
            activeUuidRef.current = null;
            resetSidebarDetailsState();
            // `loadedKeyRef` deliberately keeps its stale value: the effect
            // below owns that key and only ever compares it for inequality,
            // which the stale value already satisfies.
        }

        activeUuidRef.current = nextUuid;
        if (!isNewFile && droppedUuidRef.current === nextUuid) {
            droppedUuidRef.current = null;
            void fetchAiSummary(nextUuid);
        }
        return isNewFile;
    }, [clearSidebarDetails, fetchAiSummary, resetSidebarDetailsState]);

    const sidebarSelectedFile = selectedFiles.length === 1 ? selectedFiles[0] : null;
    const sidebarDetailsKey = sidebarSelectedFile
        ? `${sidebarSelectedFile.id}:${sidebarSelectedFile.file_uuid ?? ''}:${sidebarSelectedFile.kind}:${sidebarSelectedFile.name}:${sidebarSelectedFile.content_version ?? ''}`
        : null;
    /** The file the panel can describe, or null: a folder or a multi-selection has nothing to fetch. */
    const detailsSubjectUuid = sidebarSelectedFile && sidebarSelectedFile.kind !== 'Directory'
        ? sidebarSelectedFile.file_uuid?.trim() || null
        : null;

    // Losing the subject is corrected during render, not in the effect below:
    // what the panel holds is already about a file that is no longer selected,
    // and an effect would leave it on screen for one more paint. This is
    // React's "reset state when the input changes" case
    // (https://react.dev/learn/you-might-not-need-an-effect), which is why the
    // effect can start with a plain `return`.
    const [describedSubjectUuid, setDescribedSubjectUuid] = useState<string | null>(detailsSubjectUuid);
    if (describedSubjectUuid !== detailsSubjectUuid) {
        setDescribedSubjectUuid(detailsSubjectUuid);
        if (!detailsSubjectUuid) {
            resetSidebarDetailsState();
        }
    }

    // The other half of that correction: render may not touch refs, so
    // ownership of the in-flight requests is dropped in a *layout* effect,
    // which React runs synchronously in the same commit. A passive effect
    // would leave a microtask-sized window in which a reply for the file that
    // just stopped being selected could still publish into the panel.
    useLayoutEffect(() => {
        if (detailsSubjectUuid) return;
        loadedKeyRef.current = null;
        activeUuidRef.current = null;
    }, [detailsSubjectUuid]);

    useEffect(() => {
        const nextUuid = sidebarSelectedFile?.file_uuid?.trim() || null;

        if (!sidebarSelectedFile || sidebarSelectedFile.kind === 'Directory' || !nextUuid) {
            // Already cleared by the render-time correction above.
            return;
        }

        if (!sidebarDetailsVisible) {
            // The panel is closed and holds some other file: drop it so
            // reopening refetches instead of painting the old file's summary
            // under the new name. This one cannot become a render-time
            // correction like the case above, because "some other file" is
            // `loadedKeyRef`, and render may not read refs.
            // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
            if (loadedKeyRef.current !== sidebarDetailsKey) clearSidebarDetails();
            return;
        }

        if (loadedKeyRef.current === sidebarDetailsKey) {
            return;
        }

        loadedKeyRef.current = sidebarDetailsKey;
        activeUuidRef.current = nextUuid;

        if (aiSummaryEnabled) {
            void fetchAiSummary(nextUuid);
        } else {
            setAiIndexReport(null);
            closeAiIndexModal();
            setSummaryStatus('none');
            setSummaryLoading(false);
        }

    }, [aiSummaryEnabled, clearSidebarDetails, closeAiIndexModal, fetchAiSummary, sidebarDetailsKey, sidebarDetailsVisible, sidebarSelectedFile]);

    // The rich metadata of the file the open panel describes.
    const rich = useRichMetadata(detailsSubjectUuid, {
        filename: sidebarSelectedFile?.name,
        enabled: sidebarDetailsVisible,
        version: sidebarSelectedFile?.content_version,
    });

    // AI Summary SSE
    const primaryFileUuid = selectedFiles.length === 1 ? selectedFiles[0].file_uuid : null;
    // A summary of older bytes (`stale`) is being made again: its progress is followed as a queued one's, so
    // the new summary shows when it is done (live-sync B7, code-leftovers-2026-12-20.md L10).
    const isAiIndexingSession = summaryStatus === 'queued' || summaryStatus === 'indexing' || summaryStatus === 'stale';

    // The summary's progress while it is being made. A dropped stream comes
    // back (it stayed down after an HTTP error, AR-91); what it said while it
    // was down is read again from the summary itself.
    const summaryStreamDroppedRef = useRef(false);
    useReconnectingEventSource({
        enabled: Boolean(primaryFileUuid) && isAiIndexingSession && aiSummaryEnabled && pageVisible,
        connectionKey: primaryFileUuid ?? '',
        url: () => (primaryFileUuid ? apiUrl(routes.fileSummaryEvents, { uuid: primaryFileUuid }) : null),
        onMessage: (e) => {
            try {
                const data = JSON.parse(e.data);
                if (data.status === 'generating') {
                    setSummaryStatus('indexing');
                    setAiIndexReport(null);
                } else if (data.status === 'token') {
                    setSummaryStatus('indexing');
                } else if (data.status === 'completed') {
                    setSummaryStatus('completed');
                    if (primaryFileUuid) {
                        void fetchAiSummary(primaryFileUuid, true, true);
                    }
                } else if (data.status === 'error') {
                    setSummaryStatus('error');
                    setAiIndexReport(null);
                }
            } catch (err) {
                console.error('Failed to parse summary SSE:', err);
            }
        },
        onOpen: () => {
            if (!summaryStreamDroppedRef.current) return;
            summaryStreamDroppedRef.current = false;
            if (primaryFileUuid) void fetchAiSummary(primaryFileUuid, true, true);
        },
        onDisconnect: () => {
            summaryStreamDroppedRef.current = true;
        },
    });

    return {
        aiSummaryEnabled,
        aiIndexReport,
        summaryLoading,
        summaryStatus,
        richMetadata: rich.metadata,
        metadataLoading: rich.loading,
        aiIndexModal,
        openAiIndexModal,
        closeAiIndexModal,
        clearSidebarDetails,
        detachSidebarDetails,
        beginSidebarActivation,
    };
}

export default useSidebarFileDetails;
