import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioLines } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { STAGE } from '../Common/viewerPalette';
import { ChartCanvas } from './audioExtra/ChartCanvas';
import { ClipPlayer } from './audioExtra/ClipPlayer';
import { useFileBytes } from '../Common/useFileLoad';
import { fmtSeconds, type DecodedAudio, type FeatureMatrix, type RawOptions } from './audioExtra/decoded';
import { decodeNintendoStream } from './audioExtra/nintendo';
import { decodeAdxFile, describeAcb, describeAwb, describeHca, parseHcaKey } from './audioExtra/cri';
import { describeBnk, describeWem } from './audioExtra/wwise';
import { describeFsb } from './audioExtra/fsb';
import { decodeResearchAudio } from './audioExtra/research';
import { heatColor } from './audioExtra/palette';
import type { PcmClip } from './audioExtra/pcm';
import styles from './GameAudioPreview.module.css';

// Audio that the browser cannot play on its own, decoded here to PCM: Nintendo streams (BRSTM,
// BCSTM, BFSTM), CRI ADX, Wwise wem, FMOD fsb, and the research formats (SPHERE, IRCAM, PARIS, PVF, AVR,
// SD2, HTK), and CRI HCA (a keyed one asks for its key). Containers (AWB, ACB, BNK, FSB) list what they
// hold and play what this can decode; HTK parameter files are drawn as a heat map.

interface GameAudioPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 192 * 1024 * 1024;
const RATES = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 96000];
const extOf = (name: string) => name.toLowerCase().split('.').pop() ?? '';

function decodeByExt(bytes: Uint8Array, ext: string, raw: RawOptions): DecodedAudio {
    switch (ext) {
        case 'brstm': case 'bcstm': case 'bfstm': return decodeNintendoStream(bytes, ext);
        case 'adx': return decodeAdxFile(bytes);
        case 'hca': return describeHca(bytes, parseHcaKey(raw.hcaKey));
        case 'awb': return describeAwb(bytes, parseHcaKey(raw.hcaKey));
        case 'acb': return describeAcb(bytes, parseHcaKey(raw.hcaKey));
        case 'wem': return describeWem(bytes);
        case 'bnk': return describeBnk(bytes);
        case 'fsb': return describeFsb(bytes);
        default: return decodeResearchAudio(bytes, ext, raw);
    }
}

const MAX_HEAT_ROWS = 160;

/** Runs a decode that may finish later (the browser's own decoder is involved); null until it has answered. */
function useClip(load: (() => PcmClip | Promise<PcmClip>) | undefined): { load: unknown; clip?: PcmClip; error?: string } | null {
    const [state, setState] = useState<{ load: unknown; clip?: PcmClip; error?: string } | null>(null);
    useEffect(() => {
        if (!load) return;
        let cancelled = false;
        Promise.resolve().then(load).then(
            clip => { if (!cancelled) setState({ load, clip }); },
            (e: unknown) => { if (!cancelled) setState({ load, error: e instanceof Error ? e.message : String(e) }); },
        );
        return () => { cancelled = true; };
    }, [load]);
    return load && state?.load === load ? state : null;
}

/** Frames across, dimensions up; the scale runs between the 2nd and 98th percentile so one outlier does not wash it out. */
function useHeatDraw(m: FeatureMatrix) {
    return useMemo(() => {
        const sorted = Float32Array.from(m.data).sort();
        const lo = sorted[Math.floor(sorted.length * 0.02)] ?? 0, hi = sorted[Math.floor(sorted.length * 0.98)] ?? 1;
        const span = hi - lo || 1;
        return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
            const rows = Math.min(m.dims, MAX_HEAT_ROWS);
            const cols = Math.min(m.frames, Math.max(1, Math.floor(w)));
            const cw = w / cols, ch = h / rows;
            for (let x = 0; x < cols; x++) {
                const f = Math.min(m.frames - 1, Math.floor((x * m.frames) / cols));
                for (let y = 0; y < rows; y++) {
                    ctx.fillStyle = heatColor((m.data[f * m.dims + y] - lo) / span);
                    ctx.fillRect(x * cw, h - (y + 1) * ch, cw + 0.5, ch + 0.5);
                }
            }
            ctx.fillStyle = STAGE.ink;
            ctx.font = '10px sans-serif';
            ctx.fillText(`${(m.frames * m.period).toFixed(2)} s`, w - 52, 12);
        };
    }, [m]);
}

const Heat: React.FC<{ matrix: FeatureMatrix }> = ({ matrix }) => {
    const { t } = useTranslation();
    const draw = useHeatDraw(matrix);
    return <ChartCanvas draw={draw} label={t('preview.audioExtra.featureMap')} shape="chart" />;
};

/** The key of a keyed HCA (also for the waves of an AWB / ACB): typed, then applied with Enter or the button. */
const HcaKeyField: React.FC<{ value: string; onApply: (key: string) => void }> = ({ value, onApply }) => {
    const { t } = useTranslation();
    const [text, setText] = useState(value);
    return (
        <form className={styles.rawBar} onSubmit={e => { e.preventDefault(); onApply(text.trim()); }}>
            <label className={styles.rawField}>
                {t('preview.audioExtra.hcaKey')}
                <input className="vw-field" value={text} spellCheck={false} placeholder="0x0123456789ABCDEF" onChange={e => setText(e.target.value)} />
            </label>
            <button type="submit" className="ui-tab-btn is-active">{t('preview.audioExtra.hcaKeyApply')}</button>
        </form>
    );
};

