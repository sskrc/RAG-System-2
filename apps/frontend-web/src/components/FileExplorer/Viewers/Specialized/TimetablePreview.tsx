import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TrainFront } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { PAPER } from '../Common/viewerPalette';
import RawText from './hobbyData/RawText';
import { formatClock, parseOudia, type OudStop, type OudiaData, type OudTrain, type OudType } from './hobbyData/oudia';
import { buildDiagram } from './hobbyData/oudiaDiagram';
import { decodeText } from './hobbyData/text';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';
import styles from './TimetablePreview.module.css';

// OuDia / OuDiaSecond railway timetables: the stop table for each direction
// and the train graph (time across, stations down, a line per train in the
// colour its type has in the file).

interface TimetablePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Tab = 'table' | 'graph' | 'raw';
type Direction = 'down' | 'up';

const PAGE = 30;
const ZOOMS = [80, 160, 320, 640];
const ROW_H = 24;
const LABEL_W = 120;
const TOP_H = 28;
const DASH: Readonly<Record<string, string>> = {
    SenStyle_Hasen: '6 4',
    SenStyle_Tensen: '1.5 3',
    SenStyle_Ittensasen: '8 3 1.5 3',
};

const Cell: React.FC<{ stop: OudStop | undefined; passMark: string }> = ({ stop, passMark }) => {
    if (!stop || stop.kind === 0) return <td className={`${styles.cell} ${styles.empty}`} />;
    if (stop.kind === 3) return <td className={styles.empty}>{'╳'}</td>;
    if (stop.kind === 2) return <td className={`${styles.cell} ${styles.pass}`}>{stop.dep === null ? passMark : formatClock(stop.dep)}</td>;
    if (stop.arr !== null && stop.dep !== null && stop.arr !== stop.dep) {
        return (
            <td className={`${styles.cell} ${styles.time}`}>
                <span className={styles.arr}>{formatClock(stop.arr)}</span>
                <span>{formatClock(stop.dep)}</span>
            </td>
        );
    }
    const t = stop.dep ?? stop.arr;
    return <td className={`${styles.cell} ${styles.time}`}>{t === null ? '•' : formatClock(t)}</td>;
};

