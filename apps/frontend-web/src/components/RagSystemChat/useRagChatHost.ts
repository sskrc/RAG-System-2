import { createElement, useContext, useMemo, type ComponentType } from 'react';
import { PlantUmlServerContext } from '../Markdown/plantUmlServer';
import { useConfig } from '../../contexts/ConfigContext';
import { useUserJobs } from '../../contexts/UserJobsContext';
import { pollFailureIsFinal } from '../../contexts/jobOutcome';
import { currentUrl, navigate } from '../../router';
import { getJob } from '../../services/UserJobService';
import PathPickerModal from '../common/PathPickerModal';
import { useUser } from '../UserContext';
import type { ChatHost, ChatHostJobs, ChatPlacePickerProps } from '../../chat/chatHost';
import { explorerLink } from '../FileExplorer/utils/explorerUrl';
import RagFilePreview from './RagFilePreview';
import RagAttachmentPreview from './RagAttachmentPreview';
import RagFileThumbnail from './RagFileThumbnail';
import PresentedThumbnailSync from './PresentedThumbnailSync';
import RagBackLayer from './RagBackLayer';
import ChatShareDialog from './ChatShareDialog';
import { importDesign } from '../Design/designApi';
import { chatJobOf, userJobSeedOf } from './chatJobs';
import { appFileUuid } from './presentedFileInode';
import { chatFilesAddress } from './chatAddress';
import { RAG_CARD_KINDS } from './ragCardKinds';
import { RAG_CHAT_TOOLS } from './fileToolLabels';
import enTranslation from '../../locales/en/translation.json';
import jaTranslation from '../../locales/ja/translation.json';

/** The server's record of a job, or `gone` when it has none; a failure worth asking again about rejects. */
export const lookUpJob: ChatHostJobs['look'] = (id) => getJob(id).then(chatJobOf).catch((error: unknown) => {
    if (pollFailureIsFinal(error)) return 'gone';
    throw error;
});

/**
 * Where RAG-System serves the chat package's simulation pages (vite.config.ts
 * puts them in the bundle at the root; Caddy gives each its policy). The
 * chat has no default: without this it offers no Run.
 */
export const SIMULATION_PAGE = '/simulation-host.html';

/** A folder or a file in the explorer, from the explorer's own link. */
const showInExplorer: NonNullable<ChatHost['showInApp']> = (file) => {
    const uuid = appFileUuid(file);
    if (!uuid) return;
    navigate(explorerLink(file.kind === 'folder' ? { dir: uuid } : { file: uuid }));
};

/** Every conversation's files, on the chat's page (chat-files-view-2026-12-15.md): Back closes it. */
const showChatFiles = () => navigate(chatFilesAddress(currentUrl()));

/** The explorer's folder picker as the chat's picker of a place: the place is the folder's (or the file's) path. */
const RagPlacePicker: ComponentType<ChatPlacePickerProps> = ({ onPick, ...rest }) => (
    createElement(PathPickerModal, { ...rest, onPick: (picked) => onPick({ place: picked.path }) })
);

/**
 * RAG-System's words for the buttons its pieces add to the chat (a folder, the
 * explorer), from the app's own catalogs (`chatHost.*`). The chat takes them as
 * sentences, one set per language, and puts the file's name in `{{name}}` itself.
 */
export const RAG_CHAT_WORDS: NonNullable<ChatHost['words']> = { ja: jaTranslation.chatHost, en: enTranslation.chatHost };

/**
 * RAG-System as the chat's host: its file viewer and thumbnails, folder
 * picker, history, signed-in user, settings and transfer widget, handed over
 * as the `ChatHost` the chat asks for (chatHost.ts).
 */
export const useRagChatHost = (): ChatHost => {
    const { user } = useUser();
    const { config } = useConfig();
    const { jobs, track } = useUserJobs();
    // The server ConfigProvider says there is, or none: the chat draws PlantUML only when it is told.
    const plantUmlServer = useContext(PlantUmlServerContext);
    const uid = user?.uid;
    const isAdmin = user?.is_admin;
    const fullAccessEnabled = config?.ai_chat_full_access_enabled !== false;
    const sharingAllowed = config?.allow_sharing !== false;
    const chatJobs = useMemo<ChatHostJobs>(() => ({
        list: jobs.map(chatJobOf),
        track: (seed, options) => track(userJobSeedOf(seed), options),
        look: lookUpJob,
    }), [jobs, track]);
    return useMemo<ChatHost>(() => ({
        // The key the chat keeps the user's choices under is the uid's digits, as before.
        user: uid === undefined ? null : { id: String(uid), isAdmin: isAdmin === true },
        fullAccessEnabled,
        jobs: chatJobs,
        FilePreview: RagFilePreview,
        AttachmentPreview: RagAttachmentPreview,
        FileThumbnail: RagFileThumbnail,
        ThumbnailSync: PresentedThumbnailSync,
        PlacePicker: RagPlacePicker,
        BackLayer: RagBackLayer,
        // Only where the instance allows links (`allow_sharing`).
        ...(sharingAllowed ? { ShareDialog: ChatShareDialog } : {}),
        showInApp: showInExplorer,
        showFiles: showChatFiles,
        importDesign,
        cardKinds: RAG_CARD_KINDS,
        tools: RAG_CHAT_TOOLS,
        words: RAG_CHAT_WORDS,
        simulationPage: SIMULATION_PAGE,
        plantUmlServer,
    }), [uid, isAdmin, fullAccessEnabled, sharingAllowed, chatJobs, plantUmlServer]);
};