const Inner: React.FC<GameAudioPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const ext = extOf(filename);
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const head = file.status === 'ready' ? file : null;
    const error = file.status === 'error' ? file.message : null;
    const [raw, setRaw] = useState<RawOptions>({});
    const [itemId, setItemId] = useState<string | null>(null);

    const decoded = useMemo<{ audio?: DecodedAudio; error?: string }>(() => {
        if (!head) return {};
        try { return { audio: decodeByExt(head.bytes, ext, raw) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [head, ext, raw]);
    const audio = decoded.audio ?? null;

    const item = audio?.items?.find(i => i.id === itemId) ?? null;
    const itemClip = useClip(item?.decode);
    const wholeClip = useClip(audio?.loadClip);

    const kv = useCallback((rows: [string, string][]) => (
        <div className={`vw-kv ${styles.kv}`}>
            {rows.map(([k, v], i) => (
                <React.Fragment key={i}>
                    <span className="vw-kv-key">{t(`preview.audioExtra.k.${k}`, { defaultValue: k })}</span>
                    <span className="vw-kv-value">{v}</span>
                </React.Fragment>
            ))}
        </div>
    ), [t]);

    const clip = audio?.clip ?? wholeClip?.clip ?? itemClip?.clip ?? null;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <AudioLines size={15} />
                <span className="vw-bar-title">{filename}</span>
                {audio && <span className="vw-bar-note ui-text-ellipsis">{audio.format}</span>}
            </div>
            {file.status === 'loading' && <StatusPane tone="loading">{t('preview.audioExtra.loading')}</StatusPane>}
            {(error || decoded.error) && <StatusPane tone="error">{t('preview.audioExtra.openFailed', { detail: error ?? decoded.error })}</StatusPane>}
            {audio && (
                <div className={`vw-scroll ${styles.body}`}>
                    {audio.notes.map(n => <div key={n} className="vw-note">{t(`preview.audioExtra.note.${n}`)}</div>)}
                    {head?.truncated && <div className="vw-note">{t('preview.audioExtra.note.truncated')}</div>}
                    {(ext === 'hca' || ext === 'awb' || ext === 'acb') && <HcaKeyField value={raw.hcaKey ?? ''} onApply={k => setRaw({ ...raw, hcaKey: k })} />}
                    {ext === 'sd2' && (
                        <div className={styles.rawBar}>
                            <label className={styles.rawField}>
                                {t('preview.audioExtra.k.sampleRate')}
                                <select className="vw-field" value={raw.rate ?? 44100} onChange={e => setRaw({ ...raw, rate: Number(e.target.value) })}>
                                    {RATES.map(r => <option key={r} value={r}>{r} Hz</option>)}
                                </select>
                            </label>
                            <label className={styles.rawField}>
                                {t('preview.audioExtra.k.channels')}
                                <select className="vw-field" value={raw.channels ?? 1} onChange={e => setRaw({ ...raw, channels: Number(e.target.value) })}>
                                    <option value={1}>1</option>
                                    <option value={2}>2</option>
                                </select>
                            </label>
                        </div>
                    )}
                    {clip && <ClipPlayer key={`${itemId ?? ''}|${raw.rate ?? ''}|${raw.channels ?? ''}|${raw.hcaKey ?? ''}`} clip={clip} />}
                    {audio.features && <Heat matrix={audio.features} />}
                    {kv(audio.info)}
                    {(itemClip?.error ?? wholeClip?.error) && <div className="vw-note">{t('preview.audioExtra.decodeFailed', { detail: itemClip?.error ?? wholeClip?.error })}</div>}
                    {((audio.loadClip && !wholeClip) || (item?.decode && !itemClip)) && <div className="vw-note">{t('preview.audioExtra.decoding')}</div>}
                    {audio.items && (
                        <table className="vw-table vw-table--numeric">
                            <thead>
                                <tr><th>{t('preview.audioExtra.col.name')}</th><th>{t('preview.audioExtra.col.codec')}</th><th>{t('preview.audioExtra.col.rate')}</th><th>{t('preview.audioExtra.col.channels')}</th><th>{t('preview.audioExtra.col.length')}</th><th>{t('preview.audioExtra.col.size')}</th></tr>
                            </thead>
                            <tbody>
                                {audio.items.map(it => (
                                    <tr key={it.id}>
                                        <td>
                                            <button type="button" className={`vw-row${it.id === itemId ? ' is-active' : ''}`} disabled={!it.decode} onClick={() => setItemId(it.id)} title={it.decode ? undefined : t('preview.audioExtra.note.notPlayable')}>
                                                <span className="vw-row-name">{it.name}</span>
                                            </button>
                                        </td>
                                        <td>{it.codec}</td><td>{it.sampleRate || '-'}</td><td>{it.channels || '-'}</td><td>{fmtSeconds(it.seconds)}</td><td>{it.size || '-'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}
        </div>
    );
};

const GameAudioPreview: React.FC<GameAudioPreviewProps> = (props) => <Inner key={`${props.fileUuid}|${props.shareToken ?? ''}`} {...props} />;

export default GameAudioPreview;
