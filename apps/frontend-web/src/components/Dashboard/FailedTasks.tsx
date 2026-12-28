import { useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../lib/api';
import type { FailedTaskView } from '../../types/api.generated';
import { queueTaskTarget } from './queueTaskTarget';
import styles from './FailedTasks.module.css';

const SHOWN_CLOSED = 3;

/**
 * A queue's failed tasks: the newest few, and all of them on a press.
 *
 * The status carries only the newest of all queues, so a queue's own list is
 * read when it is opened. `total` is the queue's count.
 *
 * One, or all of them, can be run again as they were queued
 * (feature-gaps-2026-12-28.md 56).
 */
const FailedTasks = ({ queue, newest, total }: { queue: string; newest: FailedTaskView[]; total: number }) => {
    const { t } = useTranslation();
    const [all, setAll] = useState<FailedTaskView[] | null>(null);
    const [state, setState] = useState<'idle' | 'reading' | 'failed'>('idle');
    const [retry, setRetry] = useState<'idle' | 'sending' | 'failed' | { retried: number }>('idle');

    const readAll = async () => {
        setState('reading');
        try {
            const resp = await apiClient.get<FailedTaskView[]>(apiUrl(routes.tasksFailed, { query: { queue } }));
            setAll(resp.data);
            setState('idle');
        } catch (error) {
            console.error('Failed to read the failed tasks:', error);
            setState('failed');
        }
    };

    const runAgain = async (which: { queue: string } | { id: string }) => {
        setRetry('sending');
        try {
            const resp = await apiClient.post<{ retried: number }>(apiUrl(routes.tasksFailedRetry), which);
            setRetry({ retried: resp.data.retried });
        } catch (error) {
            console.error('Failed to queue the failed tasks again:', error);
            setRetry('failed');
            return;
        }
        // The newest ones come with the next status; the whole list is this one's to read.
        if (all) await readAll();
    };

    if (total === 0) return null;
    const shown = all ?? newest.slice(0, SHOWN_CLOSED);
    return (
        <>
            {shown.map((task) => (
                <div key={task.id} className={styles.failedTask}>
                    <div className={styles.failedTaskText}>
                        <div title={queueTaskTarget(task.payload)} className={`ui-text-ellipsis ${styles.failedTaskTarget}`}>
                            {queueTaskTarget(task.payload)}
                        </div>
                        {task.last_error && (all
                            ? <div className={styles.failedTaskErrorWhole}>{task.last_error}</div>
                            : <div title={task.last_error} className={`ui-text-ellipsis ${styles.failedTaskError}`}>{task.last_error}</div>
                        )}
                    </div>
                    <button
                        type="button"
                        className={`ui-icon-button ${styles.retryOne}`}
                        aria-label={t('dashboard.queueMonitor.retryOne', { name: queueTaskTarget(task.payload) })}
                        title={t('dashboard.queueMonitor.retry')}
                        disabled={retry === 'sending'}
                        onClick={() => void runAgain({ id: task.id })}
                    >
                        <RotateCw size={14} />
                    </button>
                </div>
            ))}
            <button type="button" className={`ui-plain-button ${styles.failedMore}`} disabled={retry === 'sending'} onClick={() => void runAgain({ queue })}>
                {t('dashboard.queueMonitor.retryAll')}
            </button>
            {(all !== null || total > shown.length || shown.some((task) => task.last_error)) && (
                <button type="button" className={`ui-plain-button ${styles.failedMore}`} aria-expanded={all !== null} disabled={state === 'reading'} onClick={() => (all ? setAll(null) : void readAll())}>
                    {all ? t('dashboard.queueMonitor.failedFewer') : t('dashboard.queueMonitor.failedAll', { count: total })}
                </button>
            )}
            {all && total > all.length && <p className={styles.failedNote}>{t('dashboard.queueMonitor.failedNewest', { count: all.length })}</p>}
            {typeof retry === 'object' && (
                <p className={styles.failedNote} role="status">
                    {retry.retried > 0 ? t('dashboard.queueMonitor.retried', { count: retry.retried }) : t('dashboard.queueMonitor.retriedNone')}
                </p>
            )}
            {retry === 'failed' && <p className={`${styles.failedNote} ${styles.retryFailed}`} role="alert">{t('dashboard.queueMonitor.retryFailed')}</p>}
            {state === 'failed' && <p className={styles.failedNote} role="alert">{t('dashboard.queueMonitor.failedUnread')}</p>}
        </>
    );
};

export default FailedTasks;
