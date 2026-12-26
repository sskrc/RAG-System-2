import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useElementWidth } from '../Common/useElementWidth';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { MAX_PROJECT_BYTES, openProject } from './projectTimeline/openProject';
import { timelineExtent, type MidiNote, type ProjectModel, type Timeline, type TimelineClip } from './projectTimeline/model';
import { CLIP_INK, clipFill } from './projectTimeline/palette';
import { formatTime } from './projectTimeline/timecode';
import styles from './ProjectTimelinePreview.module.css';

// Project files of video editors and DAWs (Premiere, Final Cut, EDL / ALE /
// OTIO, YMM4, Kdenlive / MLT, OpenShot, Ableton, REAPER, DAWproject): the
// parser of each format hands over one shared model and this view draws it as
// tracks over a time axis, with the clip under the cursor of the reader's
// choice in a detail pane. Nothing is played; it is the project's structure.

interface ProjectTimelinePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'timeline' | 'tables' | 'media' | 'info' | 'source';

const MAX_ZOOM = 256;
const MIN_TICK_PX = 84;
const NICE_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400];
const TABLE_ROW_CAP = 2000;
const NOTE_CAP = 6000;

function tickStep(pxPerSecond: number): number {
    for (const s of NICE_STEPS) if (s * pxPerSecond >= MIN_TICK_PX) return s;
    return NICE_STEPS[NICE_STEPS.length - 1];
}

const PianoRoll: React.FC<{ notes: MidiNote[]; length: number; label: string }> = ({ notes, length, label }) => {
    const shown = notes.slice(0, NOTE_CAP);
    const keys = shown.map((n) => n.key);
    const lo = Math.min(...keys);
    const hi = Math.max(...keys);
    const span = Math.max(length, ...shown.map((n) => n.start + n.length), 0.001);
    return (
        <svg className={styles.pianoRoll} viewBox={`0 0 ${span} ${hi - lo + 1}`} preserveAspectRatio="none" role="img" aria-label={label}>
            {shown.map((n, i) => (
                <rect
                    key={i}
                    className={styles.note}
                    x={n.start}
                    y={hi - n.key}
                    width={Math.max(n.length, span / 800)}
                    height={0.86}
                    fillOpacity={0.35 + (0.65 * Math.min(127, Math.max(1, n.velocity))) / 127}
                />
            ))}
        </svg>
    );
};

