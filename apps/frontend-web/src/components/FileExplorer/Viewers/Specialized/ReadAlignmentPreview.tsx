import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dna } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import {
    COVER_BINS, ReadAlignError, parseBai, parseBam, parseSam, type BaiFile, type ReadFile,
} from './lifeSci/readAlign';
import styles from './ReadAlignmentPreview.module.css';

// Sequence alignments as reads: SAM and BAM (a table of the first reads, the
// coverage along each reference, flag statistics, the header) and the BAI
// index of a BAM (what each reference holds).

interface ReadAlignmentPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 96 * 1024 * 1024;
const PAGE = 200;
const MAPQ_LABELS = ['0', '1-9', '10-19', '20-29', '30-39', '40-49', '50+'];

type Tab = 'reads' | 'coverage' | 'stats' | 'header';
type Loaded = { key: string; read?: ReadFile; bai?: BaiFile; error?: string };

const num = (n: number) => n.toLocaleString();
const pct = (n: number, d: number) => (d > 0 ? `${((100 * n) / d).toFixed(1)}%` : '-');

const CoverageChart: React.FC<{ bins: number[]; length: number }> = ({ bins, length }) => {
    const { t } = useTranslation();
    const max = Math.max(1, ...bins);
    const d = bins.map((v, i) => `M${i} ${100} V${100 - (v / max) * 100} h1 V100 Z`).join('');
    return (
        <div className={styles.chartBox}>
            <svg className={styles.chart} viewBox={`0 0 ${COVER_BINS} 100`} preserveAspectRatio="none" role="img" aria-label={t('preview.lifeSci.coverageLabel')}>
                <path className={styles.bar} d={d} />
            </svg>
            <div className={styles.axis}>
                <span>1</span>
                <span>{t('preview.lifeSci.maxDepth', { count: max })}</span>
                <span>{num(length)}</span>
            </div>
        </div>
    );
};

