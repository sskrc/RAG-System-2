import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { STAGE } from '../Common/viewerPalette';
import SubtitlePreview from '../Code/SubtitlePreview';
import {
    cuesToSrt, parseMcc, parseMicroDvd, parseSami, parseSbv, parseScc, parseTtml, parseVobSubIndex,
    type Cue, type VobSubIndex,
} from './chartScore/captions';
import { parseKar } from './chartScore/karaoke';
import { parsePgs, pgsPixels, type PgsSet } from './chartScore/pgs';
import { decodeBytes, extOf } from './chartScore/text';
import { useContentUrl } from '../Common/ShareContext';
import { useFileBytes } from '../Common/useFileLoad';
import { BINARY_LIMIT } from './chartScore/limits';
import styles from './CaptionPreview.module.css';

// Captions and subtitles the app's subtitle viewer does not read: broadcast (SCC, MCC), TTML /
// DFXP, SAMI, YouTube SBV, MicroDVD, and karaoke lyrics in a .kar. Text cues are converted to SRT
// and handed to that viewer. VobSub's .idx is a table of times; Blu-ray .sup is pictures, drawn.

interface CaptionPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Parsed =
    | { kind: 'cues'; cues: Cue[]; srt: string; info: [string, string][]; text: string | null }
    | { kind: 'idx'; idx: VobSubIndex; text: string }
    | { kind: 'pgs'; sets: PgsSet[] };

type Tab = 'captions' | 'source';

/** Display sets listed at once; the rest is reached by the arrows of the list. */
const LIST_LIMIT = 3000;

function parseCaption(ext: string, bytes: Uint8Array): Parsed {
    const cues = (list: Cue[], text: string | null, info: [string, string][] = []): Parsed =>
        ({ kind: 'cues', cues: list, srt: cuesToSrt(list), info, text });
    switch (ext) {
        case 'sup': return { kind: 'pgs', sets: parsePgs(bytes) };
        case 'kar': {
            const kar = parseKar(bytes);
            return cues(kar.cues, null, kar.info);
        }
        case 'idx': {
            const text = decodeBytes(bytes, 'windows-1252');
            return { kind: 'idx', idx: parseVobSubIndex(text), text };
        }
        case 'smi': {
            const text = decodeBytes(bytes, 'euc-kr');
            const sami = parseSami(text);
            return cues(sami.cues, text, sami.classes.length ? [['class', sami.classes.join(', ')]] : []);
        }
        default: {
            const text = decodeBytes(bytes, 'windows-1252');
            const list = ext === 'scc' ? parseScc(text)
                : ext === 'mcc' ? parseMcc(text)
                    : ext === 'sbv' ? parseSbv(text)
                        : ext === 'sub' ? parseMicroDvd(text)
                            : parseTtml(text);
            return cues(list, text);
        }
    }
}

const stamp = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

const PgsView: React.FC<{ sets: PgsSet[] }> = ({ sets }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const set = sets[Math.min(selected, sets.length - 1)];
    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        canvas.width = set.width;
        canvas.height = set.height;
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, set.width, set.height);
        for (const o of set.objects) {
            const img = pgsPixels(o);
            if (!img) continue;
            const piece = document.createElement('canvas');
            piece.width = img.width;
            piece.height = img.height;
            piece.getContext('2d')?.putImageData(img, 0, 0);
            ctx.drawImage(piece, o.x, o.y);
        }
    }, [set]);
    return (
        <div className={styles.pgs}>
            <ul className={`vw-scroll ${styles.list}`}>
                {sets.slice(0, LIST_LIMIT).map((s, i) => (
                    <li key={i}>
                        <button type="button" className={`vw-row ${i === selected ? 'is-selected' : ''}`} aria-pressed={i === selected} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{stamp(s.start)}</span>
                            <span className="vw-row-count">{s.objects.map(o => `${o.width}×${o.height}`).join(' ')}</span>
                        </button>
                    </li>
                ))}
                {sets.length > LIST_LIMIT && <li className={styles.more}>{t('preview.chartScore.moreRows', { shown: LIST_LIMIT, total: sets.length })}</li>}
            </ul>
            <div className={styles.picture}>
                <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={t('preview.chartScore.pgsAlt', { time: stamp(set.start) })} />
            </div>
        </div>
    );
};

const IdxView: React.FC<{ idx: VobSubIndex }> = ({ idx }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-scroll ${styles.table}`}>
            {idx.palette.length > 0 && (
                <div className={styles.palette} role="list" aria-label={t('preview.chartScore.palette')}>
                    {idx.palette.map((c, i) => <span key={i} role="listitem" className="vw-swatch" title={c} style={{ background: `#${c}` }} />)}
                </div>
            )}
            <table className="vw-table">
                <tbody>{idx.meta.map(([k, v], i) => <tr key={i}><th>{k}</th><td>{v}</td></tr>)}</tbody>
            </table>
            {idx.tracks.map((tr, i) => (
                <section key={i} className={styles.track}>
                    <h3 className={styles.trackTitle}>{tr.id} ({tr.entries.length})</h3>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr><th>{t('preview.chartScore.time')}</th><th>filepos</th></tr></thead>
                        <tbody>
                            {tr.entries.slice(0, LIST_LIMIT).map((e, j) => <tr key={j}><td>{e.time}</td><td>{e.filepos}</td></tr>)}
                        </tbody>
                    </table>
                </section>
            ))}
        </div>
    );
};

const CaptionPreview: React.FC<CaptionPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const file = useFileBytes(contentUrl, BINARY_LIMIT);
    const bytes = file.status === 'ready' ? file.bytes : null;
    const [tab, setTab] = useState<Tab>('captions');
    const ext = extOf(filename);
    const parsed = useMemo(() => {
        if (!bytes) return null;
        try {
            return { value: parseCaption(ext, bytes), error: null };
        } catch (e) {
            return { value: null, error: e instanceof Error ? e.message : String(e) };
        }
    }, [bytes, ext]);

    if (file.status === 'error') return <StatusPane tone="error">{file.message}</StatusPane>;
    if (file.status === 'loading' || !parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!parsed.value) return <StatusPane tone="error">{t('preview.chartScore.captionError', { detail: parsed.error ?? '' })}</StatusPane>;
    const value = parsed.value;
    const source = value.kind === 'pgs' ? null : value.text;
    const note = value.kind === 'pgs'
        ? t('preview.chartScore.pgsSummary', { count: value.sets.length })
        : value.kind === 'idx'
            ? t('preview.chartScore.idxSummary', { count: value.idx.tracks.length })
            : [t('preview.chartScore.cueSummary', { count: value.cues.length }), ...value.info.map(([k, v]) => `${k}: ${v}`)].join(' / ');

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{note}</span>
                {source !== null && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[{ key: 'captions', label: t('preview.chartScore.tabCaptions') }, { key: 'source', label: t('preview.chartScore.tabSource') }]}
                        />
                    </div>
                )}
            </div>
            {tab === 'source' && source !== null && <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{source.slice(0, 2_000_000)}</pre>}
            {tab === 'captions' && value.kind === 'cues' && (
                <div className={styles.cues}><SubtitlePreview value={value.srt} filename="captions.srt" /></div>
            )}
            {tab === 'captions' && value.kind === 'idx' && <IdxView idx={value.idx} />}
            {tab === 'captions' && value.kind === 'pgs' && <PgsView sets={value.sets} />}
            {file.truncated && <div className="vw-notice-bar">{t('preview.chartScore.truncated')}</div>}
        </div>
    );
};

export default CaptionPreview;
