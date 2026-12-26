import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plane } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import TimeSeriesPlot from './embedded/TimeSeriesPlot';
import { num } from './embedded/format';
import { useParsedHead } from '../Common/useFileLoad';
import { parseTlog, type MavDoc } from './embedded/mavlink';
import { leafSeries, parseUlog, type UlogDoc, type UlogLeaf, type UlogTopic } from './embedded/ulog';
import type { Series } from './signalPlot/types';
import { seriesColorOf } from './signalPlot/drawSeries';
import styles from './FlightLogPreview.module.css';

// Flight logs: a PX4 ULog (topics with their fields plotted over time, the log
// messages, the parameters) and a MAVLink telemetry log (message counts and the
// track from the position messages).

interface FlightLogPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 256 * 1024 * 1024;
const MAX_PLOTTED = 8;
const ROW_CAP = 2000;
/** Rows of the track table: the track thinned to about this many. */
const TRACK_ROWS = 500;

type Parsed = { kind: 'ulog'; doc: UlogDoc } | { kind: 'tlog'; doc: MavDoc };
type Tab = 'plot' | 'logs' | 'params' | 'info' | 'messages' | 'track';

const topicKey = (t: UlogTopic) => `${t.name}#${t.multiId}`;

const UlogPlot: React.FC<{ doc: UlogDoc }> = ({ doc }) => {
    const { t } = useTranslation();
    const [topicId, setTopicId] = useState<string>(() => {
        const first = doc.topics.find(x => x.name === 'vehicle_attitude') ?? doc.topics[0];
        return first ? topicKey(first) : '';
    });
    const [chosen, setChosen] = useState<string[]>([]);
    const [query, setQuery] = useState('');
    const topic = doc.topics.find(x => topicKey(x) === topicId);
    const leaves: UlogLeaf[] = useMemo(() => (topic?.leaves ?? []).filter(l => l.path !== 'timestamp'), [topic]);
    const picked = useMemo(() => (chosen.length ? leaves.filter(l => chosen.includes(l.path)) : leaves.slice(0, 1)), [leaves, chosen]);
    const series = useMemo<Series[]>(() => (topic ? picked.slice(0, MAX_PLOTTED).map((l, i) => ({ name: l.path, colorIndex: i, ...leafSeries(doc, topic, l) })) : []), [doc, topic, picked]);
    const needle = query.trim().toLowerCase();
    const topics = needle ? doc.topics.filter(x => x.name.toLowerCase().includes(needle)) : doc.topics;
    const toggle = (path: string) => setChosen(prev => {
        const base = prev.length ? prev : picked.map(l => l.path);
        return base.includes(path) ? base.filter(p => p !== path) : [...base, path].slice(-MAX_PLOTTED);
    });
    return (
        <div className={styles.split}>
            <div className={styles.side}>
                <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('preview.embedded.filterTopics')} aria-label={t('preview.embedded.filterTopics')} className={`vw-field ${styles.search}`} />
                <div className={`vw-scroll ${styles.list}`}>
                    <div className="vw-section">{t('preview.embedded.sec.topics')}</div>
                    {topics.map(x => (
                        <button key={topicKey(x)} type="button" className={`vw-row${topicKey(x) === topicId ? ' is-active' : ''}`} onClick={() => { setTopicId(topicKey(x)); setChosen([]); }}>
                            <span className="vw-row-name">{x.name}{doc.topics.some(o => o !== x && o.name === x.name) ? ` [${x.multiId}]` : ''}</span>
                            <span className="vw-row-count">{x.count}</span>
                        </button>
                    ))}
                    {leaves.length > 0 && <div className="vw-section">{t('preview.embedded.sec.fields')}</div>}
                    {leaves.map(l => {
                        const on = picked.includes(l);
                        const idx = picked.indexOf(l);
                        return (
                            <button key={l.path} type="button" className={`vw-row${on ? '' : ' is-off'}`} aria-pressed={on} onClick={() => toggle(l.path)}>
                                <span className="vw-swatch" style={{ background: on ? seriesColorOf({ name: '', x: [], y: [], colorIndex: idx }, idx) : 'transparent' }} />
                                <span className="vw-row-name">{l.path}</span>
                                <span className="vw-row-count">{l.type.replace('_t', '')}</span>
                            </button>
                        );
                    })}
                </div>
            </div>
            <TimeSeriesPlot series={series} xLabel={t('preview.embedded.timeSeconds')} yLabel="" ariaLabel={topic?.name ?? ''} />
        </div>
    );
};

