import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronsUp, Minus, Plus } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { parseBms, parseBmson } from './chartScore/bms';
import { parseCloneHero } from './chartScore/cloneHero';
import { drawChart, windowBeats } from './chartScore/rhythmDraw';
import { chartStats, type RhythmSong } from './chartScore/rhythm';
import { parseStepmania } from './chartScore/stepmania';
import { parseSus, parseUsc } from './chartScore/sus';
import { decodeBytes, extOf } from './chartScore/text';
import { parseTja } from './chartScore/tja';
import { useContentUrl } from '../Common/ShareContext';
import { useFileBytes } from '../Common/useFileLoad';
import { TEXT_LIMIT } from './chartScore/limits';
import styles from './RhythmChartPreview.module.css';

// Rhythm-game charts: BMS / BME / BML / PMS, bmson, StepMania (.sm .ssc), TJA, SUS / USC and
// Clone Hero's .chart, as the notes laid out on their lanes (a vertical track that scrolls, or
// Taiko's single horizontal one), with the song's header and the note counts. No sound is played.

interface RhythmChartPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'chart' | 'info' | 'source';

const ZOOM_STEPS = [6, 9, 14, 20, 32, 48, 72, 110, 160];
const DEFAULT_ZOOM = 4;
/** The source tab shows this many characters of a large file. */
const SOURCE_CHARS = 2_000_000;

function parseChart(text: string, ext: string, roll: number): RhythmSong {
    switch (ext) {
        case 'bmson': return parseBmson(text);
        case 'sm': case 'ssc': return parseStepmania(text);
        case 'tja': return parseTja(text);
        case 'sus': return parseSus(text);
        case 'usc': return parseUsc(text);
        case 'chart': return parseCloneHero(text);
        default: return parseBms(text, ext, roll);
    }
}

