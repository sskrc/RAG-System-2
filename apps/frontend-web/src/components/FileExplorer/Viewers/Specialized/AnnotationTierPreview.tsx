import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Captions } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { STAGE } from '../Common/viewerPalette';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { ChartCanvas } from './audioExtra/ChartCanvas';
import { useFileBytes } from '../Common/useFileLoad';
import { decodeAnnotationText, parseEaf, parseLab, parseTextGrid, type AnnotationDoc, type Tier } from './audioExtra/annotations';
import { clipSeconds, decodeWithWebAudio, peaksOf } from './audioExtra/pcm';
import { ACTIVE_BAND, TIER_COLORS, WAVE_CENTRE, WAVE_COLOR, PLAYHEAD_COLOR } from './audioExtra/palette';
import styles from './AnnotationTierPreview.module.css';

// Praat TextGrid, ELAN .eaf and .lab label files: every tier as a lane along time. A sound file
// of the same name next to the annotation file is played with its waveform, and the annotation
// under the playing position is lit.

interface AnnotationTierPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_TEXT = 32 * 1024 * 1024;
const MAX_AUDIO = 64 * 1024 * 1024;
const AUDIO_EXTS = ['wav', 'flac', 'mp3', 'ogg', 'm4a', 'aif', 'aiff', 'opus'];
const WAVE_H = 70;
const LANE_H = 30;
const MAX_LIST = 2000;
const SPANS = ['full', '30', '10', '5'] as const;
type Span = typeof SPANS[number];

const extOf = (name: string) => name.toLowerCase().split('.').pop() ?? '';
const stemOf = (name: string) => name.replace(/\.[^.]+$/, '');
const lastSegment = (p: string) => p.replace(/\\/g, '/').split('/').pop() ?? p;
const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;

function parseDoc(bytes: Uint8Array, ext: string): AnnotationDoc {
    const text = decodeAnnotationText(bytes);
    if (ext === 'eaf') return parseEaf(text);
    if (ext === 'lab') return parseLab(text);
    return parseTextGrid(text);
}

const isActive = (tier: Tier, a: Tier['items'][number], pos: number): boolean =>
    pos >= a.start && (tier.kind === 'point' ? pos < a.start + 0.2 : pos < a.end);

/** The listed rows under `pos`, as text: the same text means the table has nothing to redraw. */
const activeRowsOf = (tier: Tier, pos: number): string => {
    const rows: number[] = [];
    for (let i = 0; i < Math.min(tier.items.length, MAX_LIST); i++) if (isActive(tier, tier.items[i], pos)) rows.push(i);
    return rows.join(',');
};