const TimetablePreview: React.FC<TimetablePreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<OudiaData>(props, parseOudia);
    const [tab, setTab] = useState<Tab>('table');
    const [diaIndex, setDiaIndex] = useState(0);
    const [direction, setDirection] = useState<Direction>('down');
    const [page, setPage] = useState(0);
    const [zoom, setZoom] = useState(1);
    const bytes = state.status === 'ready' ? state.bytes : null;
    const decode = useCallback(() => (bytes ? decodeText(bytes, 'shift_jis') : ''), [bytes]);

    const data = state.status === 'ready' ? state.data : null;
    const dia = data ? data.dias[Math.min(diaIndex, data.dias.length - 1)] : undefined;
    const stationCount = data?.stations.length ?? 0;
    const diagram = useMemo(
        () => (data && dia && tab === 'graph' ? buildDiagram(dia, stationCount, ZOOMS[zoom], ROW_H) : null),
        [data, dia, tab, zoom, stationCount],
    );

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    if (!data || !dia) return <StatusPane tone="error">{t('preview.hobbyData.errors.empty')}</StatusPane>;

    const trains: OudTrain[] = direction === 'down' ? dia.down : dia.up;
    const totalPages = Math.max(1, Math.ceil(trains.length / PAGE));
    const safePage = Math.min(page, totalPages - 1);
    const shown = trains.slice(safePage * PAGE, (safePage + 1) * PAGE);
    // The up direction is written in travel order: its first stop is the last station.
    const rows = direction === 'down' ? data.stations : [...data.stations].reverse();
    const typeOf = (i: number): OudType | undefined => data.types[i];
    const usedTypes = data.types.map((ty, i) => ({ ty, i, n: [...dia.down, ...dia.up].filter(tr => tr.type === i).length })).filter(x => x.n > 0);

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <TrainFront size={16} />
                <span className="vw-bar-title">{data.title || props.filename}</span>
                <span className="vw-bar-note">
                    {t('preview.hobbyData.oud.stats', { stations: stationCount, down: dia.down.length, up: dia.up.length })} {'·'} {data.version}
                </span>
                <div className="vw-bar-actions">
                    {data.dias.length > 1 && (
                        <select className="vw-field" value={diaIndex} aria-label={t('preview.hobbyData.oud.dia')} onChange={e => { setDiaIndex(Number(e.target.value)); setPage(0); }}>
                            {data.dias.map((d, i) => <option key={i} value={i}>{d.name || `Dia ${i + 1}`}</option>)}
                        </select>
                    )}
                    {tab === 'table' && (
                        <ViewModeTabs
                            active={direction}
                            onChange={d => { setDirection(d); setPage(0); }}
                            items={[
                                { key: 'down', label: t('preview.hobbyData.oud.down') },
                                { key: 'up', label: t('preview.hobbyData.oud.up') },
                            ]}
                        />
                    )}
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'table', label: t('preview.hobbyData.oud.table') },
                            { key: 'graph', label: t('preview.hobbyData.oud.graph') },
                            { key: 'raw', label: t('preview.hobbyData.raw') },
                        ]}
                    />
                </div>
            </div>
            {tab === 'raw' && <RawText decode={decode} />}
            {tab === 'table' && (
                <>
                    <div className={`vw-scroll ${styles.tableScroll}`}>
                        <table className={`vw-table ${styles.timetable}`}>
                            <thead>
                                <tr>
                                    <th className={`${styles.cell} ${styles.stationCol}`}>{t('preview.hobbyData.oud.station')}</th>
                                    {shown.map((tr, i) => {
                                        const ty = typeOf(tr.type);
                                        return (
                                            <th key={i} className={`${styles.cell} ${styles.trainHead}`} style={ty?.lineColor ? { borderBottomColor: ty.lineColor } : undefined} title={ty?.name}>
                                                <div>{tr.number}</div>
                                                <div className={styles.typeName}>{ty?.short || ty?.name}</div>
                                                {tr.name && <div className={styles.typeName}>{tr.name}</div>}
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((station, r) => (
                                    <tr key={r}>
                                        <th className={`${styles.cell} ${styles.stationCol} ${station.main ? styles.mainStation : ''}`}>{station.name}</th>
                                        {shown.map((tr, c) => <Cell key={c} stop={tr.stops[r]} passMark={t('preview.hobbyData.oud.pass')} />)}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className={`vw-bar vw-bar--bottom ${styles.pager}`}>
                        <button type="button" className="ui-icon-button" disabled={safePage === 0} aria-label={t('preview.hobbyData.prevPage')} title={t('preview.hobbyData.prevPage')} onClick={() => setPage(safePage - 1)}>{'←'}</button>
                        <span className="vw-bar-note">{safePage + 1} / {totalPages} {'·'} {t('preview.hobbyData.oud.trains', { n: trains.length })}</span>
                        <button type="button" className="ui-icon-button" disabled={safePage >= totalPages - 1} aria-label={t('preview.hobbyData.nextPage')} title={t('preview.hobbyData.nextPage')} onClick={() => setPage(safePage + 1)}>{'→'}</button>
                    </div>
                </>
            )}
            {tab === 'graph' && diagram && (
                <div className={styles.graphWrap}>
                    <div className={styles.graphControls}>
                        <span>{t('preview.hobbyData.oud.zoom')}</span>
                        {ZOOMS.map((_, i) => (
                            <button key={i} type="button" className="ui-icon-button" aria-pressed={zoom === i} onClick={() => setZoom(i)}>{`×${i + 1}`}</button>
                        ))}
                        <span className={styles.legend}>
                            {usedTypes.map(({ ty, i, n }) => (
                                <span key={i} className={styles.legendItem}>
                                    <span className={styles.swatch} style={{ background: ty.lineColor || PAPER.ink }} />
                                    {ty.name} ({n})
                                </span>
                            ))}
                        </span>
                    </div>
                    <div className={`vw-scroll ${styles.graphScroll}`}>
                        <div className={styles.graphRow} style={{ background: PAPER.bg }}>
                            <svg className={styles.labels} width={LABEL_W} height={TOP_H + (stationCount - 1) * ROW_H + 12} aria-hidden="true">
                                {data.stations.map((s, i) => (
                                    <text key={i} x={LABEL_W - 6} y={TOP_H + i * ROW_H + 4} textAnchor="end" fill={s.main ? PAPER.ink : PAPER.inkSoft} className={styles.stationLabel}>{s.name}</text>
                                ))}
                            </svg>
                            <svg
                                className={styles.plot}
                                width={(diagram.maxHour - diagram.minHour) * ZOOMS[zoom] + 20}
                                height={TOP_H + (stationCount - 1) * ROW_H + 12}
                                role="img"
                                aria-label={t('preview.hobbyData.oud.graph')}
                            >
                                <g transform={`translate(8 ${TOP_H})`}>
                                    {Array.from({ length: diagram.maxHour - diagram.minHour + 1 }, (_, h) => (
                                        <g key={h}>
                                            <line x1={h * ZOOMS[zoom]} x2={h * ZOOMS[zoom]} y1={-8} y2={(stationCount - 1) * ROW_H} stroke={PAPER.rule} />
                                            <text x={h * ZOOMS[zoom] + 3} y={-12} fill={PAPER.inkMuted} className={styles.hourLabel}>{(diagram.minHour + h) % 24}</text>
                                        </g>
                                    ))}
                                    {data.stations.map((s, i) => (
                                        <line key={i} x1={0} x2={(diagram.maxHour - diagram.minHour) * ZOOMS[zoom]} y1={i * ROW_H} y2={i * ROW_H} stroke={PAPER.rule} strokeWidth={s.main ? 1.5 : 0.75} />
                                    ))}
                                    {[...diagram.byType].map(([type, d]) => {
                                        const ty = typeOf(type);
                                        return (
                                            <path
                                                key={type}
                                                d={d}
                                                fill="none"
                                                stroke={ty?.lineColor || PAPER.ink}
                                                strokeWidth={ty?.bold ? 2 : 1}
                                                strokeDasharray={ty ? DASH[ty.style] : undefined}
                                            />
                                        );
                                    })}
                                </g>
                            </svg>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default TimetablePreview;
