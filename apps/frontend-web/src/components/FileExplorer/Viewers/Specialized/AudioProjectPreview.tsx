import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import type { AudioProjectInfo, Section } from './audioProject/model';
import { isWavFamily, MAX_FILE_BYTES, openAudioProject } from './audioProject/openAudioProject';
import { readWavInfo } from './audioProject/wavChunks';
import styles from './AudioProjectPreview.module.css';

// The audio-project family seen as information: sessions and songs of DAWs
// (Studio One, Pro Tools), plug-in and synth presets, interchange files (AAF,
// OMF), the chunks of ACID / Broadcast / ADM / Ambisonic WAVs (the WAV plays
// above them), PSF tags and compiled MUCOM88 songs. Each parser hands over the
// same sections: key/value lists, tables and text.

interface AudioProjectPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const SectionView: React.FC<{ section: Section }> = ({ section }) => {
    const { t } = useTranslation();
    return (
        <section className={styles.section}>
            <h3 className={styles.sectionTitle}>{section.title}</h3>
            {section.kind === 'kv' && (
                <div className="vw-kv">
                    {section.rows.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <span className="vw-kv-key">{k}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {section.kind === 'table' && (
                <div className={styles.tableWrap}>
                    <table className="vw-table">
                        <thead><tr>{section.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                        <tbody>
                            {section.rows.map((row, i) => (
                                <tr key={i}>{section.columns.map((_, j) => <td key={j} className={styles.cell}>{row[j] ?? ''}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {section.kind === 'text' && <pre className={`vw-code ${styles.text}`}>{section.text}</pre>}
            {section.kind === 'table' && section.rows.length === 0 && <div className="vw-note">{t('preview.audioProject.empty')}</div>}
        </section>
    );
};

const AudioProjectPreview: React.FC<AudioProjectPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [info, setInfo] = useState<AudioProjectInfo | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        setInfo(null);
        setError(null);
        void (async () => {
            try {
                let result: AudioProjectInfo;
                if (isWavFamily(filename)) {
                    result = await readWavInfo(contentUrl, filename, controller.signal);
                } else {
                    const res = await apiFetch(contentUrl, { signal: controller.signal });
                    const length = Number(res.headers.get('content-length') ?? 0);
                    if (length > MAX_FILE_BYTES) throw new Error(t('preview.audioProject.tooLarge'));
                    const bytes = new Uint8Array(await res.arrayBuffer());
                    if (bytes.length > MAX_FILE_BYTES) throw new Error(t('preview.audioProject.tooLarge'));
                    result = openAudioProject(bytes, filename);
                }
                if (!controller.signal.aborted) setInfo(result);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, t]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!info) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{info.format}</span>
            </div>
            <div className={`vw-scroll ${styles.pane}`}>
                {info.audio && <audio className={styles.audio} controls preload="metadata" src={contentUrl} aria-label={t('preview.audioProject.player')} />}
                {info.notes.map((n, i) => <div key={i} className="vw-note">{n}</div>)}
                {info.sections.map((s, i) => <SectionView key={i} section={s} />)}
            </div>
        </div>
    );
};

export default AudioProjectPreview;