/** The annotations of one tier. The position moves every frame while the sound plays; this redraws only when the lit rows change. */
const TierTable = React.memo<{ tier: Tier; activeRows: string; onSeek: (time: number) => void }>(({ tier, activeRows, onSeek }) => {
    const { t } = useTranslation();
    const active = new Set(activeRows.split(','));
    return (
        <table className="vw-table vw-table--numeric">
            <thead><tr><th>{t('preview.audioExtra.col.start')}</th><th>{t('preview.audioExtra.col.end')}</th><th>{t('preview.audioExtra.col.text')}</th></tr></thead>
            <tbody>
                {tier.items.slice(0, MAX_LIST).map((a, i) => (
                    <tr key={i} className={active.has(String(i)) ? styles.activeRow : undefined}>
                        <td><button type="button" className="vw-row" onClick={() => onSeek(a.start)}>{clock(a.start)}</button></td>
                        <td>{tier.kind === 'point' ? '' : clock(a.end)}</td>
                        <td className={styles.text}>{a.text}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
});
TierTable.displayName = 'TierTable';

interface SoundState { key: string; url: string | null; peaks: Float32Array | null; seconds: number }

const Inner: React.FC<AnnotationTierPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const ext = extOf(filename);
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_TEXT);
    const head = file.status === 'ready' ? file : null;
    const error = file.status === 'error' ? file.message : null;
    const [pos, setPos] = useState(0);
    const [span, setSpan] = useState<Span>('full');
    const [t0, setT0] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [tierIndex, setTierIndex] = useState(0);
    const [sound, setSound] = useState<SoundState | null>(null);
    const audioRef = useRef<HTMLAudioElement>(null);
    const frameRef = useRef(0);

    const parsed = useMemo<{ doc?: AnnotationDoc; error?: string }>(() => {
        if (!head) return {};
        try { return { doc: parseDoc(head.bytes, ext) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [head, ext]);
    const doc = parsed.doc ?? null;

    // Look for the sound: the files the document names, then the same name with an audio extension.
    const soundKey = `${fileUuid}|${shareToken ?? ''}|${doc ? doc.media.join('|') : ''}`;
    useEffect(() => {
        if (!doc) return;
        const controller = new AbortController();
        const { signal } = controller;
        const names = [...doc.media.map(lastSegment), ...AUDIO_EXTS.map(e => `${stemOf(filename)}.${e}`)];
        (async () => {
            for (const name of names) {
                const url = urls.relativeAssetUrl(fileUuid, name);
                try { await fetchHead(url, 4, { signal }); } catch { if (signal.aborted) return; continue; }
                let peaks: Float32Array | null = null;
                let seconds = 0;
                try {
                    const bytes = await fetchHead(url, MAX_AUDIO, { signal });
                    if (!bytes.truncated) {
                        const clip = await decodeWithWebAudio(bytes.bytes);
                        peaks = peaksOf(clip, 2400);
                        seconds = clipSeconds(clip);
                    }
                } catch { /* the sound still plays, without a waveform */ }
                if (!signal.aborted) setSound({ key: soundKey, url, peaks, seconds });
                return;
            }
            if (!signal.aborted) setSound({ key: soundKey, url: null, peaks: null, seconds: 0 });
        })();
        return () => controller.abort();
    }, [doc, filename, fileUuid, urls, soundKey]);
    const snd = sound?.key === soundKey ? sound : null;

    const total = doc ? doc.end - doc.start : 0;
    const spanSec = span === 'full' ? total : Math.min(total, Number(span));
    const lo = doc?.start ?? 0, hi = Math.max(lo, (doc?.end ?? 0) - spanSec);
    // While playing, the window keeps the playhead a quarter in; paused, the slider decides.
    const view0 = span === 'full' ? lo : Math.min(Math.max(lo, playing ? pos - spanSec * 0.25 : t0), hi);

    // Position: the audio element's clock while playing. The element's own events call this too, so the
    // frame already asked for is dropped: each `timeupdate` used to start one more loop beside the others.
    const tick = () => {
        cancelAnimationFrame(frameRef.current);
        const a = audioRef.current;
        if (a) {
            setPos(a.currentTime);
            if (!a.paused) frameRef.current = requestAnimationFrame(tick);
        }
    };
    useEffect(() => () => cancelAnimationFrame(frameRef.current), []);

    const seek = useCallback((time: number) => {
        const a = audioRef.current;
        if (a) a.currentTime = time;
        setPos(time);
    }, []);

    const colorOf = (i: number) => TIER_COLORS[i % TIER_COLORS.length];
    const draw = useMemo(() => {
        if (!doc) return null;
        return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
            const x = (time: number) => ((time - view0) / spanSec) * w;
            ctx.font = '12px sans-serif';
            ctx.textBaseline = 'middle';
            // Waveform strip.
            ctx.strokeStyle = WAVE_CENTRE;
            ctx.beginPath(); ctx.moveTo(0, WAVE_H / 2); ctx.lineTo(w, WAVE_H / 2); ctx.stroke();
            const peaks = snd?.peaks;
            if (peaks) {
                const bins = peaks.length / 2;
                // The peaks cover the sound's own length, which the annotations may not reach to the end of.
                const dur = Math.max(snd?.seconds ?? 0, 1e-6);
                ctx.fillStyle = WAVE_COLOR;
                for (let px = 0; px < w; px++) {
                    const time = view0 + (px / w) * spanSec;
                    const b = Math.floor((time / dur) * bins);
                    if (b < 0 || b >= bins) continue;
                    const hi = Math.min(1, peaks[b * 2 + 1] * 2), lo = Math.max(-1, peaks[b * 2] * 2);
                    ctx.fillRect(px, WAVE_H / 2 - hi * (WAVE_H / 2 - 2), 1, Math.max(1, (hi - lo) * (WAVE_H / 2 - 2)));
                }
            }
            // Tier lanes.
            doc.tiers.forEach((tier, ti) => {
                const y0 = WAVE_H + ti * LANE_H;
                ctx.strokeStyle = STAGE.gridMajor;
                ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(w, y0); ctx.stroke();
                for (const a of tier.items) {
                    if (a.end < view0 || a.start > view0 + spanSec) continue;
                    const active = isActive(tier, a, pos);
                    if (tier.kind === 'interval') {
                        const xs = Math.max(0, x(a.start)), xe = Math.min(w, x(a.end));
                        if (active) { ctx.fillStyle = ACTIVE_BAND; ctx.fillRect(xs, y0 + 1, xe - xs, LANE_H - 1); }
                        ctx.strokeStyle = colorOf(ti);
                        ctx.beginPath(); ctx.moveTo(xs, y0 + 2); ctx.lineTo(xs, y0 + LANE_H - 2); ctx.stroke();
                        if (xe - xs > 6 && a.text) {
                            ctx.save();
                            ctx.beginPath(); ctx.rect(xs + 2, y0, xe - xs - 3, LANE_H); ctx.clip();
                            ctx.fillStyle = STAGE.ink;
                            ctx.fillText(a.text, xs + 4, y0 + LANE_H / 2);
                            ctx.restore();
                        }
                    } else {
                        const px = x(a.start);
                        ctx.strokeStyle = colorOf(ti);
                        ctx.beginPath(); ctx.moveTo(px, y0 + 2); ctx.lineTo(px, y0 + LANE_H - 2); ctx.stroke();
                        ctx.fillStyle = active ? PLAYHEAD_COLOR : STAGE.ink;
                        ctx.fillText(a.text, px + 3, y0 + LANE_H / 2);
                    }
                }
            });
            if (pos >= view0 && pos <= view0 + spanSec) {
                ctx.strokeStyle = PLAYHEAD_COLOR;
                ctx.beginPath(); ctx.moveTo(x(pos), 0); ctx.lineTo(x(pos), h); ctx.stroke();
            }
        };
    }, [doc, snd, view0, spanSec, pos]);

    const tier: Tier | null = doc ? doc.tiers[Math.min(tierIndex, doc.tiers.length - 1)] : null;
    const spanItems = SPANS.map(s => ({ key: s, label: s === 'full' ? t('preview.audioExtra.spanFull') : t('preview.audioExtra.seconds', { count: Number(s) }) }));
    const canvasHeight = doc ? WAVE_H + doc.tiers.length * LANE_H : 0;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Captions size={15} />
                <span className="vw-bar-title">{filename}</span>
                {doc && <span className="vw-bar-note ui-text-ellipsis">{doc.format} · {t('preview.audioExtra.tierCount', { count: doc.tiers.length })} · {clock(doc.end - doc.start)}</span>}
                {doc && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={span} items={spanItems} onChange={setSpan} />
                    </div>
                )}
            </div>
            {file.status === 'loading' && <StatusPane tone="loading">{t('preview.audioExtra.loading')}</StatusPane>}
            {(error || parsed.error) && <StatusPane tone="error">{t('preview.audioExtra.openFailed', { detail: error ?? parsed.error })}</StatusPane>}
            {doc && draw && tier && (
                <div className={`vw-scroll ${styles.body}`}>
                    <div className={styles.soundBar}>
                        {snd?.url ? (
                            <audio ref={audioRef} className={styles.audio} src={snd.url} controls preload="metadata" onPlay={() => { setPlaying(true); tick(); }} onPause={() => { setPlaying(false); setT0(view0); tick(); }} onSeeked={tick} onTimeUpdate={tick} />
                        ) : (
                            <span className={styles.meta}>{snd ? t('preview.audioExtra.noSound') : t('preview.audioExtra.lookingForSound')}</span>
                        )}
                        <span className={styles.meta}>{clock(pos)}</span>
                    </div>
                    <div className={styles.lanes} style={{ height: `${canvasHeight}px` }}>
                        <ChartCanvas draw={draw} label={t('preview.audioExtra.tiersView')} shape="fill" onSeek={(f) => seek(view0 + f * spanSec)} />
                    </div>
                    {span !== 'full' && (
                        <input
                            type="range" className={styles.slider} min={doc.start} max={Math.max(doc.start, doc.end - spanSec)} step={spanSec / 100} value={view0}
                            aria-label={t('preview.audioExtra.scrollTime')} onChange={e => setT0(Number(e.target.value))}
                        />
                    )}
                    <div className={styles.legend}>
                        {doc.tiers.map((tr, i) => (
                            <button key={i} type="button" className={`vw-row${i === tierIndex ? ' is-active' : ''}`} onClick={() => setTierIndex(i)} aria-pressed={i === tierIndex}>
                                <span className="vw-swatch" style={{ background: colorOf(i) }} />
                                <span className="vw-row-name">{tr.name || `#${i + 1}`}{tr.parent ? ` ← ${tr.parent}` : ''}</span>
                                <span className="vw-row-count">{tr.items.length}</span>
                            </button>
                        ))}
                    </div>
                    {doc.media.length > 0 && <div className={styles.meta}>{t('preview.audioExtra.mediaNamed', { names: doc.media.join(', ') })}</div>}
                    <TierTable tier={tier} activeRows={activeRowsOf(tier, pos)} onSeek={seek} />
                    {tier.items.length > MAX_LIST && <div className="vw-note">{t('preview.audioExtra.listCapped', { count: MAX_LIST, total: tier.items.length })}</div>}
                </div>
            )}
        </div>
    );
};

const AnnotationTierPreview: React.FC<AnnotationTierPreviewProps> = (props) => <Inner key={`${props.fileUuid}|${props.shareToken ?? ''}`} {...props} />;

export default AnnotationTierPreview;
