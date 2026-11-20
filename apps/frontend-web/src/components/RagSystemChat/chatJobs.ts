import type { ChatJob } from '../../chat/types/chatJobs.generated';
import type { JobSeed as ChatJobSeed } from '../../chat/chatHost';
import type { JobSeed } from '../../contexts/UserJobsContext';
import type { UserJob } from '../../services/UserJobService';

/**
 * RAG-System's jobs as the chat reads them, and back (`ChatHost.jobs`).
 *
 * The app's jobs are AI-Router's rows (`UserJob`: `save_to_storage`, an
 * output's `uuid`); the chat reads its own shape of a job (`ChatJob`:
 * `save_to_app`, an output's `id`, which it hands to `ChatTransport.fileUrl`).
 * The two differ in those two names only, and this is the one place that
 * says so (ai-assets-s2-rn12-2026-11-13.md).
 */
export const chatJobOf = ({ save_to_storage, outputs, ...rest }: UserJob): ChatJob => ({
    ...rest,
    save_to_app: save_to_storage,
    outputs: outputs.map(({ uuid, ...output }) => ({ ...output, id: uuid })),
});

/** A job the chat started, as the app's own list follows it. */
export const userJobSeedOf = ({ save_to_app, outputs, ...rest }: ChatJobSeed): JobSeed => ({
    ...rest,
    ...(save_to_app === undefined ? {} : { save_to_storage: save_to_app }),
    ...(outputs === undefined ? {} : { outputs: outputs.map(({ id, ...output }) => ({ ...output, uuid: id })) }),
});
