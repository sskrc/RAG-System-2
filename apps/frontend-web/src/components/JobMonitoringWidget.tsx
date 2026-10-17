import React, { useState, useEffect, useEffectEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Check, ChevronDown, ChevronUp, FileCode, FileVideo, AlertCircle, AlertTriangle, X, Trash2, Sparkles } from 'lucide-react';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import { useUserJobs } from '../contexts/UserJobsContext';
import { uploadJobOutcome, userJobOutcome } from '../contexts/jobOutcome';
import { isActiveState } from '../services/UserJobService';
import { useTranslation } from 'react-i18next';
import styles from './JobMonitoringWidget.module.css';

const JobMonitoringWidget: React.FC = () => {
    const { t } = useTranslation();
    const { jobs: fsJobs, clearCompleted: clearFsJobs, clearSucceeded: clearFsSucceeded, cancelJob: cancelFsJob, cancelAllJobs: cancelAllFsJobs } = useFileUploadGlobal();
    const { jobs: userJobs, clearCompleted: clearUserJobs, clearSucceeded: clearUserJobsSucceeded, cancel: cancelUserJob, cancelAll: cancelAllUserJobs } = useUserJobs();
    const [expanded, setExpanded] = useState(false);

    const activeFsJobs = fsJobs.filter(j => j.status === 'uploading' || j.status === 'pending' || j.status === 'deleting');
    const activeUserJobs = userJobs.filter(j => isActiveState(j.state));

    // One row shape for both lists: the uploads' and deletes' own states,
    // and the jobs' server state.
    const allJobs = [
        ...fsJobs.map(j => ({
            id: j.id,
            type: j.type || 'upload',
            name: j.name,
            progress: j.progress,
            outcome: uploadJobOutcome(j.status),
            detail: undefined as string | undefined,
            error: j.error,
            cancel: () => cancelFsJob(j.id),
        })),
        ...userJobs.map(j => ({
            id: j.id,
            type: j.kind,
            name: j.output_name || j.source_name,
            progress: j.progress,
            outcome: userJobOutcome(j.state),
            detail: j.stage ?? undefined,
            error: j.error ?? undefined,
            cancel: () => { void cancelUserJob(j.id); },
        })),
    ];

    const activeCount = activeFsJobs.length + activeUserJobs.length;
    const totalCount = allJobs.length;
    // A failed upload is the one thing here the user must not miss: the list
    // still shows the old file, so "all complete" read as "it worked" (PA-196).
    const failedCount = allJobs.filter(j => j.outcome === 'failed').length;

    // Once nothing is running, tidy up after 3 s: everything when all went
    // well, only the successes when something failed — the failures stay
    // until the user clears them.
    const clearFinished = useEffectEvent((keepFailures: boolean) => {
        if (keepFailures) {
            clearFsSucceeded();
            clearUserJobsSucceeded();
        } else {
            clearFsJobs();
            clearUserJobs();
        }
    });

    useEffect(() => {
        if (totalCount > 0 && activeCount === 0) {
            const timer = setTimeout(() => clearFinished(failedCount > 0), 3000);
            return () => clearTimeout(timer);
        }
    }, [totalCount, activeCount, failedCount]);

    if (totalCount === 0) return null;

    // Average progress
    const activeJobs = [...activeFsJobs, ...activeUserJobs];
    const totalProgress = activeJobs.reduce((acc, j) => acc + j.progress, 0);
    const avgProgress = activeCount > 0 ? totalProgress / activeCount : (totalCount > 0 ? 100 : 0);

    const handleClearAll = (e: React.MouseEvent) => {
        e.stopPropagation();
        clearFsJobs();
        clearUserJobs();
    };

    return (
        <motion.div
            initial={{ y: 100, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 100, opacity: 0 }}
            className={`${failedCount > 0 ? 'job-monitor-widget job-monitor-widget--failed' : 'job-monitor-widget'} ${expanded ? styles.widgetExpanded : styles.widgetCollapsed}`}
        >
            <button
                type="button"
                className="ui-plain-button job-monitor-header"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
            >
                <span className={styles.summary}>
                    {activeCount > 0 ? (
                        <Loader2 size={16} className="animate-spin" color="var(--accent-primary)" />
                    ) : failedCount > 0 ? (
                        <AlertTriangle size={16} color="var(--warning)" />
                    ) : (
                        <Check size={16} color="var(--success)" />
                    )}
                    <span className={styles.summaryText}>
                        <span className={`${styles.summaryTitle} ${(activeCount === 0 && failedCount > 0) ? styles.summaryTitleFailed : styles.summaryTitleNormal}`}>
                            {activeCount > 0
                                ? t('jobs.processingCount', { count: activeCount })
                                : failedCount > 0
                                    ? t('jobs.failedCount', { count: failedCount })
                                    : t('jobs.allComplete')}
                        </span>
                        {activeCount > 0 && failedCount > 0 && (
                            <span className={styles.summaryFailed}>
                                {t('jobs.failedCount', { count: failedCount })}
                            </span>
                        )}
                        {activeCount > 0 && (
                            <span className="job-monitor-progress-container">
                                <span className="job-monitor-progress-bar" style={{ width: `${avgProgress}%` }} />
                            </span>
                        )}
                    </span>
                </span>
                {expanded ? <ChevronDown size={16} color="var(--text-secondary)" /> : <ChevronUp size={16} color="var(--text-secondary)" />}
            </button>

            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ height: 0 }}
                        animate={{ height: 'auto' }}
                        exit={{ height: 0 }}
                        className={styles.expandedPanel}
                    >
                        <div className="job-monitor-list ui-list-scroll">
                            {allJobs.map(job => {
                                const isError = job.outcome === 'failed';
                                const isDone = job.outcome === 'completed';
                                const isCancelled = job.outcome === 'cancelled';
                                const failureReason = isError ? job.error : undefined;

                                return (
                                    <div key={job.id} className="job-monitor-item ui-list-row">
                                        <div className={styles.jobInfo}>
                                            <div className={styles.jobNameRow}>
                                                {job.type === 'upload' ? (
                                                    <FileCode size={12} color="var(--text-secondary)" />
                                                ) : job.type === 'delete' ? (
                                                    <Trash2 size={12} color="var(--danger)" />
                                                ) : job.type === 'upscale' ? (
                                                    <Sparkles size={12} color="var(--accent-secondary)" />
                                                ) : (
                                                    <FileVideo size={12} color="var(--accent-primary)" />
                                                )}
                                                <span className={`ui-text-ellipsis ${isCancelled ? styles.jobNameCancelled : styles.jobNameActive}`}>
                                                    {job.name}
                                                </span>
                                            </div>
                                            {job.detail && !isDone && !isError && !isCancelled && (
                                                <div className={`ui-text-ellipsis ${styles.upscaleDetail}`}>
                                                    {job.detail}
                                                </div>
                                            )}
                                            {failureReason && (
                                                <div className={`ui-text-ellipsis ${styles.failureReason}`} title={failureReason}>
                                                    {failureReason}
                                                </div>
                                            )}
                                        </div>
                                        <div className={styles.jobStatus}>
                                            {isError ? (
                                                <AlertCircle size={14} color="var(--danger)" />
                                            ) : isDone ? (
                                                <Check size={14} color="var(--success)" />
                                            ) : isCancelled ? (
                                                <span className={styles.cancelledLabel}>{t('jobs.cancelled')}</span>
                                            ) : (
                                                <span className={styles.progressPercent}>
                                                    {Math.round(job.progress)}%
                                                </span>
                                            )}
                                            {!isDone && !isError && !isCancelled && (
                                                <button
                                                    onClick={job.cancel}
                                                    className="job-monitor-btn-cancel"
                                                    title={t('jobs.cancel')}
                                                >
                                                    <X size={12} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                        <div className="job-monitor-footer">
                            <div className={styles.footerActions}>
                                {activeCount > 0 && (
                                    <button className={`job-monitor-btn-clear job-monitor-btn-clear--danger ${styles.footerAction}`} onClick={(e) => { e.stopPropagation(); cancelAllFsJobs(); void cancelAllUserJobs(); }}>
                                        {t('jobs.cancelAll')}
                                    </button>
                                )}
                                <button className={`job-monitor-btn-clear ${styles.footerAction}`} onClick={handleClearAll}>
                                    {t('jobs.clearAll')}
                                </button>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.div>
    );
};

export default JobMonitoringWidget;
