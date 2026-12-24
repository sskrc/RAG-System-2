import { createContext, useContext } from 'react';
import type { Inode } from '../types';

export interface UploadJob {
    id: string;
    name: string;
    progress: number;
    status: 'pending' | 'uploading' | 'completed' | 'error' | 'deleting' | 'cancelled';
    type: 'upload' | 'delete';
    error?: string;
    /** Every byte is sent; the server is putting the file in place. */
    saving?: boolean;
}

/** `skip` leaves this file out; `cancel` also leaves out the rest of the same drop. */
export type ConflictResolution = 'overwrite' | 'skip' | 'cancel';

export interface ConflictInfo {
    /** The job that asks. */
    id: string;
    name: string;
    /** How many files of the same drop still wait behind this one. */
    remaining: number;
    onResolve: (action: ConflictResolution) => void;
}

export interface DeletableItem {
    id: number;
    name: string;
}

/** Where an upload goes. */
export type UploadDestination =
    /** A folder of the user's own tree. */
    | { kind: 'folder'; ino: number }
    /**
     * A folder of a share the visitor may write to: the share's token and the
     * folder's uuid. A share takes files only, so a file's relative `path`
     * (a folder upload) is not sent.
     */
    | { kind: 'share'; token: string; folderUuid: string };

export interface FileWithOrWithoutPath {
    file: File;
    path?: string;
}

export interface FileUploadContextType {
    jobs: UploadJob[];
    handleUpload: (files: FileList | File[] | FileWithOrWithoutPath[], destination: UploadDestination, onComplete?: () => void, onFileComplete?: (jobId: string, uploadedFile?: Inode) => void) => Promise<void>;
    /**
     * Creates directory paths (`mkdir -p`) under `targetIno`.
     *
     * Folder uploads only carry directories that hold a file, because the
     * chain is built from each file's relative path. Empty directories have no
     * file to ride along with, so the explorer collects them separately and
     * sends the paths here. Resolves to the directories created directly under
     * `targetIno`, so the caller can reveal them.
     */
    createDirectories: (paths: string[], targetIno: number) => Promise<Inode[]>;
    /**
     * Deletes one item after another, each a job. Resolves to the items that
     * are still there: refused, or cancelled. `requestUrl` is where an item is
     * deleted when it is not the user's own inode (a share's file).
     */
    handleDelete: <T extends DeletableItem>(items: T[], requestUrl?: (item: T) => string) => Promise<T[]>;
    cancelJob: (id: string) => void;
    cancelAllJobs: () => void;
    /** Drop every finished job: completed, failed and cancelled. */
    clearCompleted: () => void;
    /** Drop only the completed jobs, so a failure stays on screen. */
    clearSucceeded: () => void;
    /** The question to ask now; answering it brings the next. */
    conflictInfo: ConflictInfo | null;
}

export const FileUploadContext = createContext<FileUploadContextType | undefined>(undefined);

export const useFileUploadGlobal = () => {
    const context = useContext(FileUploadContext);
    if (!context) {
        throw new Error('useFileUploadGlobal must be used within a FileUploadProvider');
    }
    return context;
};
