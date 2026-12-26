import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity } from 'lucide-react';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useContentUrl } from '../Common/ShareContext';
import StatusPane from '../../../common/StatusPane';
import { CircuitError } from './circuitFab/model';
import { parseSaleae, parseSigrok, type CaptureDoc } from './circuitFab/sigrok';
import VcdPreview from './VcdPreview';
import styles from './LogicCapturePreview.module.css';

// Logic analyser captures (.sr of sigrok, .sal of Saleae Logic 2): the samples
// become a VCD document and the waveform viewer of VCD files draws it.

interface LogicCapturePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 192 * 1024 * 1024;

type Loaded = { key: string; doc?: CaptureDoc; error?: string };

const LogicCapturePreview: React.FC<LogicCapturePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const key = `${contentUrl}|${filename}`;
    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === key ? result : null;
    const doc = current?.doc ?? null;

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        void (async () => {
            const done = (r: Omit<Loaded, 'key'>) => { if (!signal.aborted) setResult({ key, ...r }); };
            try {
                const head = await fetchHead(contentUrl, MAX_BYTES, { signal });
                if (head.truncated) return done({ error: 'TOO_BIG' });
                done({ doc: /\.sal$/i.test(filename) ? parseSaleae(head.bytes) : parseSigrok(head.bytes) });
            } catch (e) {
                done({ error: e instanceof CircuitError ? e.code : 'OTHER' });
            }
        })();
        return () => controller.abort();
    }, [key, contentUrl, filename]);

    const vcdName = useMemo(() => `${filename}.vcd`, [filename]);
    const label = (k: string) => t(`preview.circuitFab.k.${k}`, { defaultValue: k });
    const summary = doc ? doc.info.filter(([k]) => ['sampleRate', 'probes', 'channels', 'samples', 'duration', 'transitions'].includes(k)).map(([k, v]) => `${label(k)} ${v}`).join(' · ') : '';
    const notes = doc ? doc.notes.map(n => t(`preview.circuitFab.note.${n}`, { defaultValue: n })).join(' · ') : '';

    if (doc?.vcd) {
        return (
            <div className={styles.root}>
                <div className="vw-note vw-note--ruled">{[summary, notes].filter(Boolean).join(' · ')}</div>
                <div className={styles.body}>
                    <VcdPreview fileUuid={fileUuid} filename={vcdName} shareToken={shareToken} bytes={doc.vcd} />
                </div>
            </div>
        );
    }
    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Activity size={15} />
                <span className="vw-bar-title">{filename}</span>
            </div>
            {!doc && (
                <div className={styles.status}>
                    {!current?.error && <StatusPane tone="loading" overlay>{t('preview.circuitFab.loading')}</StatusPane>}
                    {current?.error && <StatusPane tone="error" overlay>{t(`preview.circuitFab.error.${current.error}`, { defaultValue: t('preview.circuitFab.error.OTHER') })}</StatusPane>}
                </div>
            )}
            {doc && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    {notes && <div className="vw-note">{notes}</div>}
                    <div className="vw-kv">
                        {doc.info.map(([k, v], i) => (
                            <React.Fragment key={`${k}${i}`}>
                                <span className="vw-kv-key">{label(k)}</span>
                                <span className="vw-kv-value">{v || '—'}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {doc.tables.map(tb => (
                        <React.Fragment key={tb.title}>
                            <div className="vw-section">{label(tb.title)}<span className={styles.spacer} /><span>{tb.total}</span></div>
                            <table className="vw-table">
                                <thead><tr>{tb.columns.map(c => <th key={c}>{label(c)}</th>)}</tr></thead>
                                <tbody>{tb.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                            </table>
                        </React.Fragment>
                    ))}
                </div>
            )}
        </div>
    );
};

export default LogicCapturePreview;
