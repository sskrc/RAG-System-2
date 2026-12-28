import React, { useState, useEffect, useEffectEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Check, ChevronDown, ChevronUp, FileCode, FileVideo, AlertCircle, AlertTriangle, X, Trash2, Download, Sparkles, AudioLines, Eraser } from 'lucide-react';
import { MAX_ROWS, shownRows, type JobRow } from './jobRows';
import { useTranslation } from 'react-i18next';
import { copyTextToClipboard } from '../utils/clipboard';
import styles from './JobMonitoringWidget.module.css';

interface JobMonitoringWidgetProps {
    rows: JobRow[];
    /** Drop the finished rows: all of them, or only the successes nothing is left to do about (`keepFailures`). */
    clearFinished: (keepFailures: boolean) => void;
    cancelAll: () => void;
}

/**
 * The transfers and jobs of the page, in the corner. The rows come from
 * whoever owns them: the signed-in app's uploads and jobs (`AppJobMonitor`),
 * a share's uploads (`UploadJobMonitor`).
 */
const JobMonitoringWidget: React.FC<JobMonitoringWidgetProps> = ({ rows: allJobs, clearFinished: clearRows, cancelAll }) => {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);

    const activeJobs = allJobs.filter(j => j.outcome === 'active');
    const activeCount = activeJobs.length;
    const totalCount = allJobs.length;
    // A failed upload is the one thing here the user must not miss: the list
    // still shows the old file, so "all complete" read as "it worked" (PA-196).
    const failedCount = allJobs.filter(j => j.outcome === 'failed').length;

    // Files nobody has downloaded yet: said on the closed widget too, whose rows are not seen.
    const downloadCount = allJobs.filter(j => j.downloads).length;
    const keepsRows = failedCount > 0 || downloadCount > 0;

    // Once nothing is running, tidy up after 3 s: everything when all went
    // well, only the successes when something failed or has files to download
    // — those stay until the user clears them.
    const clearFinished = useEffectEvent((keepFailures: boolean) => clearRows(keepFailures));

    useEffect(() => {
        if (totalCount > 0 && activeCount === 0) {
            const timer = setTimeout(() => clearFinished(keepsRows), 3000);
            return () => clearTimeout(timer);
        }
    }, [totalCount, activeCount, keepsRows]);

    if (totalCount === 0) return null;

    // Average progress
    const totalProgress = activeJobs.reduce((acc, j) => acc + j.progress, 0);
    const avgProgress = activeCount > 0 ? totalProgress / activeCount : (totalCount > 0 ? 100 : 0);

    const handleClearAll = (e: React.MouseEvent) => {
        e.stopPropagation();
        clearRows(false);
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
                    ) : downloadCount > 0 ? (
                        <Download size={16} color="var(--accent-primary)" />
                    ) : (
                        <Check size={16} color="var(--success)" />
                    )}
                    <span className={styles.summaryText}>
                        <span className={`${styles.summaryTitle} ${(activeCount === 0 && failedCount > 0) ? styles.summaryTitleFailed : styles.summaryTitleNormal}`}>
                            {activeCount > 0
                                ? t('jobs.processingCount', { count: activeCount })
                                : failedCount > 0
                                    ? t('jobs.failedCount', { count: failedCount })
                                    : downloadCount > 0
                                        ? t('jobs.downloadsReady', { count: downloadCount })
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
                            {shownRows(allJobs).map(job => {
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
                                                ) : job.type === 'background-removal' ? (
                                                    <Eraser size={12} color="var(--accent-secondary)" />
                                                ) : job.type === 'separation' || job.type === 'dubbing' ? (
                                                    <AudioLines size={12} color="var(--accent-primary)" />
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
                                            {job.downloads?.map((file) => (
                                                <a key={file.url} className={`job-monitor-btn-clear ${styles.download}`} href={file.url} download={file.name || 'download'} title={t('jobs.download', { name: file.name })}>
                                                    <Download size={12} aria-hidden="true" />
                                                    <span className="ui-text-ellipsis">{t('jobs.download', { name: file.name })}</span>
                                                </a>
                                            ))}
                                            {failureReason && (
                                                <details className={styles.failureReason}>
                                                    <summary className={`ui-text-ellipsis ${styles.failureSummary}`}>{failureReason}</summary>
                                                    <p className={styles.failureFile}>{job.name}</p>
                                                    <button
                                                        type="button"
                                                        className="job-monitor-btn-clear"
                                                        onClick={() => { void copyTextToClipboard(`${job.name}\n${failureReason}`); }}
                                                    >
                                                        {t('jobs.copyReason')}
                                                    </button>
                                                </details>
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
                            {totalCount > MAX_ROWS && (
                                <div className={styles.moreRows}>{t('jobs.moreRows', { count: totalCount - MAX_ROWS })}</div>
                            )}
                        </div>
                        <div className="job-monitor-footer">
                            <div className={styles.footerActions}>
                                {activeCount > 0 && (
                                    <button className={`job-monitor-btn-clear job-monitor-btn-clear--danger ${styles.footerAction}`} onClick={(e) => { e.stopPropagation(); cancelAll(); }}>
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
