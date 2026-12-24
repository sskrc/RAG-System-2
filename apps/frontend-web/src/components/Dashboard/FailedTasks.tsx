import { useState } from 'react';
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
 */
const FailedTasks = ({ queue, newest, total }: { queue: string; newest: FailedTaskView[]; total: number }) => {
    const { t } = useTranslation();
    const [all, setAll] = useState<FailedTaskView[] | null>(null);
    const [state, setState] = useState<'idle' | 'reading' | 'failed'>('idle');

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

    if (total === 0) return null;
    const shown = all ?? newest.slice(0, SHOWN_CLOSED);
    return (
        <>
            {shown.map((task) => (
                <div key={task.id} className={styles.failedTask}>
                    <div title={queueTaskTarget(task.payload)} className={`ui-text-ellipsis ${styles.failedTaskTarget}`}>
                        {queueTaskTarget(task.payload)}
                    </div>
                    {task.last_error && (all
                        ? <div className={styles.failedTaskErrorWhole}>{task.last_error}</div>
                        : <div title={task.last_error} className={`ui-text-ellipsis ${styles.failedTaskError}`}>{task.last_error}</div>
                    )}
                </div>
            ))}
            {(all !== null || total > shown.length || shown.some((task) => task.last_error)) && (
                <button type="button" className={`ui-plain-button ${styles.failedMore}`} aria-expanded={all !== null} disabled={state === 'reading'} onClick={() => (all ? setAll(null) : void readAll())}>
                    {all ? t('dashboard.queueMonitor.failedFewer') : t('dashboard.queueMonitor.failedAll', { count: total })}
                </button>
            )}
            {all && total > all.length && <p className={styles.failedNote}>{t('dashboard.queueMonitor.failedNewest', { count: all.length })}</p>}
            {state === 'failed' && <p className={styles.failedNote} role="alert">{t('dashboard.queueMonitor.failedUnread')}</p>}
        </>
    );
};

export default FailedTasks;
