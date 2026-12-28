import React from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import { useUserJobs } from '../contexts/UserJobsContext';
import JobMonitoringWidget from './JobMonitoringWidget';
import { uploadJobRows, userJobRows, type JobRow } from './jobRows';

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
        ...userJobRows(userJobs.jobs, (id) => { void userJobs.cancel(id); }, t),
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
