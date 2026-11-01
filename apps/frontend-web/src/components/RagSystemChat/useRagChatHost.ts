import { useMemo } from 'react';
import { useConfig } from '../../contexts/ConfigContext';
import { useUserJobs } from '../../contexts/UserJobsContext';
import { pollFailureIsFinal } from '../../contexts/jobOutcome';
import { navigate } from '../../router';
import { getJob } from '../../services/UserJobService';
import PathPickerModal from '../common/PathPickerModal';
import { useUser } from '../UserContext';
import type { ChatHost } from '../AIChat/chatHost';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import FullPreviewOverlay from '../FileExplorer/FullPreviewOverlay';
import PresentedFiles from './PresentedFiles';
import ScoreViewer from './ScoreViewer';
import PresentedThumbnailSync from './PresentedThumbnailSync';
import RagBackLayer from './RagBackLayer';
import { RAG_CARD_KINDS } from './ragCardKinds';

/** The server's record of a job, or `gone` when it has none; a failure worth asking again about rejects. */
export const lookUpJob: ChatHost['jobs']['look'] = (id) => getJob(id).catch((error: unknown) => {
    if (pollFailureIsFinal(error)) return 'gone';
    throw error;
});

/** A folder or a file in the explorer, from the explorer's own link. */
const openInExplorer: ChatHost['openInExplorer'] = (file) => {
    const uuid = file.uuid?.trim();
    if (!uuid) return;
    navigate(explorerLink(file.is_dir ? { dir: uuid } : { file: uuid }));
};

/**
 * RAG-System as the chat's host: its file viewer, folder picker, history,
 * signed-in user, settings and transfer widget, handed over as the
 * `ChatHost` the chat asks for (chatHost.ts).
 */
export const useRagChatHost = (): ChatHost => {
    const { user } = useUser();
    const { config } = useConfig();
    const { jobs, track } = useUserJobs();
    const uid = user?.uid;
    const isAdmin = user?.is_admin;
    const fullAccessEnabled = config?.ai_chat_full_access_enabled !== false;
    return useMemo<ChatHost>(() => ({
        user: uid === undefined ? null : { uid, is_admin: isAdmin === true },
        fullAccessEnabled,
        jobs: { list: jobs, track, look: lookUpJob },
        FilePreview: FullPreviewOverlay,
        PathPicker: PathPickerModal,
        ScoreViewer,
        PresentedFiles,
        PresentedThumbnailSync,
        BackLayer: RagBackLayer,
        openInExplorer,
        cardKinds: RAG_CARD_KINDS,
    }), [uid, isAdmin, fullAccessEnabled, jobs, track]);
};
