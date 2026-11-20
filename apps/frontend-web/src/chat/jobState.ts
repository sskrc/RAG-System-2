import type { ChatJobState } from './types/chatJobs.generated';

/** Whether a job is still going: waiting its turn or running. A job that has ended (done, failed, canceled) is not. */
export const isActiveState = (state: ChatJobState): boolean => state === 'pending' || state === 'running';
