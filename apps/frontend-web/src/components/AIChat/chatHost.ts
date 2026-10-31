import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { Inode } from '../../types';
import type { JobKind, UserJob } from '../../types/userJobs.generated';
import type { PresentedFileItem } from './chatTypes';

/**
 * What the chat asks of the app it sits in (ai-router-2026-11-01.md, F1).
 *
 * The chat draws a conversation and nothing else. Whatever needs the app's
 * own pieces (its file viewer, its folder picker, its history, who is signed
 * in, the jobs it follows) comes through here, so the chat reads none of
 * those directly and another app can hold it with a host of its own.
 * `RagSystemChat` is RAG-System's host; `chatHostBoundary.test.ts` keeps this
 * folder from reaching past the door.
 *
 * Components and plain values only, no hooks: a host built from hooks lives
 * in the component that provides it, and this is what it hands over.
 */

/** Who is using the chat: the avatar's look, and the key the choices are kept under. */
export interface ChatHostUser {
    uid: number;
    is_admin: boolean;
}

/** A job the chat started, as the app learns of it before the server says more. */
export type JobSeed = Partial<UserJob> & { id: string; kind: JobKind };

/** The jobs the app follows; the chat starts none itself, it hands them over and reads how far they got. */
export interface ChatHostJobs {
    /** The jobs the app follows now. */
    list: readonly UserJob[];
    /** Follow a job the chat started. `downloaded`: never fetch its output here (a job of a conversation opened again). */
    track: (seed: JobSeed, options?: { downloaded?: boolean }) => void;
    /**
     * The server's record of a job: `gone` when it has none (it restarted, or
     * the job expired). Rejects when the server cannot be reached; ask again later.
     */
    look: (id: string) => Promise<UserJob | 'gone'>;
}

/** The file viewer, laid over the chat. */
export interface ChatFilePreviewProps {
    file?: Inode;
    fileUuid: string;
    filename: string;
    /** Open a video at this moment (milliseconds). */
    videoStartMs?: number;
    onClose: () => void;
    onPrev?: () => void;
    onNext?: () => void;
    hasPrev: boolean;
    hasNext: boolean;
}

/** A folder or a file chosen from the app's own storage; `path` is the answer. */
export interface ChatPathPickerProps {
    isOpen: boolean;
    onClose: () => void;
    /** What may be chosen: a folder, or a file (folders only open). */
    pick: 'folder' | 'file';
    icon?: ReactNode;
    title: ReactNode;
    submitLabel: ReactNode;
    onPick: (picked: { path: string }) => void;
}

/** The cards of the files an answer pointed at (`present_files`). */
export interface ChatPresentedFilesProps {
    items: PresentedFileItem[];
    /** Open `file` in the viewer, paging through `siblings`. */
    onOpenPreview: (file: PresentedFileItem, siblings: PresentedFileItem[]) => void;
    onOpenInExplorer: (file: PresentedFileItem) => void;
}

/** A score the chat kept, drawn and played read-only (the app's own score viewer). */
export interface ChatScoreViewerProps {
    filename: string;
    bytes: Uint8Array;
}

/** Something laid over the chat that the app's Back button closes. */
export interface ChatBackLayerProps {
    /** Back (or anything else that took the layer away) closed it: the chat drops what it shows. */
    onBack: () => void;
    /** `close` is for the user closing it by hand: it takes the layer away the way Back does. */
    children: (close: () => void) => ReactNode;
}

export interface ChatHost {
    user: ChatHostUser | null;
    /** Whether the app lets a turn run with full access (an administrator can take it away). */
    fullAccessEnabled: boolean;
    jobs: ChatHostJobs;
    FilePreview: ComponentType<ChatFilePreviewProps>;
    PathPicker: ComponentType<ChatPathPickerProps>;
    /** May load its code when first drawn: the chat holds it in a `Suspense`. */
    ScoreViewer: ComponentType<ChatScoreViewerProps>;
    PresentedFiles: ComponentType<ChatPresentedFilesProps>;
    /**
     * Keeps the thumbnails of the thread's file cards current while it is
     * mounted: one that is made after its card was drawn replaces the icon.
     * `inos` are the files whose thumbnail the server makes.
     */
    PresentedThumbnailSync: ComponentType<{ inos: ReadonlySet<number> }>;
    BackLayer: ComponentType<ChatBackLayerProps>;
    /** Show a file or a folder where the app lists its files. */
    openInExplorer: (file: PresentedFileItem) => void;
}

export const ChatHostContext = createContext<ChatHost | undefined>(undefined);

export const useChatHost = (): ChatHost => {
    const host = useContext(ChatHostContext);
    if (host === undefined) {
        throw new Error('useChatHost must be used within a ChatHostContext.Provider');
    }
    return host;
};