const ProjectTimelinePreview: React.FC<ProjectTimelinePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const [model, setModel] = useState<ProjectModel | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>('timeline');
    const [tlIndex, setTlIndex] = useState(0);
    const [tableIndex, setTableIndex] = useState(0);
    const [zoom, setZoom] = useState(1);
    const [selected, setSelected] = useState<{ track: number; clip: number } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setModel(null);
        setError(null);
        setSelected(null);
        setTlIndex(0);
        setTableIndex(0);
        setZoom(1);
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_PROJECT_BYTES) throw new Error(t('preview.projectTimeline.tooLarge'));
                const parsed = openProject(bytes, filename);
                if (!signal.aborted) setModel(parsed);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, t]);

    const timeline: Timeline | undefined = model?.timelines[Math.min(tlIndex, (model?.timelines.length ?? 1) - 1)];
    const extent = useMemo(() => (timeline ? Math.max(timelineExtent(timeline), 1) : 1), [timeline]);
    // The board is `zoom` times as wide as the pane; positions are fractions of
    // the lane, so nothing needs the label column's measured width.
    const step = tickStep((Math.max(width, 1) * zoom) / extent);
    const at = (seconds: number) => `${(seconds / extent) * 100}%`;
    const fine = step < 1;

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!model) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const tabs: { key: Tab; label: string }[] = [{ key: 'timeline', label: t('preview.projectTimeline.timeline') }];
    if (model.tables.some((x) => x.rows.length > 0)) tabs.push({ key: 'tables', label: t('preview.projectTimeline.tables') });
    if (model.media.length > 0) tabs.push({ key: 'media', label: t('preview.projectTimeline.media') });
    tabs.push({ key: 'info', label: t('preview.projectTimeline.info') });
    tabs.push({ key: 'source', label: t('preview.projectTimeline.source') });
    const activeTab = tabs.some((x) => x.key === tab) ? tab : 'timeline';

    const clipCount = timeline ? timeline.tracks.reduce((s, tr) => s + tr.clips.length, 0) : 0;
    const chosen: TimelineClip | undefined = selected && timeline ? timeline.tracks[selected.track]?.clips[selected.clip] : undefined;
    const tables = model.tables.filter((x) => x.rows.length > 0);
    const table = tables[Math.min(tableIndex, tables.length - 1)];

    const ticks: number[] = [];
    if (timeline) {
        for (let s = 0; s <= extent + step && ticks.length < 4000; s += step) ticks.push(Math.round(s * 1000) / 1000);
    }

    return (
        <div ref={rootRef} className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {model.format}
                    {timeline && ` · ${t('preview.projectTimeline.summary', { tracks: timeline.tracks.length, clips: clipCount, time: formatTime(extent) })}`}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs active={activeTab} items={tabs} onChange={setTab} />
                </div>
            </div>
            {model.warnings.length > 0 && activeTab === 'timeline' && (
                <div className="vw-note vw-note--ruled">{model.warnings.join(' / ')}</div>
            )}

            {activeTab === 'timeline' && timeline && (
                <>
                    <div className={`vw-bar vw-bar--wrap ${styles.toolbar}`}>
                        {model.timelines.length > 1 && (
                            <select
                                className="vw-field"
                                value={tlIndex}
                                aria-label={t('preview.projectTimeline.pickTimeline')}
                                onChange={(e) => { setTlIndex(Number(e.target.value)); setSelected(null); }}
                            >
                                {model.timelines.map((tl, i) => <option key={i} value={i}>{tl.name}</option>)}
                            </select>
                        )}
                        <div className="vw-bar-actions">
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.projectTimeline.zoomOut')} title={t('preview.projectTimeline.zoomOut')} onClick={() => setZoom((z) => Math.max(1, z / 2))}><Minus size={13} /></button>
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.projectTimeline.fit')} title={t('preview.projectTimeline.fit')} onClick={() => setZoom(1)}><Maximize2 size={13} /></button>
                            <button type="button" className="ui-tab-btn" aria-label={t('preview.projectTimeline.zoomIn')} title={t('preview.projectTimeline.zoomIn')} onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z * 2))}><Plus size={13} /></button>
                        </div>
                    </div>
                    <div className={`vw-scroll ${styles.scroll}`}>
                        <div className={styles.board} style={{ width: `${zoom * 100}%` }}>
                            <div className={styles.rulerRow}>
                                <div className={`${styles.label} ${styles.rulerLabel}`}>{timeline.name}</div>
                                <div className={styles.lane}>
                                    {ticks.map((s) => (
                                        <span key={s} className={styles.tick} style={{ left: at(s) }}>{formatTime(s + timeline.offset, fine)}</span>
                                    ))}
                                    {timeline.markers.slice(0, 500).map((m, i) => (
                                        <span key={i} className={`ui-text-ellipsis ${styles.markerFlag}`} style={{ left: at(m.time) }} title={`${m.name} (${formatTime(m.time + timeline.offset, true)})`}>{m.name}</span>
                                    ))}
                                </div>
                            </div>
                            {timeline.tracks.map((tr, ti) => (
                                <div key={ti} className={styles.trackRow}>
                                    <div className={styles.label} title={tr.devices.length ? `${tr.name}: ${tr.devices.join(' > ')}` : tr.name}>
                                        <span className={`ui-text-ellipsis ${styles.labelName}`}>{tr.name}</span>
                                        <span className={styles.labelCount}>{tr.clips.length}</span>
                                    </div>
                                    <div className={styles.lane}>
                                        {timeline.markers.slice(0, 500).map((m, i) => (
                                            <span key={i} className={styles.markerLine} style={{ left: at(m.time) }} />
                                        ))}
                                        {tr.clips.map((c, ci) => (
                                            <button
                                                key={ci}
                                                type="button"
                                                className={`ui-text-ellipsis ${styles.clip} ${c.kind === 'gap' ? styles.clipGap : ''} ${selected?.track === ti && selected.clip === ci ? styles.clipSelected : ''}`}
                                                style={{ left: at(c.start), width: at(c.length), background: clipFill(c.kind), color: CLIP_INK }}
                                                aria-pressed={selected?.track === ti && selected.clip === ci}
                                                title={`${c.name} (${formatTime(c.start + timeline.offset, true)} + ${c.length.toFixed(2)} s)`}
                                                onClick={() => setSelected({ track: ti, clip: ci })}
                                            >
                                                {c.name}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ))}
                            {timeline.tracks.length === 0 && <div className={styles.empty}>{t('preview.projectTimeline.noTracks')}</div>}
                        </div>
                    </div>
                    <div className={`vw-scroll ${styles.detail}`}>
                        {chosen ? (
                            <>
                                <div className={styles.detailTitle}>{chosen.name}</div>
                                <div className={`vw-kv ${styles.detailGrid}`}>
                                    <span className="vw-kv-key">{t('preview.projectTimeline.kind')}</span>
                                    <span className="vw-kv-value">{t(`preview.projectTimeline.kinds.${chosen.kind}`)}</span>
                                    <span className="vw-kv-key">{t('preview.projectTimeline.start')}</span>
                                    <span className="vw-kv-value">{formatTime(chosen.start + timeline.offset, true)}</span>
                                    <span className="vw-kv-key">{t('preview.projectTimeline.length')}</span>
                                    <span className="vw-kv-value">{chosen.length.toFixed(3)} s</span>
                                    {chosen.details.map(([k, v], i) => (
                                        <React.Fragment key={i}>
                                            <span className="vw-kv-key">{k}</span>
                                            <span className="vw-kv-value">{v}</span>
                                        </React.Fragment>
                                    ))}
                                </div>
                                {chosen.notes && chosen.notes.length > 0 && (
                                    <PianoRoll notes={chosen.notes} length={chosen.length} label={t('preview.projectTimeline.pianoRoll', { count: chosen.notes.length })} />
                                )}
                            </>
                        ) : (
                            <div className={styles.hint}>{t('preview.projectTimeline.pickClip')}</div>
                        )}
                        {selected && timeline.tracks[selected.track]?.devices.length ? (
                            <div className={styles.devices}>
                                <span className="vw-kv-key">{t('preview.projectTimeline.devices')}</span>{' '}
                                {timeline.tracks[selected.track].devices.join(' > ')}
                            </div>
                        ) : null}
                    </div>
                </>
            )}

            {activeTab === 'tables' && table && (
                <div className={`vw-scroll ${styles.pane}`}>
                    {tables.length > 1 && (
                        <select className="vw-field" value={tableIndex} aria-label={t('preview.projectTimeline.pickTable')} onChange={(e) => setTableIndex(Number(e.target.value))}>
                            {tables.map((tb, i) => <option key={i} value={i}>{tb.title}</option>)}
                        </select>
                    )}
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>{table.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                        <tbody>
                            {table.rows.slice(0, TABLE_ROW_CAP).map((r, i) => (
                                <tr key={i}>{table.columns.map((_, j) => <td key={j}>{r[j] ?? ''}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                    {table.rows.length > TABLE_ROW_CAP && <div className="vw-note">{t('preview.projectTimeline.rowsCapped', { shown: TABLE_ROW_CAP, total: table.rows.length })}</div>}
                </div>
            )}

            {activeTab === 'media' && (
                <ul className={`vw-scroll ${styles.pane} ${styles.mediaList}`}>
                    {model.media.slice(0, 3000).map((m, i) => <li key={i} className={styles.mediaItem}>{m}</li>)}
                </ul>
            )}

            {activeTab === 'info' && (
                <div className={`vw-scroll ${styles.pane}`}>
                    <div className={`vw-kv ${styles.detailGrid}`}>
                        <span className="vw-kv-key">{t('preview.projectTimeline.format')}</span>
                        <span className="vw-kv-value">{model.format}</span>
                        {[...model.meta, ...(timeline?.meta ?? [])].filter(([, v]) => v).map(([k, v], i) => (
                            <React.Fragment key={i}>
                                <span className="vw-kv-key">{k}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    {model.warnings.map((w, i) => <div key={i} className="vw-note">{w}</div>)}
                </div>
            )}

            {activeTab === 'source' && (
                <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{model.source}</pre>
            )}
        </div>
    );
};

export default ProjectTimelinePreview;
