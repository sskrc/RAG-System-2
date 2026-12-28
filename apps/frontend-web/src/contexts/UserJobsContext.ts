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

/**
 * A finished job whose files are only to be downloaded, and that this page
 * took in from the server's list: the page that started it may be gone (a
 * reload), and nobody has given the user the files
 * (feature-gaps-2026-12-28.md). A dub's files are the player's.
 */
export const awaitsDownload = (job: TrackedJob): boolean =>
    job.state === 'completed' && Boolean(job.adopted) && !job.save_to_storage && job.kind !== 'dubbing' && job.outputs.length > 0;

/** What a job started elsewhere (the chat) is known by before the server says more. */
export type JobSeed = Partial<UserJob> & { id: string; kind: JobKind };

/** What a page does with the jobs. One value for as long as the provider is mounted: reading it draws nothing again when a job goes on. */
export interface UserJobActions {
    /** Start a job and follow it; a refusal is the caller's to show. */
    start: (request: StartJobRequest) => Promise<UserJob>;
    /** Follow a job started elsewhere (the chat). `downloaded`: never download it here. */
    track: (seed: JobSeed, options?: { downloaded?: boolean }) => void;
    cancel: (id: string) => Promise<void>;
    /** Cancel every job still pending or running. */
    cancelAll: () => Promise<void>;
    /** Drop every finished job: completed, failed and cancelled. */
    clearCompleted: () => void;
    /** Drop only the completed jobs, so a failure stays on screen, and so does a job whose files are still to be downloaded (`awaitsDownload`). */
    clearSucceeded: () => void;
    /** Called when a job's output went into a folder. */
    onJobSaved: (callback: () => void) => () => void;
}

export const UserJobListContext = createContext<TrackedJob[] | undefined>(undefined);
export const UserJobActionsContext = createContext<UserJobActions | undefined>(undefined);

/** The actions alone, for what starts a job or listens for a saved one and does not draw how the jobs stand. */
export const useUserJobActions = (): UserJobActions => {
    const actions = useContext(UserJobActionsContext);
    if (!actions) {
        throw new Error('useUserJobActions must be used within a UserJobsProvider');
    }
    return actions;
};

/** The jobs and the actions: for what draws the jobs, since it is drawn again each time one goes on. */
export const useUserJobs = (): UserJobActions & { jobs: TrackedJob[] } => {
    const actions = useUserJobActions();
    const jobs = useContext(UserJobListContext);
    if (!jobs) {
        throw new Error('useUserJobs must be used within a UserJobsProvider');
    }
    return { jobs, ...actions };
};
