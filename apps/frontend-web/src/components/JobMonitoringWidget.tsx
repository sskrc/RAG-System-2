import React, { useState, useEffect, useEffectEvent } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Loader2, Check, ChevronDown, ChevronUp, FileCode, FileVideo, AlertCircle, AlertTriangle, X, Trash2, Sparkles } from 'lucide-react';
import { useFileUploadGlobal } from '../contexts/FileUploadContext';
import { useConversion } from '../contexts/ConversionContext';
import { useImageUpscale } from '../contexts/ImageUpscaleContext';
import { serverJobOutcome, uploadJobOutcome } from '../contexts/jobOutcome';
import { getErrorMessage, getStatusString } from '../services/ConversionService';
import { useTranslation } from 'react-i18next';

const JobMonitoringWidget: React.FC = () => {
    const { t } = useTranslation();
    const { jobs: fsJobs, clearCompleted: clearFsJobs, clearSucceeded: clearFsSucceeded, cancelJob: cancelFsJob, cancelAllJobs: cancelAllFsJobs } = useFileUploadGlobal();
    const { jobs: conversionJobs, clearCompleted: clearConversions, clearSucceeded: clearConversionsSucceeded, cancelJob, cancelAllJobs: cancelAllConversions } = useConversion();
    const { jobs: imageUpscaleJobs, clearCompleted: clearImageUpscaleJobs, clearSucceeded: clearImageUpscaleSucceeded, cancelJob: cancelImageUpscaleJob, cancelAllJobs: cancelAllImageUpscaleJobs } = useImageUpscale();
    const [expanded, setExpanded] = useState(false);

    const activeFsJobs = fsJobs.filter(j => j.status === 'uploading' || j.status === 'pending' || j.status === 'deleting');
    const activeConversions = conversionJobs.filter(j => {
        const s = getStatusString(j.status);
        return s === 'Pending' || s === 'Running';
    });
    const activeImageUpscales = imageUpscaleJobs.filter(j => {
        const s = getStatusString(j.status);
        return s === 'Pending' || s === 'Running';
    });

    const allJobs = [
        ...fsJobs.map(j => ({ ...j, type: j.type || 'upload' })),
        ...conversionJobs.map(j => ({ ...j, type: 'conversion' as const, name: j.output_filename || j.source.replace('uuid:', '').substring(0, 8) })),
        ...imageUpscaleJobs.map(j => ({
            ...j,
            type: 'upscale' as const,
            name: j.output_filename || j.source_label || j.source.replace('uuid:', '').substring(0, 8),
        }))
    ];

    const activeCount = activeFsJobs.length + activeConversions.length + activeImageUpscales.length;
    const totalCount = allJobs.length;
    // A failed upload is the one thing here the user must not miss: the list
    // still shows the old file, so "all complete" read as "it worked" (PA-196).
    const failedCount = fsJobs.filter(j => uploadJobOutcome(j.status) === 'failed').length
        + conversionJobs.filter(j => serverJobOutcome(j.status) === 'failed').length
        + imageUpscaleJobs.filter(j => serverJobOutcome(j.status) === 'failed').length;

    // Once nothing is running, tidy up after 3 s: everything when all went
    // well, only the successes when something failed — the failures stay
    // until the user clears them.
    const clearFinished = useEffectEvent((keepFailures: boolean) => {
        if (keepFailures) {
            clearFsSucceeded();
            clearConversionsSucceeded();
            clearImageUpscaleSucceeded();
        } else {
            clearFsJobs();
            clearConversions();
            clearImageUpscaleJobs();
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
    const activeJobs = [...activeFsJobs, ...activeConversions, ...activeImageUpscales];
    const totalProgress = activeJobs.reduce((acc, j) => acc + j.progress, 0);
    const avgProgress = activeCount > 0 ? totalProgress / activeCount : (totalCount > 0 ? 100 : 0);

    const handleClearAll = (e: React.MouseEvent) => {
        e.stopPropagation();
        clearFsJobs();
        clearConversions();
        clearImageUpscaleJobs();
    };

    return (
        <motion.div
            initial={{ y: 100, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 100, opacity: 0 }}
            className={failedCount > 0 ? 'job-monitor-widget job-monitor-widget--failed' : 'job-monitor-widget'}
            style={{ width: expanded ? '320px' : '240px' }}
        >
            <div className="job-monitor-header" onClick={() => setExpanded(!expanded)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                    {activeCount > 0 ? (
                        <Loader2 size={16} className="animate-spin" color="var(--accent-primary)" />
                    ) : failedCount > 0 ? (
                        <AlertTriangle size={16} color="var(--warning)" />
                    ) : (
                        <Check size={16} color="var(--success)" />
                    )}
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                        <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', color: activeCount === 0 && failedCount > 0 ? 'var(--warning)' : 'var(--text-primary)' }}>
                            {activeCount > 0
                                ? t('jobs.processingCount', { count: activeCount, defaultValue: `Processing ${activeCount} tasks...` })
                                : failedCount > 0
                                    ? t('jobs.failedCount', { count: failedCount })
                                    : t('jobs.allComplete', { defaultValue: 'All Tasks Complete' })}
                        </span>
                        {activeCount > 0 && failedCount > 0 && (
                            <span style={{ fontSize: 'var(--text-2)', color: 'var(--warning)' }}>
                                {t('jobs.failedCount', { count: failedCount })}
                            </span>
                        )}
                        {activeCount > 0 && (
                            <div className="job-monitor-progress-container">
                                <div className="job-monitor-progress-bar" style={{ width: `${avgProgress}%` }} />
                            </div>
                        )}
                    </div>
                </div>
                {expanded ? <ChevronDown size={16} color="var(--text-secondary)" /> : <ChevronUp size={16} color="var(--text-secondary)" />}
            </div>

            <AnimatePresence>
                {expanded && (
                    <motion.div
                        initial={{ height: 0 }}
                        animate={{ height: 'auto' }}
                        exit={{ height: 0 }}
                        style={{ overflow: 'hidden' }}
                    >
                        <div className="job-monitor-list ui-list-scroll">
                            {allJobs.map(job => {
                                const isUpload = job.type === 'upload';
                                const status = isUpload ? job.status : getStatusString(job.status);
                                const statusLower = status.toLowerCase();
                                const isError = statusLower === 'error' || statusLower === 'failed';
                                const isDone = statusLower === 'completed';
                                const isCancelled = statusLower === 'cancelled';
                                const upscaleDetail = job.type === 'upscale'
                                    ? [
                                        (job as any).stage,
                                        (job as any).stage_detail,
                                        typeof (job as any).tile_index === 'number' && typeof (job as any).tile_total === 'number'
                                            ? `tile ${(job as any).tile_index}/${(job as any).tile_total}`
                                            : null,
                                    ].filter(Boolean).join(' · ')
                                    : '';
                                const failureReason = isError
                                    ? (isUpload || job.type === 'delete' ? (job as { error?: string }).error : getErrorMessage(job.status))
                                    : undefined;

                                return (
                                    <div key={job.id} className="job-monitor-item ui-list-row">
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', overflow: 'hidden', flex: 1, minWidth: 0 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', overflow: 'hidden' }}>
                                                {job.type === 'upload' ? (
                                                    <FileCode size={12} color="var(--text-secondary)" />
                                                ) : job.type === 'delete' ? (
                                                    <Trash2 size={12} color="var(--danger)" />
                                                ) : job.type === 'upscale' ? (
                                                    <Sparkles size={12} color="var(--accent-secondary)" />
                                                ) : (
                                                    <FileVideo size={12} color="var(--accent-primary)" />
                                                )}
                                                <span className="ui-text-ellipsis" style={{ color: isCancelled ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                                                    {job.name}
                                                </span>
                                            </div>
                                            {job.type === 'upscale' && upscaleDetail && (
                                                <div className="ui-text-ellipsis" style={{
                                                    paddingLeft: 'var(--space-7)',
                                                    color: 'var(--text-secondary)',
                                                    fontSize: 'var(--text-2)',
                                                    lineHeight: 'var(--leading-tight)',
}}>
                                                    {upscaleDetail}
                                                </div>
                                            )}
                                            {failureReason && (
                                                <div className="ui-text-ellipsis" title={failureReason} style={{
                                                    paddingLeft: 'var(--space-7)',
                                                    color: 'var(--danger)',
                                                    fontSize: 'var(--text-2)',
                                                    lineHeight: 'var(--leading-tight)',
                                                }}>
                                                    {failureReason}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginLeft: 'var(--space-5)' }}>
                                            {isError ? (
                                                <AlertCircle size={14} color="var(--danger)" />
                                            ) : isDone ? (
                                                <Check size={14} color="var(--success)" />
                                            ) : isCancelled ? (
                                                <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>{t('jobs.cancelled')}</span>
                                            ) : (
                                                <span style={{ color: 'var(--text-secondary)', minWidth: '30px', textAlign: 'right' }}>
                                                    {Math.round(job.progress)}%
                                                </span>
                                            )}
                                            {!isDone && !isError && !isCancelled && (
                                                <button
                                                    onClick={() => job.type === 'conversion'
                                                        ? cancelJob((job as any).id)
                                                        : job.type === 'upscale'
                                                            ? cancelImageUpscaleJob(job.id)
                                                            : cancelFsJob(job.id)}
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
                            <div style={{ display: 'flex', gap: 'var(--space-4)', width: '100%' }}>
                                {activeCount > 0 && (
                                    <button className="job-monitor-btn-clear job-monitor-btn-clear--danger" onClick={(e) => { e.stopPropagation(); cancelAllFsJobs(); void cancelAllConversions(); void cancelAllImageUpscaleJobs(); }} style={{ flex: 1 }}>
                                        {t('jobs.cancelAll', { defaultValue: 'Cancel All' })}
                                    </button>
                                )}
                                <button className="job-monitor-btn-clear" onClick={handleClearAll} style={{ flex: 1 }}>
                                    {t('jobs.clearAll', { defaultValue: 'Clear All' })}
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
