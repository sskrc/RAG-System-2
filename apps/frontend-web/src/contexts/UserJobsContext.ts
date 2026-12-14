import { createContext, useContext } from 'react';
import type { JobKind, StartJobRequest, UserJob } from '../services/UserJobService';

/** A job this page follows. */
export interface TrackedJob extends UserJob {
    /** Its automatic download has run, or must not (a job of a conversation opened again). */
    downloaded?: boolean;
    /**
     * Started on another screen, which downloads it: this one only shows it
     * (live-sync-tail-2026-12-15.md T3). The page that started it takes it
     * over when its own word comes after the news.
     */
    adopted?: boolean;
}

/** What a job started elsewhere (the chat) is known by before the server says more. */
export type JobSeed = Partial<UserJob> & { id: string; kind: JobKind };

export interface UserJobsContextType {
    jobs: TrackedJob[];
    /** Start a job and follow it; a refusal is the caller's to show. */
    start: (request: StartJobRequest) => Promise<UserJob>;
    /** Follow a job started elsewhere (the chat). `downloaded`: never download it here. */
    track: (seed: JobSeed, options?: { downloaded?: boolean }) => void;
    cancel: (id: string) => Promise<void>;
    /** Cancel every job still pending or running. */
    cancelAll: () => Promise<void>;
    /** Drop every finished job: completed, failed and cancelled. */
    clearCompleted: () => void;
    /** Drop only the completed jobs, so a failure stays on screen. */
    clearSucceeded: () => void;
    /** Called when a job's output went into a folder. */
    onJobSaved: (callback: () => void) => () => void;
}

export const UserJobsContext = createContext<UserJobsContextType | undefined>(undefined);

export const useUserJobs = () => {
    const context = useContext(UserJobsContext);
    if (!context) {
        throw new Error('useUserJobs must be used within a UserJobsProvider');
    }
    return context;
};
