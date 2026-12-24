import React from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import { useUserJobs } from '../contexts/UserJobsContext';
import { userJobOutcome } from '../contexts/jobOutcome';
import JobMonitoringWidget from './JobMonitoringWidget';
import { uploadJobRows, userJobStageText, type JobRow } from './jobRows';

/**
 * The signed-in app's widget: the uploads and deletes, and the jobs a user
 * waits for (conversions, upscales), in one list of the same rows.
 */
const AppJobMonitor: React.FC = () => {
    const uploads = useFileUploadGlobal();
    const userJobs = useUserJobs();
    const { t } = useTranslation();
    const rows: JobRow[] = [
        ...uploadJobRows(uploads.jobs, uploads.cancelJob, t),
        ...userJobs.jobs.map(j => ({
            id: j.id,
            type: j.kind,
            // A dub has a file for each minute: it is named by its film.
            name: j.kind === 'dubbing' ? j.source_name || '' : j.outputs.map((output) => output.name).join(', ') || j.source_name || '',
            progress: j.progress,
            outcome: userJobOutcome(j.state),
            detail: userJobStageText(j.stage, t),
            error: j.error ?? undefined,
            cancel: () => { void userJobs.cancel(j.id); },
        })),
    ];
    return (
        <JobMonitoringWidget
            rows={rows}
            clearFinished={(keepFailures) => {
                if (keepFailures) {
                    uploads.clearSucceeded();
                    userJobs.clearSucceeded();
                } else {
                    uploads.clearCompleted();
                    userJobs.clearCompleted();
                }
            }}
            cancelAll={() => {
                uploads.cancelAllJobs();
                void userJobs.cancelAll();
            }}
        />
    );
};

export default AppJobMonitor;
