import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import MidiDAWPlayer from '../Audio/MidiDAWPlayer';
import { useContentUrl } from '../Common/ShareContext';
import { convertRcp, type RcpConversion } from './audioProject/rcp';
import styles from './RecomposerPreview.module.css';

// Recomposer sequences (.rcp / .r36 / .g36): converted to a standard MIDI file
// in the browser and handed to the MIDI player, with the song's title,
// comments and track list above it.

interface RecomposerPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_RCP_BYTES = 16 * 1024 * 1024;

const RecomposerPreview: React.FC<RecomposerPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [converted, setConverted] = useState<RcpConversion | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        setConverted(null);
        setError(null);
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_RCP_BYTES) throw new Error(t('preview.audioProject.tooLarge'));
                const result = convertRcp(bytes);
                if (!controller.signal.aborted) setConverted(result);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, t]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!converted) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const { info, midi } = converted;
    const midiName = `${filename.replace(/\.[^.]+$/, '')}.mid`;
    return (
        <div className={styles.root}>
            <details className={styles.details}>
                <summary className={styles.summary}>
                    {info.title || filename} · {t('preview.audioProject.rcp.summary', { generation: info.generation, tempo: info.tempo, meter: info.meter, tracks: info.trackCount })}
                </summary>
                <div className={styles.body}>
                    {info.comments.length > 0 && <pre className={styles.comment}>{info.comments.join('\n')}</pre>}
                    <table className="vw-table vw-table--numeric">
                        <thead>
                            <tr>
                                <th>#</th>
                                <th>{t('preview.audioProject.rcp.name')}</th>
                                <th>{t('preview.audioProject.rcp.channel')}</th>
                                <th>{t('preview.audioProject.rcp.transpose')}</th>
                                <th>{t('preview.audioProject.rcp.notes')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {info.tracks.map((tr) => (
                                <tr key={tr.id}>
                                    <td>{tr.id}</td>
                                    <td>{tr.name}{tr.muted ? ` (${t('preview.audioProject.rcp.muted')})` : ''}{tr.rhythm ? ` (${t('preview.audioProject.rcp.rhythm')})` : ''}</td>
                                    <td>{tr.channel}</td>
                                    <td>{tr.rhythm ? '' : tr.transpose}</td>
                                    <td>{tr.notes}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {info.skippedCommands > 0 && <div className="vw-note">{t('preview.audioProject.rcp.skipped', { count: info.skippedCommands })}</div>}
                </div>
            </details>
            <div className={styles.player}>
                <MidiDAWPlayer fileUuid={fileUuid} filename={midiName} displayName={filename} bytes={midi} shareToken={shareToken} />
            </div>
        </div>
    );
};

export default RecomposerPreview;
