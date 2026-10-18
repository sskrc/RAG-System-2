import React, { useState } from 'react';
import { Activity, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { apiClient, apiUrl, routes } from '../../lib/api';
import styles from './FusePerformancePanel.module.css';

/// The mount's last measure, as /system/stats and /system/fuse-benchmark
/// give it (seconds since the epoch for `measured_at`).
export interface FuseMeasure {
    seq_read_mbps: number;
    seq_write_mbps: number;
    rand_read_iops: number;
    latency_us: number;
    measured_at: number;
}

interface PoolPerformance {
    performance?: { seq_read_mbps?: number; seq_write_mbps?: number } | null;
}

interface Props {
    pools: PoolPerformance[];
    measure: FuseMeasure | null;
    onMeasured: (measure: FuseMeasure) => void;
}

/// Writing 128 MB through the mount and reading it back takes seconds on a
/// disk and longer on a slow one.
const MEASURE_TIMEOUT_MS = 180_000;

/// The mount's (FUSE) speed beside the disks', measured when an admin asks:
/// the server no longer measures it at every start
/// (architecture-review-benchmark-2026-10-17.md).
const FusePerformancePanel: React.FC<Props> = ({ pools, measure, onMeasured }) => {
    const { t, i18n } = useTranslation();
    const [measuring, setMeasuring] = useState(false);
    const [failed, setFailed] = useState(false);

    const rawMaxRead = Math.max(0, ...pools.map(pool => pool.performance?.seq_read_mbps || 0));
    const rawMaxWrite = Math.max(0, ...pools.map(pool => pool.performance?.seq_write_mbps || 0));
    const overheadRead = measure && rawMaxRead > 0 ? (1 - measure.seq_read_mbps / rawMaxRead) * 100 : 0;
    const overheadWrite = measure && rawMaxWrite > 0 ? (1 - measure.seq_write_mbps / rawMaxWrite) * 100 : 0;

    const runMeasure = async () => {
        setMeasuring(true);
        setFailed(false);
        try {
            const resp = await apiClient.post(apiUrl(routes.systemFuseBenchmark), undefined, { timeout: MEASURE_TIMEOUT_MS });
            onMeasured(resp.data as FuseMeasure);
        } catch (err) {
            console.error('Failed to measure the mount:', err);
            setFailed(true);
        } finally {
            setMeasuring(false);
        }
    };

    return (
        <div className={styles.fusePerf}>
            <div className={styles.fuseTag}>
                <Activity size={12} />
                {t('dashboard.storagePool.fusePerformance')}
            </div>

            {measure ? (
                <>
                    <div className={styles.fuseGrid}>
                        <div>
                            <div className={styles.fuseLabel}>{t('dashboard.storagePool.seqRead')}</div>
                            <div className={styles.fuseValue}>
                                {measure.seq_read_mbps.toFixed(1)} <span className={styles.fuseUnit}>MiB/s</span>
                            </div>
                            <div className={styles.fuseOverhead}>
                                <Zap size={10} className={styles.fuseOverheadIcon} />
                                {t('dashboard.storagePool.fuseOverhead')}: {overheadRead.toFixed(1)}%
                            </div>
                        </div>
                        <div>
                            <div className={styles.fuseLabel}>{t('dashboard.storagePool.seqWrite')}</div>
                            <div className={styles.fuseValue}>
                                {measure.seq_write_mbps.toFixed(1)} <span className={styles.fuseUnit}>MiB/s</span>
                            </div>
                            <div className={styles.fuseOverhead}>
                                <Zap size={10} className={styles.fuseOverheadIcon} />
                                {t('dashboard.storagePool.fuseOverhead')}: {overheadWrite.toFixed(1)}%
                            </div>
                        </div>
                    </div>

                    <div className={styles.rawPerformance}>
                        <span>{t('dashboard.storagePool.rawPerformance')}</span>
                        <span className={styles.rawPerformanceValue}>{rawMaxRead.toFixed(1)} / {rawMaxWrite.toFixed(1)} MiB/s</span>
                    </div>
                </>
            ) : (
                <p className={styles.fuseNotMeasured}>{t('dashboard.storagePool.fuseNotMeasured')}</p>
            )}

            <div className={styles.fuseMeasureRow}>
                {measure && (
                    <span className={styles.fuseMeasuredAt}>
                        {t('dashboard.storagePool.fuseMeasuredAt', {
                            time: new Date(measure.measured_at * 1000).toLocaleString(i18n.language),
                        })}
                    </span>
                )}
                {failed && <span className={styles.fuseMeasureFailed}>{t('dashboard.storagePool.fuseMeasureFailed')}</span>}
                <button
                    type="button"
                    className="ui-pill-action"
                    onClick={() => void runMeasure()}
                    disabled={measuring}
                >
                    {measuring
                        ? t('dashboard.storagePool.fuseMeasuring')
                        : measure
                            ? t('dashboard.storagePool.fuseMeasureAgain')
                            : t('dashboard.storagePool.fuseMeasure')}
                </button>
            </div>
        </div>
    );
};

export default FusePerformancePanel;
