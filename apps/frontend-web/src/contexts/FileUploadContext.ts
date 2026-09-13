import { createContext, useContext } from 'react';
import type { Inode } from '../types';

export interface UploadJob {
    id: string;
    name: string;
    progress: number;
    status: 'pending' | 'uploading' | 'completed' | 'error' | 'deleting' | 'cancelled';
    type: 'upload' | 'delete';
    error?: string;
    abortController?: AbortController;
}

export interface ConflictInfo {
    name: string;
    onResolve: (action: 'overwrite' | 'skip' | 'cancel') => void;
}

export interface FileWithOrWithoutPath {
    file: File;
    path?: string;
}

export interface FileUploadContextType {
    jobs: UploadJob[];
    handleUpload: (files: FileList | File[] | FileWithOrWithoutPath[], targetIno: number, onComplete?: () => void, onFileComplete?: (jobId: string, uploadedFile?: Inode) => void) => Promise<void>;
    handleDelete: (items: any[], onComplete?: () => void) => Promise<void>;
    cancelJob: (id: string) => void;
    cancelAllJobs: () => void;
    clearCompleted: () => void;
    conflictInfo: ConflictInfo | null;
    setConflictInfo: (info: ConflictInfo | null) => void;
}

export const FileUploadContext = createContext<FileUploadContextType | undefined>(undefined);

export const useFileUploadGlobal = () => {
    const context = useContext(FileUploadContext);
    if (!context) {
        throw new Error('useFileUploadGlobal must be used within a FileUploadProvider');
    }
    return context;
};