const FlightLogPreview: React.FC<FlightLogPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const parse = useCallback((bytes: Uint8Array, truncated: boolean): Parsed => (
        filename.toLowerCase().endsWith('.tlog') ? { kind: 'tlog', doc: parseTlog(bytes, truncated) } : { kind: 'ulog', doc: parseUlog(bytes, truncated) }
    ), [filename]);
    const state = useParsedHead<Parsed>(url, MAX_BYTES, parse);
    const [tab, setTab] = useState<Tab | null>(null);
    const [query, setQuery] = useState('');

    const parsed = state.status === 'ready' ? state.value : null;
    const trackSeries = useMemo<Series[]>(() => {
        if (parsed?.kind !== 'tlog') return [];
        const tr = parsed.doc.track;
        return [{ name: parsed.doc.trackFrom, colorIndex: 0, x: tr.map(p => p.lon), y: tr.map(p => p.lat) }];
    }, [parsed]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.embedded.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!parsed) return null;

    const tabs: Tab[] = parsed.kind === 'ulog' ? ['plot', 'logs', 'params', 'info'] : ['messages', ...(parsed.doc.track.length ? ['track' as const] : [])];
    const active: Tab = tab && tabs.includes(tab) ? tab : tabs[0];
    const needle = query.trim().toLowerCase();
    const notes = parsed.doc.notes.concat(state.truncated && !parsed.doc.notes.includes('headOnly') ? ['headOnly'] : []);

    const infoRows: [string, string][] = parsed.kind === 'ulog'
        ? [['version', String(parsed.doc.version)], ['duration', `${num(parsed.doc.durationS, 6)} s`], ['topics', String(parsed.doc.topics.length)], ['dropouts', String(parsed.doc.dropouts)], ...parsed.doc.info]
        : [['packets', String(parsed.doc.packets)], ['duration', `${num(parsed.doc.durationS, 6)} s`], ['mavlink', parsed.doc.versions], ['systems', parsed.doc.systems.join(', ')]];
    const step = parsed.kind === 'tlog' ? Math.max(1, Math.ceil(parsed.doc.track.length / TRACK_ROWS)) : 1;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <Plane size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(parsed.kind === 'ulog' ? 'preview.embedded.format.ulg' : 'preview.embedded.format.tlog')}</span>
                <ViewModeTabs<Tab> active={active} onChange={setTab} items={tabs.map(k => ({ key: k, label: t(`preview.embedded.tab.${k}`) }))} />
            </div>
            {notes.map(n => <div key={n} className="vw-note vw-note--ruled">{t(`preview.embedded.note.${n}`)}</div>)}
            {(active === 'info' || active === 'messages') && (
                <div className={`vw-kv ${styles.summary}`}>
                    {infoRows.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <span className="vw-kv-key">{t(`preview.embedded.k.${k}`, { defaultValue: k })}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            )}
            {parsed.kind === 'ulog' && active === 'plot' && <UlogPlot doc={parsed.doc} />}
            {parsed.kind === 'ulog' && active === 'logs' && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr><th>{t('preview.embedded.col.time')}</th><th>{t('preview.embedded.col.level')}</th><th>{t('preview.embedded.col.message')}</th></tr></thead>
                        <tbody>
                            {parsed.doc.logs.map((l, i) => <tr key={i} className="ui-state-row"><td>{num(l.t, 6)}</td><td>{l.level}</td><td className={styles.text}>{l.text}</td></tr>)}
                        </tbody>
                    </table>
                    {parsed.doc.logs.length === 0 && <StatusPane tone="info">{t('preview.embedded.empty')}</StatusPane>}
                </div>
            )}
            {parsed.kind === 'ulog' && active === 'params' && (
                <>
                    <div className={styles.toolbar}>
                        <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder={t('preview.embedded.filterRows')} aria-label={t('preview.embedded.filterRows')} className={`vw-field ${styles.search}`} />
                    </div>
                    <div className={`vw-scroll ${styles.scroll}`}>
                        <table className="vw-table vw-table--numeric">
                            <thead><tr><th>{t('preview.embedded.col.name')}</th><th>{t('preview.embedded.col.value')}</th></tr></thead>
                            <tbody>
                                {parsed.doc.params.filter(([k]) => !needle || k.toLowerCase().includes(needle)).slice(0, ROW_CAP).map(([k, v]) => (
                                    <tr key={k} className="ui-state-row"><td className={styles.mono}>{k}</td><td>{v}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
            {parsed.kind === 'tlog' && active === 'messages' && (
                <div className={`vw-scroll ${styles.scroll}`}>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr><th>ID</th><th>{t('preview.embedded.col.name')}</th><th>{t('preview.embedded.col.count')}</th><th>{t('preview.embedded.col.rateHz')}</th></tr></thead>
                        <tbody>
                            {parsed.doc.messages.map(m => (
                                <tr key={m.id} className="ui-state-row">
                                    <td>{m.id}</td><td className={styles.mono}>{m.name}</td><td>{m.count}</td>
                                    <td>{m.count > 1 && m.last > m.first ? num((m.count - 1) / (m.last - m.first), 3) : ''}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {parsed.kind === 'tlog' && active === 'track' && (
                <div className={styles.split}>
                    <TimeSeriesPlot series={trackSeries} xLabel={t('preview.embedded.lon')} yLabel={t('preview.embedded.lat')} ariaLabel={t('preview.embedded.tab.track')} />
                    <div className={`vw-scroll ${styles.trackTable}`}>
                        <table className="vw-table vw-table--numeric">
                            <thead><tr><th>{t('preview.embedded.col.time')}</th><th>{t('preview.embedded.lat')}</th><th>{t('preview.embedded.lon')}</th><th>{t('preview.embedded.col.altitude')}</th></tr></thead>
                            <tbody>
                                {parsed.doc.track.filter((_, i) => i % step === 0).map((p, i) => (
                                    <tr key={i} className="ui-state-row"><td>{num(p.t, 6)}</td><td>{p.lat.toFixed(7)}</td><td>{p.lon.toFixed(7)}</td><td>{num(p.alt, 5)}</td></tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

export default FlightLogPreview;