const ReadView: React.FC<{ file: ReadFile; narrow: boolean }> = ({ file, narrow }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('reads');
    const [page, setPage] = useState(0);
    const [refIdx, setRefIdx] = useState(0);
    const s = file.stats;
    const cover = file.coverage[Math.min(refIdx, file.coverage.length - 1)];
    const pages = Math.max(1, Math.ceil(file.rows.length / PAGE));
    const rows = file.rows.slice(page * PAGE, page * PAGE + PAGE);
    const mqMax = Math.max(1, ...s.mapqBins);
    const items: { key: Tab; label: string }[] = [
        { key: 'reads', label: t('preview.lifeSci.tabReads') },
        { key: 'coverage', label: t('preview.lifeSci.tabCoverage') },
        { key: 'stats', label: t('preview.lifeSci.tabStats') },
        { key: 'header', label: t('preview.lifeSci.tabHeader') },
    ];
    return (
        <>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Dna size={15} />
                <span className="vw-bar-note">
                    {file.kind.toUpperCase()} · {t('preview.lifeSci.readsCount', { count: s.total })} · {t('preview.lifeSci.refsCount', { count: file.refs.length })}
                </span>
                <div className="vw-bar-tabs"><ViewModeTabs active={tab} onChange={setTab} items={items} stretch={narrow} /></div>
            </div>
            {file.truncated && <div className="vw-note vw-note--ruled">{t('preview.lifeSci.truncated')}</div>}
            {tab === 'reads' && (
                <>
                    <div className="vw-scroll">
                        <table className="vw-table">
                            <thead>
                                <tr>
                                    <th>{t('preview.lifeSci.colName')}</th><th>FLAG</th><th>{t('preview.lifeSci.colRef')}</th><th>{t('preview.lifeSci.colPos')}</th>
                                    <th>MAPQ</th><th>CIGAR</th><th>{t('preview.lifeSci.colMate')}</th><th>TLEN</th><th>{t('preview.lifeSci.colSeq')}</th><th>{t('preview.lifeSci.colTags')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r, i) => (
                                    <tr key={`${page}-${i}`} className="vw-row">
                                        <td className={styles.mono}>{r.qname}</td><td>{r.flag}</td><td>{r.rname}</td><td>{r.pos || '-'}</td>
                                        <td>{r.mapq}</td><td className={styles.mono}>{r.cigar}</td>
                                        <td>{r.rnext}{r.pnext ? `:${r.pnext}` : ''}</td><td>{r.tlen}</td>
                                        <td className={`${styles.mono} ${styles.seq} ui-text-ellipsis`} title={r.seq}>{r.seq.length > 60 ? `${r.seq.slice(0, 60)}…` : r.seq}</td>
                                        <td className={`${styles.mono} ${styles.seq} ui-text-ellipsis`} title={r.tags}>{r.tags}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className={`vw-note vw-note--ruled-top ${styles.pager}`}>
                        <button type="button" className="ui-tab-btn" disabled={page === 0} onClick={() => setPage(p => p - 1)}>{t('preview.lifeSci.prev')}</button>
                        <span>{page + 1} / {pages} · {t('preview.lifeSci.firstReads', { count: file.rows.length })}</span>
                        <button type="button" className="ui-tab-btn" disabled={page >= pages - 1} onClick={() => setPage(p => p + 1)}>{t('preview.lifeSci.next')}</button>
                    </div>
                </>
            )}
            {tab === 'coverage' && (
                <div className="vw-scroll">
                    {cover ? (
                        <div className={styles.body}>
                            <select className="vw-field" value={Math.min(refIdx, file.coverage.length - 1)} onChange={e => setRefIdx(Number(e.target.value))} aria-label={t('preview.lifeSci.colRef')}>
                                {file.coverage.map((c, i) => <option key={c.name} value={i}>{c.name} ({t('preview.lifeSci.readsCount', { count: c.reads })})</option>)}
                            </select>
                            {cover.length > 0
                                ? <CoverageChart bins={cover.bins} length={cover.length} />
                                : <div className="vw-note">{t('preview.lifeSci.noRefLength')}</div>}
                            <div className="vw-note">{t('preview.lifeSci.coverageNote')}</div>
                        </div>
                    ) : <StatusPane tone="info">{t('preview.lifeSci.noMapped')}</StatusPane>}
                </div>
            )}
            {tab === 'stats' && (
                <div className="vw-scroll">
                    <div className={styles.body}>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.lifeSci.sTotal')}</span><span className="vw-kv-value">{num(s.total)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sMapped')}</span><span className="vw-kv-value">{num(s.mapped)} ({pct(s.mapped, s.total)})</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sPaired')}</span><span className="vw-kv-value">{num(s.paired)} ({pct(s.paired, s.total)})</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sProper')}</span><span className="vw-kv-value">{num(s.properPair)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sReverse')}</span><span className="vw-kv-value">{num(s.reverse)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sSecondary')}</span><span className="vw-kv-value">{num(s.secondary)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sSupplementary')}</span><span className="vw-kv-value">{num(s.supplementary)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sDuplicate')}</span><span className="vw-kv-value">{num(s.duplicate)}</span>
                            <span className="vw-kv-key">{t('preview.lifeSci.sQcFail')}</span><span className="vw-kv-value">{num(s.qcFail)}</span>
                        </div>
                        <div className="vw-section">MAPQ</div>
                        {s.mapqBins.map((n, i) => (
                            <div key={MAPQ_LABELS[i]} className={styles.histRow}>
                                <span className={styles.histLabel}>{MAPQ_LABELS[i]}</span>
                                <span className={styles.histTrack}><span className={styles.histFill} style={{ width: `${(100 * n) / mqMax}%` }} /></span>
                                <span className={styles.histCount}>{num(n)}</span>
                            </div>
                        ))}
                        <div className="vw-section">{t('preview.lifeSci.references')}</div>
                        <table className="vw-table">
                            <thead><tr><th>{t('preview.lifeSci.colRef')}</th><th>{t('preview.lifeSci.colLength')}</th><th>{t('preview.lifeSci.colReads')}</th></tr></thead>
                            <tbody>
                                {file.refs.slice(0, 500).map(r => (
                                    <tr key={r.name} className="vw-row">
                                        <td>{r.name}</td><td>{r.length ? num(r.length) : '-'}</td>
                                        <td>{num(file.coverage.find(c => c.name === r.name)?.reads ?? 0)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            {tab === 'header' && (
                <div className="vw-scroll"><pre className={styles.pre}>{file.header || t('preview.lifeSci.noHeader')}</pre></div>
            )}
        </>
    );
};

const BaiView: React.FC<{ file: BaiFile; narrow: boolean }> = ({ file, narrow }) => {
    const { t } = useTranslation();
    const max = Math.max(1, ...file.refs.map(r => r.mapped ?? 0));
    const total = file.refs.reduce((n, r) => n + (r.mapped ?? 0), 0);
    return (
        <>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Dna size={15} />
                <span className="vw-bar-note">BAI · {t('preview.lifeSci.refsCount', { count: file.refs.length })} · {t('preview.lifeSci.mappedTotal', { count: total })}</span>
            </div>
            <div className="vw-scroll">
                <table className="vw-table">
                    <thead>
                        <tr><th>#</th><th>{t('preview.lifeSci.baiBins')}</th><th>{t('preview.lifeSci.baiChunks')}</th><th>{t('preview.lifeSci.baiIntervals')}</th><th>{t('preview.lifeSci.sMapped')}</th><th>{t('preview.lifeSci.baiUnmapped')}</th><th aria-hidden="true" /></tr>
                    </thead>
                    <tbody>
                        {file.refs.slice(0, 2000).map((r, i) => (
                            <tr key={i} className="vw-row">
                                <td>{i}</td><td>{r.bins}</td><td>{r.chunks}</td><td>{r.intervals}</td>
                                <td>{r.mapped === null ? '-' : num(r.mapped)}</td><td>{r.unmapped === null ? '-' : num(r.unmapped)}</td>
                                <td><span className={styles.histTrack}><span className={styles.histFill} style={{ width: `${(100 * (r.mapped ?? 0)) / max}%` }} /></span></td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {file.noCoordinate !== null && <div className="vw-note">{t('preview.lifeSci.baiNoCoordinate', { count: file.noCoordinate })}</div>}
                <div className="vw-note">{t('preview.lifeSci.baiNote')}</div>
            </div>
        </>
    );
};

const ReadAlignmentPreview: React.FC<ReadAlignmentPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const [load, setLoad] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                await new Promise(r => setTimeout(r, 0));
                const n = filename.toLowerCase();
                const out: Loaded = { key: loadKey };
                if (n.endsWith('.bai')) out.bai = parseBai(head.bytes);
                else if (n.endsWith('.bam')) out.read = parseBam(head.bytes, head.truncated);
                else out.read = parseSam(new TextDecoder().decode(head.bytes), head.truncated);
                if (!signal.aborted) setLoad(out);
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof ReadAlignError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const cur = useMemo(() => (load && load.key === loadKey ? load : null), [load, loadKey]);
    if (!cur) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.lifeSci.parsing')}</StatusPane></div>;
    if (cur.error) {
        const known = ['notSam', 'notBam', 'notBai', 'empty'].includes(cur.error);
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{known ? t(`preview.lifeSci.err_${cur.error}`) : t('preview.lifeSci.errOther', { message: cur.error })}</StatusPane></div>;
    }
    return (
        <div ref={rootRef} className="vw-shell">
            {cur.read && <ReadView file={cur.read} narrow={narrow} />}
            {cur.bai && <BaiView file={cur.bai} narrow={narrow} />}
        </div>
    );
};

export default ReadAlignmentPreview;
