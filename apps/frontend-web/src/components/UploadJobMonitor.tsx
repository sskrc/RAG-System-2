import React from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import JobMonitoringWidget from './JobMonitoringWidget';
import { uploadJobRows } from './jobRows';

/** A share's uploads: its page has no jobs of a user (shared-upload-chunks-2026-10-18.md). */
const UploadJobMonitor: React.FC = () => {
    const { t } = useTranslation();
    const { jobs, clearCompleted, clearSucceeded, cancelJob, cancelAllJobs } = useFileUploadGlobal();
    if (jobs.length === 0) return null;
    return (
        <JobMonitoringWidget
            rows={uploadJobRows(jobs, cancelJob, t)}
            clearFinished={(keepFailures) => (keepFailures ? clearSucceeded() : clearCompleted())}
            cancelAll={cancelAllJobs}
        />
    );
};

export default UploadJobMonitor;
