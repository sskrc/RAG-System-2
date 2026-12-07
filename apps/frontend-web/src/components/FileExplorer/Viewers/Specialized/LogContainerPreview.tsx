import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dna, Radio } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { openByteSource } from './sciDoc/byteSource';
import { readMcap, type McapInfo } from './sciDoc/mcap';
import { readPod5, type Pod5Info } from './sciDoc/pod5';
import styles from './LogContainerPreview.module.css';

// MCAP (robotics logs) and POD5 (Oxford Nanopore reads), read by ranges: the footer and summary of an
// MCAP file, the footer and reads table of a POD5 file. Signal data and messages are not fetched.

interface LogContainerPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Loaded =
    | { key: string; kind: 'mcap'; info: McapInfo }
    | { key: string; kind: 'pod5'; info: Pod5Info }
    | { key: string; kind: 'error'; code: string; detail?: string };

const NS = 1_000_000_000n;
/** A nanosecond clock that reads as a date: after 1973 (1e17 ns), before 2200. */
const EPOCH_FLOOR = 100_000_000n * NS;

const when = (ns: bigint | null): string => {
    if (ns === null) return '';
    return ns >= EPOCH_FLOOR ? new Date(Number(ns / 1_000_000n)).toISOString() : `${ns / NS}.${String(ns % NS).padStart(9, '0')} s`;
};

const LogContainerPreview: React.FC<LogContainerPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const key = `${contentUrl}|${filename}`;
    const isPod5 = /\.pod5$/i.test(filename);
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        (async () => {
            try {
                const source = await openByteSource(contentUrl, controller.signal);
                const next: Loaded = isPod5 ? { key, kind: 'pod5', info: await readPod5(source) } : { key, kind: 'mcap', info: await readMcap(source) };
                if (!controller.signal.aborted) setLoaded(next);
            } catch (e) {
                if (controller.signal.aborted) return;
                const message = e instanceof Error ? e.message : String(e);
                setLoaded({ key, kind: 'error', code: message === 'format' || message === 'large' ? message : 'failed', detail: message });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, key, isPod5]);

    const current = loaded?.key === key ? loaded : null;
    if (!current) return <StatusPane tone="loading">{t('preview.sciDoc.reading')}</StatusPane>;
    if (current.kind === 'error') {
        return <StatusPane tone="error">{current.code === 'failed' ? t('preview.sciDoc.logs.failed', { detail: current.detail ?? '' }) : t(`preview.sciDoc.logs.${current.code}`)}</StatusPane>;
    }

    if (current.kind === 'pod5') {
        const { info } = current;
        return (
            <div className="vw-shell">
                <div className="vw-bar"><Dna size={16} /><span className="vw-bar-title">{filename}</span><span className="vw-bar-note">POD5</span></div>
                <div className={styles.scroll}>
                    <div className="vw-kv">
                        <span className="vw-kv-key">{t('preview.sciDoc.logs.reads')}</span><span className="vw-kv-value">{info.totalReads.toLocaleString()}</span>
                        <span className="vw-kv-key">{t('preview.sciDoc.logs.software')}</span><span className="vw-kv-value">{info.software}</span>
                        <span className="vw-kv-key">{t('preview.sciDoc.logs.version')}</span><span className="vw-kv-value">{info.version}</span>
                    </div>
                    <div className={styles.tableWrap}>
                        <table className="vw-table vw-table--numeric vw-table--grid">
                            <thead><tr>{info.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                            <tbody>{info.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={j === 0 ? styles.mono : undefined}>{c}</td>)}</tr>)}</tbody>
                        </table>
                    </div>
                    {info.totalReads > info.rows.length && <div className="vw-note">{t('preview.sciDoc.logs.firstReads', { n: info.rows.length, total: info.totalReads.toLocaleString() })}</div>}
                </div>
            </div>
        );
    }

    const { info } = current;
    const seconds = info.start !== null && info.end !== null ? Number(info.end - info.start) / 1e9 : null;
    return (
        <div className="vw-shell">
            <div className="vw-bar"><Radio size={16} /><span className="vw-bar-title">{filename}</span><span className="vw-bar-note">MCAP</span></div>
            <div className={styles.scroll}>
                <div className="vw-kv">
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.profile')}</span><span className="vw-kv-value">{info.profile || '–'}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.library')}</span><span className="vw-kv-value">{info.library || '–'}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.messages')}</span><span className="vw-kv-value">{info.messageCount === null ? '–' : info.messageCount.toLocaleString()}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.start')}</span><span className="vw-kv-value">{when(info.start) || '–'}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.end')}</span><span className="vw-kv-value">{when(info.end) || '–'}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.duration')}</span><span className="vw-kv-value">{seconds === null ? '–' : `${Number(seconds.toPrecision(6))} s`}</span>
                    <span className="vw-kv-key">{t('preview.sciDoc.logs.chunks')}</span><span className="vw-kv-value">{info.chunks ?? '–'}</span>
                    {info.attachments !== null && <><span className="vw-kv-key">{t('preview.sciDoc.logs.attachments')}</span><span className="vw-kv-value">{info.attachments}</span></>}
                </div>
                {info.source === 'scan' && <div className="vw-note">{t('preview.sciDoc.logs.scanned')}</div>}
                {info.unreadChunks > 0 && <div className="vw-note">{t('preview.sciDoc.logs.unreadChunks', { n: info.unreadChunks })}</div>}
                <div className={styles.tableWrap}>
                    <table className="vw-table vw-table--numeric vw-table--grid">
                        <thead>
                            <tr>
                                <th>{t('preview.sciDoc.logs.topic')}</th><th>{t('preview.sciDoc.logs.schema')}</th><th>{t('preview.sciDoc.logs.encoding')}</th>
                                <th>{t('preview.sciDoc.logs.messages')}</th><th>{t('preview.sciDoc.logs.rate')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {info.channels.map((c) => (
                                <tr key={c.id}>
                                    <td className={styles.mono}>{c.topic}</td>
                                    <td>{c.schemaName}{c.schemaEncoding ? ` (${c.schemaEncoding})` : ''}</td>
                                    <td>{c.messageEncoding}</td>
                                    <td>{c.count === null ? '–' : c.count.toLocaleString()}</td>
                                    <td>{c.count !== null && seconds ? `${Number((c.count / seconds).toPrecision(4))} Hz` : '–'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

export default LogContainerPreview;
