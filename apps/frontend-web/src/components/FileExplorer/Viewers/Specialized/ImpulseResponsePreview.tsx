import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Waves } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { ChartCanvas } from './audioExtra/ChartCanvas';
import { ClipPlayer } from './audioExtra/ClipPlayer';
import { useFileBytes } from '../Common/useFileLoad';
import { analyzeIr } from './audioExtra/impulse';
import { drawDecay, drawSpectrum } from './audioExtra/impulseDraw';
import { startsWithTag } from './audioExtra/bytes';
import { clipSeconds, type PcmClip } from './audioExtra/pcm';
import { decodeAiff, decodeWav } from './audioExtra/wav';
import styles from './ImpulseResponsePreview.module.css';

// Impulse responses (.ir .sdir .ki) that hold a WAVE or AIFF: the waveform to listen to, the
// Schroeder energy decay curve with RT60 / T30 / T20 / EDT, and the magnitude response.

interface ImpulseResponsePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 128 * 1024 * 1024;

function decodeIr(bytes: Uint8Array): PcmClip {
    if (startsWithTag(bytes, 'RIFF') || startsWithTag(bytes, 'RF64')) return decodeWav(bytes).clip;
    if (startsWithTag(bytes, 'FORM')) return decodeAiff(bytes);
    throw new Error('not a WAVE or AIFF file');
}

const sec = (v: number | null) => (v === null ? '-' : `${v.toFixed(2)} s`);

const Inner: React.FC<ImpulseResponsePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const head = file.status === 'ready' ? file : null;
    const error = file.status === 'error' ? file.message : null;
    const [channel, setChannel] = useState(0);

    const decoded = useMemo<{ clip?: PcmClip; error?: string }>(() => {
        if (!head) return {};
        try { return { clip: decodeIr(head.bytes) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [head]);
    const clip = decoded.clip ?? null;
    const ch = clip ? Math.min(channel, clip.channels.length - 1) : 0;
    const analysis = useMemo(() => (clip ? analyzeIr(clip, ch) : null), [clip, ch]);
    const decay = useMemo(() => (analysis ? (ctx: CanvasRenderingContext2D, w: number, h: number) => drawDecay(ctx, w, h, analysis) : null), [analysis]);
    const spectrum = useMemo(() => (analysis ? (ctx: CanvasRenderingContext2D, w: number, h: number) => drawSpectrum(ctx, w, h, analysis) : null), [analysis]);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Waves size={15} />
                <span className="vw-bar-title">{filename}</span>
                {clip && <span className="vw-bar-note ui-text-ellipsis">{clipSeconds(clip).toFixed(2)} s · {clip.sampleRate} Hz</span>}
                {clip && clip.channels.length > 1 && (
                    <label className={styles.channel}>
                        {t('preview.audioExtra.analysisChannel')}
                        <select className="vw-field" value={ch} onChange={e => setChannel(Number(e.target.value))}>
                            {clip.channels.map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
                        </select>
                    </label>
                )}
            </div>
            {file.status === 'loading' && <StatusPane tone="loading">{t('preview.audioExtra.loading')}</StatusPane>}
            {(error || decoded.error) && <StatusPane tone="error">{t('preview.audioExtra.irUnsupported', { detail: error ?? decoded.error })}</StatusPane>}
            {clip && analysis && decay && spectrum && (
                <div className={`vw-scroll ${styles.body}`}>
                    {head?.truncated && <div className="vw-note">{t('preview.audioExtra.note.truncated')}</div>}
                    <ClipPlayer clip={clip} />
                    <div className={styles.charts}>
                        <section className="vw-card">
                            <div className="vw-card-label">{t('preview.audioExtra.ir.decay')}</div>
                            <ChartCanvas draw={decay} label={t('preview.audioExtra.ir.decay')} shape="chart" />
                        </section>
                        <section className="vw-card">
                            <div className="vw-card-label">{t('preview.audioExtra.ir.response')}</div>
                            <ChartCanvas draw={spectrum} label={t('preview.audioExtra.ir.response')} shape="chart" />
                        </section>
                    </div>
                    <div className={`vw-kv ${styles.kv}`}>
                        <span className="vw-kv-key">RT60 (T30)</span><span className="vw-kv-value">{sec(analysis.rt60.t30)}</span>
                        <span className="vw-kv-key">RT60 (T20)</span><span className="vw-kv-value">{sec(analysis.rt60.t20)}</span>
                        <span className="vw-kv-key">EDT</span><span className="vw-kv-value">{sec(analysis.rt60.edt)}</span>
                        <span className="vw-kv-key">{t('preview.audioExtra.ir.peakAt')}</span><span className="vw-kv-value">{(analysis.peakTime * 1000).toFixed(1)} ms ({analysis.peakDb.toFixed(1)} dB)</span>
                        <span className="vw-kv-key">{t('preview.audioExtra.ir.noise')}</span><span className="vw-kv-value">{analysis.noiseDb.toFixed(1)} dB</span>
                        <span className="vw-kv-key">{t('preview.audioExtra.ir.integrated')}</span><span className="vw-kv-value">{analysis.usedSeconds.toFixed(2)} s</span>
                    </div>
                    <div className="vw-note">{t('preview.audioExtra.ir.rt60Note')}</div>
                </div>
            )}
        </div>
    );
};

const ImpulseResponsePreview: React.FC<ImpulseResponsePreviewProps> = (props) => <Inner key={`${props.fileUuid}|${props.shareToken ?? ''}`} {...props} />;

export default ImpulseResponsePreview;
