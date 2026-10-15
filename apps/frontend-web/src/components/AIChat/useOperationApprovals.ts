import { apiClient, api, isApiError } from '../../lib/api';
import useEventCallback from '../../hooks/useEventCallback';
import type { SourceItem, ToolTraceItem } from './chatTypes';
import { mergePresentedFiles, mergeSources, presentedFilesFromUploaded } from './chatMessages';
import type { useChatJobs } from './useChatJobs';
import type { useChatThread } from './useChatThread';

/** An approval card's operation, as the server sent it. */
type PendingOperation = NonNullable<ToolTraceItem['pending_operation']>;
type Json = Record<string, unknown>;

const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? value as Json : {});
const str = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
/** The first of `values` that is a list, as objects; the execute answer puts each list on the result or its `operation_result`. */
const firstList = (...values: unknown[]): Json[] => {
    const list = values.find(Array.isArray) as unknown[] | undefined;
    return (list ?? []).filter((item): item is Json => Boolean(item) && typeof item === 'object');
};

/**
 * The approval cards' two buttons. Executing runs the operation on the
 * server, files the jobs it started with the transfer widget, settles the
 * card (and the files and sources on its message), and tells the model how
 * it went; rejecting settles the card and tells the model. The card settles
 * only while its conversation is still on screen (PA-195).
 */
export const useOperationApprovals = (
    thread: ReturnType<typeof useChatThread>,
    jobs: ReturnType<typeof useChatJobs>,
) => {
    const reject = useEventCallback((operation: PendingOperation) => {
        const origin = thread.operationOrigin();
        const operationId = String(operation.operation_id || '');
        thread.updateOperationCardIn(origin, operationId, (trace) => ({ ...trace, operation_status: 'rejected' }));
        void thread.sendFollowUp(origin, { operation_id: operationId, outcome: 'rejected' });
    });

    const execute = useEventCallback(async (operation: PendingOperation) => {
        // The click's view and card: the answer may come back minutes later,
        // with another conversation on screen (PA-195).
        const origin = thread.operationOrigin();
        const operationId = String(operation.operation_id || '');
        thread.updateOperationCardIn(origin, operationId, (trace) => ({
            ...trace,
            operation_status: 'executing',
            operation_error: undefined,
        }));

        try {
            const response = await apiClient.post<Json>(api.fs('ai/operations/execute'), { operation });
            const result = record(response.data);
            const meta = record(result.meta);
            const isObject = (value: unknown) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
            const operationResult = isObject(meta.operation_result)
                ? record(meta.operation_result)
                : isObject(result.operation_result) ? record(result.operation_result) : result;
            const resultJobs = firstList(result.jobs, operationResult.jobs);
            const resultUploaded = firstList(result.uploaded, operationResult.uploaded);
            const uploadedCount = typeof result.uploaded_count === 'number'
                ? result.uploaded_count
                : typeof operationResult.uploaded_count === 'number'
                    ? operationResult.uploaded_count
                    : (resultUploaded.length > 0 ? resultUploaded.length : undefined);
            const upscales = firstList(result.image_upscale_jobs, operationResult.image_upscale_jobs);
            // The transfer widget is the whole app's, not the conversation's:
            // the jobs are tracked whichever thread is on screen.
            if (resultJobs.length > 0) jobs.registerConversions(resultJobs);
            if (upscales.length > 0) jobs.registerImageUpscales(upscales);
            const upscale = upscales[0];
            const uploadedFiles = presentedFilesFromUploaded(resultUploaded);
            const sources = (Array.isArray(result.sources) ? result.sources : []) as SourceItem[];
            thread.updateOperationCardIn(
                origin,
                operationId,
                (trace) => ({
                    ...trace,
                    ...(upscale ? {
                        job_id: String(upscale.job_id || upscale.id || '') || trace.job_id,
                        model_id: str(upscale.model_id) || trace.model_id,
                        scale: typeof upscale.scale === 'number' ? upscale.scale : trace.scale,
                        output_filename: str(upscale.output_filename) || trace.output_filename,
                        save_to_storage: typeof upscale.save_to_storage === 'boolean' ? upscale.save_to_storage : trace.save_to_storage,
                        status_url: str(upscale.status_url) || trace.status_url,
                        download_url: str(upscale.download_url) || trace.download_url,
                    } : {}),
                    operation_status: 'executed',
                    operation_result: operationResult,
                    operation_summary: typeof result.context === 'string' ? result.context : undefined,
                    pending_operation: undefined,
                    jobs: resultJobs.length > 0 ? resultJobs : trace.jobs,
                    uploaded: resultUploaded.length > 0 ? resultUploaded : trace.uploaded,
                    uploaded_count: uploadedCount,
                }),
                (message) => ({
                    ...message,
                    presentedFiles: uploadedFiles.length > 0 ? mergePresentedFiles(message.presentedFiles, uploadedFiles) : message.presentedFiles,
                    sources: sources.length > 0 ? mergeSources(message.sources, sources) : message.sources,
                }),
            );
            void thread.sendFollowUp(origin, { operation_id: operationId, outcome: 'approved' });
        } catch (err) {
            const detail = isApiError(err) || err instanceof Error ? err.message : String(err);
            thread.updateOperationCardIn(origin, operationId, (trace) => ({
                ...trace,
                operation_status: 'error',
                operation_error: detail,
            }));
            void thread.sendFollowUp(origin, { operation_id: operationId, outcome: 'error' });
        }
    });

    return { execute, reject };
};
