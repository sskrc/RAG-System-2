import { useMemo } from 'react';
import { useConfig } from '../../contexts/ConfigContext';
import { useUserJobs } from '../../contexts/UserJobsContext';
import { pollFailureIsFinal } from '../../contexts/jobOutcome';
import { navigate } from '../../router';
import { getJob } from '../../services/UserJobService';
import PathPickerModal from '../common/PathPickerModal';
import { useUser } from '../UserContext';
import type { ChatHost } from '@rag-system/chat-ui/chatHost';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import PresentedFiles from './PresentedFiles';
import RagFilePreview from './RagFilePreview';
import ScoreViewer from './ScoreViewer';
import PresentedThumbnailSync from './PresentedThumbnailSync';
import RagBackLayer from './RagBackLayer';
import { RAG_CARD_KINDS } from './ragCardKinds';
import { FILE_TOOLS } from '../../types/fileTools.generated';

/** The server's record of a job, or `gone` when it has none; a failure worth asking again about rejects. */
export const lookUpJob: ChatHost['jobs']['look'] = (id) => getJob(id).catch((error: unknown) => {
    if (pollFailureIsFinal(error)) return 'gone';
    throw error;
});

/**
 * Where RAG-System serves the chat package's simulation pages (vite.config.ts
 * puts them in the bundle at the root; Caddy gives each its policy). The
 * chat has no default: without this it offers no Run.
 */
const SIMULATION_PAGE = '/simulation-host.html';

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
        FilePreview: RagFilePreview,
        PathPicker: PathPickerModal,
        ScoreViewer,
        PresentedFiles,
        PresentedThumbnailSync,
        BackLayer: RagBackLayer,
        openInExplorer,
        cardKinds: RAG_CARD_KINDS,
        tools: FILE_TOOLS,
        simulationPage: SIMULATION_PAGE,
    }), [uid, isAdmin, fullAccessEnabled, jobs, track]);
};