const seconds = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const RhythmChartPreview: React.FC<RhythmChartPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const file = useFileBytes(contentUrl, TEXT_LIMIT);
    const bytes = file.status === 'ready' ? file.bytes : null;
    const [tab, setTab] = useState<Tab>('chart');
    const [picked, setPicked] = useState(0);
    const [roll, setRoll] = useState(1);
    const [zoom, setZoom] = useState(DEFAULT_ZOOM);
    const [beat0, setBeat0] = useState(0);
    const [size, setSize] = useState({ w: 0, h: 0 });
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const parsed = useMemo(() => {
        if (!bytes) return null;
        const ext = extOf(filename);
        const text = decodeBytes(bytes, 'shift_jis');
        try {
            return { text, song: parseChart(text, ext, roll), error: null };
        } catch (e) {
            return { text, song: null, error: e instanceof Error ? e.message : String(e) };
        }
    }, [bytes, filename, roll]);

    const song = parsed?.song ?? null;
    const chart = song ? song.charts[Math.min(picked, song.charts.length - 1)] : null;
    const stats = useMemo(() => (song && chart ? chartStats(song, chart) : null), [song, chart]);
    const pixelsPerBeat = ZOOM_STEPS[zoom];

    useEffect(() => {
        const el = hostRef.current;
        if (!el) return;
        const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
        ro.observe(el);
        return () => ro.disconnect();
    }, [tab, chart]);

    const maxBeat0 = Math.max(0, (stats?.lastBeat ?? 0) - 4);
    const view = Math.min(Math.max(0, beat0), maxBeat0);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !chart || size.w === 0 || size.h === 0) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.floor(size.w * dpr);
        canvas.height = Math.floor(size.h * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawChart(ctx, { chart, width: size.w, height: size.h, beat0: view, pixelsPerBeat });
    }, [chart, size, view, pixelsPerBeat, tab]);

    // The wheel and a drag move along the chart; the wheel needs a listener that may cancel the page scroll.
    useEffect(() => {
        const el = hostRef.current;
        if (!el || !chart) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / pixelsPerBeat;
            setBeat0(b => Math.min(maxBeat0, Math.max(0, b + delta)));
        };
        let drag: { pos: number; beat: number } | null = null;
        const horizontal = chart.orientation === 'horizontal';
        const coord = (e: PointerEvent) => (horizontal ? e.clientX : e.clientY);
        const onDown = (e: PointerEvent) => {
            drag = { pos: coord(e), beat: view };
            el.setPointerCapture(e.pointerId);
        };
        const onMove = (e: PointerEvent) => {
            if (!drag) return;
            const next = drag.beat - (coord(e) - drag.pos) / pixelsPerBeat;
            setBeat0(Math.min(maxBeat0, Math.max(0, next)));
        };
        const onUp = () => { drag = null; };
        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('pointerdown', onDown);
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        el.addEventListener('pointercancel', onUp);
        return () => {
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('pointerdown', onDown);
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
            el.removeEventListener('pointercancel', onUp);
        };
    }, [chart, pixelsPerBeat, maxBeat0, view, tab]);

    if (file.status === 'error') return <StatusPane tone="error">{file.message}</StatusPane>;
    if (file.status === 'loading' || !parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (!song || !chart || !stats) {
        return <StatusPane tone="error">{t('preview.chartScore.chartError', { detail: parsed.error ?? '' })}</StatusPane>;
    }

    const span = windowBeats({ chart, width: size.w, height: size.h, beat0: view, pixelsPerBeat });
    const horizontal = chart.orientation === 'horizontal';
    const tabs = [
        { key: 'chart' as const, label: t('preview.chartScore.tabChart') },
        { key: 'info' as const, label: t('preview.chartScore.tabInfo') },
        { key: 'source' as const, label: t('preview.chartScore.tabSource') },
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{song.title || filename}</span>
                <span className="vw-bar-note">{[song.artist, song.format].filter(Boolean).join(' / ')}</span>
                {song.charts.length > 1 && (
                    <select
                        className="vw-field"
                        value={song.charts.indexOf(chart)}
                        aria-label={t('preview.chartScore.pickChart')}
                        onChange={(e) => { setPicked(Number(e.target.value)); setBeat0(0); }}
                    >
                        {song.charts.map((c, i) => <option key={c.id} value={i}>{c.label || `#${i + 1}`}</option>)}
                    </select>
                )}
                {song.randomMax && song.randomMax > 1 && (
                    <select
                        className="vw-field"
                        value={Math.min(roll, song.randomMax)}
                        aria-label={t('preview.chartScore.pickRandom')}
                        title={t('preview.chartScore.pickRandom')}
                        onChange={(e) => { setRoll(Number(e.target.value)); setBeat0(0); }}
                    >
                        {Array.from({ length: song.randomMax }, (_, i) => (
                            <option key={i + 1} value={i + 1}>{t('preview.chartScore.randomOption', { n: i + 1 })}</option>
                        ))}
                    </select>
                )}
                <div className="vw-bar-actions">
                    <ViewModeTabs active={tab} items={tabs} onChange={setTab} />
                </div>
            </div>
            {tab === 'chart' && (
                <>
                    <div className="vw-bar vw-bar--wrap">
                        <span className="vw-bar-note">
                            {t('preview.chartScore.stats', {
                                notes: stats.notes, holds: stats.holds, mines: stats.mines, time: seconds(stats.seconds),
                            })}
                            {stats.maxBpm > 0 && ` / ${stats.minBpm === stats.maxBpm ? stats.minBpm : `${stats.minBpm}-${stats.maxBpm}`} BPM`}
                        </span>
                        <div className="vw-bar-actions">
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.zoomOut')} title={t('preview.chartScore.zoomOut')} onClick={() => setZoom(z => Math.max(0, z - 1))}><Minus size={13} /></button>
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.zoomIn')} title={t('preview.chartScore.zoomIn')} onClick={() => setZoom(z => Math.min(ZOOM_STEPS.length - 1, z + 1))}><Plus size={13} /></button>
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.toStart')} title={t('preview.chartScore.toStart')} onClick={() => setBeat0(0)}><ChevronsUp size={13} /></button>
                        </div>
                    </div>
                    <div ref={hostRef} className={`${styles.stage} ${horizontal ? styles.stageHorizontal : ''}`}>
                        <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={t('preview.chartScore.chartAlt', { count: stats.notes })} style={{ width: size.w, height: size.h }} />
                    </div>
                    <input
                        type="range"
                        className={styles.position}
                        min={0}
                        max={Math.max(1, Math.ceil(maxBeat0))}
                        step={0.25}
                        value={view}
                        aria-label={t('preview.chartScore.position')}
                        onChange={(e) => setBeat0(Number(e.target.value))}
                    />
                    <div className="vw-bar vw-bar--wrap">
                        <span className="vw-bar-note">{t('preview.chartScore.window', { from: Math.floor(view), to: Math.ceil(view + span), total: Math.ceil(stats.lastBeat) })}</span>
                    </div>
                </>
            )}
            {tab === 'info' && (
                <div className={`vw-scroll ${styles.info}`}>
                    <table className="vw-table">
                        <tbody>
                            {song.meta.map(([k, v]) => <tr key={k}><th>{k}</th><td>{v}</td></tr>)}
                            <tr><th>{t('preview.chartScore.statNotes')}</th><td>{stats.notes}</td></tr>
                            <tr><th>{t('preview.chartScore.statHolds')}</th><td>{stats.holds}</td></tr>
                            <tr><th>{t('preview.chartScore.statMines')}</th><td>{stats.mines}</td></tr>
                            <tr><th>{t('preview.chartScore.statMeasures')}</th><td>{stats.measures}</td></tr>
                            <tr><th>{t('preview.chartScore.statBpmChanges')}</th><td>{stats.bpmChanges}</td></tr>
                            <tr><th>{t('preview.chartScore.statLength')}</th><td>{seconds(stats.seconds)}</td></tr>
                        </tbody>
                    </table>
                    {song.charts.length > 1 && (
                        <table className={`vw-table ${styles.chartList}`}>
                            <thead><tr><th>{t('preview.chartScore.pickChart')}</th><th>{t('preview.chartScore.statNotes')}</th></tr></thead>
                            <tbody>
                                {song.charts.map(c => (
                                    <tr key={c.id}><td>{c.label}</td><td>{c.notes.filter(n => n.type !== 'mine').length}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>
            )}
            {tab === 'source' && (
                <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{parsed.text.slice(0, SOURCE_CHARS)}</pre>
            )}
            {file.truncated && <div className="vw-notice-bar">{t('preview.chartScore.truncated')}</div>}
        </div>
    );
};

export default RhythmChartPreview;
