import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Landmark } from 'lucide-react';
import ViewModeTabs from '../../Common/ViewModeTabs';
import RawText from './RawText';
import { balanceSeries, monthlyTotals, sumOf, type BalancePoint, type FinAccount, type FinanceData, type MonthTotal } from './finance';
import styles from './FinanceView.module.css';

interface FinanceViewProps {
    data: FinanceData;
    filename: string;
    /** Null for a binary file (GnuCash is gzip): there is no text to show. */
    decode: (() => string) | null;
}

type Tab = 'txns' | 'balance' | 'months' | 'raw';

const PAGE = 200;
const W = 720;
const H = 280;
const PAD = { l: 64, r: 16, t: 14, b: 28 };

function formatterFor(currency: string): (n: number) => string {
    if (/^[A-Z]{3}$/.test(currency)) {
        try {
            const f = new Intl.NumberFormat(undefined, { style: 'currency', currency });
            return n => f.format(n);
        } catch { /* a commodity that merely looks like a currency code */ }
    }
    const f = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
    return n => (currency ? `${f.format(n)} ${currency}` : f.format(n));
}

const dayNumber = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / 86400000;

/** Round tick values over [lo, hi]. */
function ticks(lo: number, hi: number, count = 5): number[] {
    if (hi === lo) return [lo];
    const raw = (hi - lo) / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw;
    const out: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v / step) * step);
    return out;
}

const compact = (n: number) => new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);

const BalanceChart: React.FC<{ points: BalancePoint[]; fmt: (n: number) => string; relative: boolean }> = ({ points, fmt, relative }) => {
    const { t } = useTranslation();
    if (points.length === 0) return <div className={styles.empty}>{t('preview.hobbyData.fin.noData')}</div>;
    const xs = points.map(p => dayNumber(p.date));
    const x0 = xs[0];
    const x1 = Math.max(xs[xs.length - 1], x0 + 1);
    const values = points.map(p => p.balance);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi === lo) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
    const sy = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    // A balance holds until the next transaction: draw it as steps.
    let d = '';
    points.forEach((p, i) => {
        const x = sx(xs[i]);
        d += i === 0 ? `M${x} ${sy(p.balance)}` : `H${x}V${sy(p.balance)}`;
    });
    d += `H${sx(x1)}`;
    const yTicks = ticks(lo, hi);
    const xLabels = [0, 0.5, 1].map(f => Math.round(x0 + (x1 - x0) * f));
    const dateOf = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);
    return (
        <div>
            <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('preview.hobbyData.fin.balance')}>
                {yTicks.map(v => (
                    <g key={v}>
                        <line className={styles.grid} x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} />
                        <text className={styles.axis} x={PAD.l - 6} y={sy(v) + 4} textAnchor="end">{compact(v)}</text>
                    </g>
                ))}
                {lo < 0 && hi > 0 && <line className={styles.zero} x1={PAD.l} x2={W - PAD.r} y1={sy(0)} y2={sy(0)} />}
                {xLabels.map((n, i) => (
                    <text key={n} className={styles.axis} x={sx(n)} y={H - 8} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>{dateOf(n)}</text>
                ))}
                <path className={styles.line} d={d} />
                {points.length <= 80 && points.map((p, i) => (
                    <circle key={i} className={styles.dot} cx={sx(xs[i])} cy={sy(p.balance)} r={2.5}><title>{`${p.date}: ${fmt(p.balance)}`}</title></circle>
                ))}
            </svg>
            <div className={styles.caption}>{relative ? t('preview.hobbyData.fin.relative') : t('preview.hobbyData.fin.absolute')}</div>
        </div>
    );
};

const MonthChart: React.FC<{ months: MonthTotal[] }> = ({ months }) => {
    const { t } = useTranslation();
    const shown = months.slice(-36);
    if (shown.length === 0) return <div className={styles.empty}>{t('preview.hobbyData.fin.noData')}</div>;
    const hi = Math.max(...shown.map(m => Math.max(m.income, m.expense)), 1);
    const slot = (W - PAD.l - PAD.r) / shown.length;
    const bar = Math.max(2, Math.min(18, slot / 2.6));
    const sy = (v: number) => PAD.t + (1 - v / hi) * (H - PAD.t - PAD.b);
    const yTicks = ticks(0, hi);
    const every = Math.ceil(shown.length / 12);
    return (
        <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('preview.hobbyData.fin.months')}>
            {yTicks.map(v => (
                <g key={v}>
                    <line className={styles.grid} x1={PAD.l} x2={W - PAD.r} y1={sy(v)} y2={sy(v)} />
                    <text className={styles.axis} x={PAD.l - 6} y={sy(v) + 4} textAnchor="end">{compact(v)}</text>
                </g>
            ))}
            {shown.map((m, i) => {
                const cx = PAD.l + slot * (i + 0.5);
                return (
                    <g key={m.month}>
                        <rect className={styles.income} x={cx - bar} y={sy(m.income)} width={bar} height={Math.max(0, sy(0) - sy(m.income))}><title>{`${m.month} +${m.income.toFixed(2)}`}</title></rect>
                        <rect className={styles.expense} x={cx} y={sy(m.expense)} width={bar} height={Math.max(0, sy(0) - sy(m.expense))}><title>{`${m.month} -${m.expense.toFixed(2)}`}</title></rect>
                        {i % every === 0 && <text className={styles.axis} x={cx} y={H - 8} textAnchor="middle">{m.month.slice(2)}</text>}
                    </g>
                );
            })}
        </svg>
    );
};

const FinanceView: React.FC<FinanceViewProps> = ({ data, filename, decode }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('txns');
    const [accIndex, setAccIndex] = useState(0);
    const [page, setPage] = useState(0);
    const acc: FinAccount = data.accounts[Math.min(accIndex, data.accounts.length - 1)];
    const fmt = useMemo(() => formatterFor(acc.currency), [acc.currency]);
    const sorted = useMemo(() => [...acc.txns].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), [acc]);
    const running = useMemo(() => {
        const out: number[] = [];
        let bal = acc.base ?? 0;
        for (const tx of sorted) { bal += tx.amount; out.push(bal); }
        return out;
    }, [acc, sorted]);
    const series = useMemo(() => balanceSeries(acc), [acc]);
    const months = useMemo(() => monthlyTotals(acc), [acc]);
    const income = useMemo(() => acc.txns.reduce((s, tx) => s + (tx.amount > 0 ? tx.amount : 0), 0), [acc]);
    const expense = useMemo(() => acc.txns.reduce((s, tx) => s + (tx.amount < 0 ? -tx.amount : 0), 0), [acc]);
    const end = (acc.base ?? 0) + sumOf(acc);
    const decodeRaw = useCallback(() => (decode ? decode() : ''), [decode]);
    const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE));
    const safePage = Math.min(page, totalPages - 1);
    const items: Array<{ key: Tab; label: string }> = [
        { key: 'txns', label: t('preview.hobbyData.fin.txns') },
        { key: 'balance', label: t('preview.hobbyData.fin.balance') },
        { key: 'months', label: t('preview.hobbyData.fin.months') },
        ...(decode ? [{ key: 'raw' as Tab, label: t('preview.hobbyData.raw') }] : []),
    ];

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Landmark size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{data.format}</span>
                <div className="vw-bar-actions">
                    {data.accounts.length > 1 && (
                        <select className={`vw-field ${styles.accountSelect}`} value={accIndex} aria-label={t('preview.hobbyData.fin.account')} onChange={e => { setAccIndex(Number(e.target.value)); setPage(0); }}>
                            {data.accounts.map((a, i) => <option key={a.id} value={i}>{`${a.name} (${a.txns.length})`}</option>)}
                        </select>
                    )}
                    <ViewModeTabs active={tab} onChange={setTab} items={items} />
                </div>
            </div>
            {tab === 'raw' && <RawText decode={decodeRaw} />}
            {tab !== 'raw' && (
                <div className={`vw-scroll ${styles.page}`}>
                    <div className={styles.summary}>
                        <div className={styles.stat}><span>{t('preview.hobbyData.fin.period')}</span><strong className={styles.statValue}>{sorted[0]?.date} {'–'} {sorted[sorted.length - 1]?.date}</strong></div>
                        <div className={styles.stat}><span>{t('preview.hobbyData.fin.count')}</span><strong className={styles.statValue}>{acc.txns.length.toLocaleString()}</strong></div>
                        <div className={styles.stat}><span>{t('preview.hobbyData.fin.in')}</span><strong className={`${styles.statValue} ${styles.plus}`}>{fmt(income)}</strong></div>
                        <div className={styles.stat}><span>{t('preview.hobbyData.fin.out')}</span><strong className={`${styles.statValue} ${styles.minus}`}>{fmt(expense)}</strong></div>
                        <div className={styles.stat}><span>{acc.base === null ? t('preview.hobbyData.fin.net') : t('preview.hobbyData.fin.endBalance')}</span><strong className={styles.statValue}>{fmt(end)}</strong></div>
                    </div>
                    {tab === 'txns' && (
                        <>
                            <table className="vw-table vw-table--numeric">
                                <thead>
                                    <tr>
                                        <th>{t('preview.hobbyData.fin.date')}</th>
                                        <th>{t('preview.hobbyData.fin.payee')}</th>
                                        <th>{t('preview.hobbyData.fin.memo')}</th>
                                        <th>{t('preview.hobbyData.fin.amount')}</th>
                                        <th>{acc.base === null ? t('preview.hobbyData.fin.cumulative') : t('preview.hobbyData.fin.balance')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {sorted.slice(safePage * PAGE, (safePage + 1) * PAGE).map((tx, i) => {
                                        const n = safePage * PAGE + i;
                                        return (
                                            <tr key={n}>
                                                <td className={styles.nowrap}>{tx.date}</td>
                                                <td>{tx.payee}</td>
                                                <td className={styles.memo}>{tx.memo}{tx.category && <span className={styles.category}>{tx.category}</span>}</td>
                                                <td className={`${styles.nowrap} ${tx.amount < 0 ? styles.minus : styles.plus}`}>{fmt(tx.amount)}</td>
                                                <td className={styles.nowrap}>{fmt(running[n])}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            {totalPages > 1 && (
                                <div className={styles.pager}>
                                    <button type="button" className="ui-icon-button" disabled={safePage === 0} aria-label={t('preview.hobbyData.prevPage')} title={t('preview.hobbyData.prevPage')} onClick={() => setPage(safePage - 1)}>{'←'}</button>
                                    <span>{safePage + 1} / {totalPages}</span>
                                    <button type="button" className="ui-icon-button" disabled={safePage >= totalPages - 1} aria-label={t('preview.hobbyData.nextPage')} title={t('preview.hobbyData.nextPage')} onClick={() => setPage(safePage + 1)}>{'→'}</button>
                                </div>
                            )}
                        </>
                    )}
                    {tab === 'balance' && <BalanceChart points={series} fmt={fmt} relative={acc.base === null} />}
                    {tab === 'months' && (
                        <>
                            <MonthChart months={months} />
                            <div className={styles.legendRow}>
                                <span className={styles.legendIncome}>{t('preview.hobbyData.fin.in')}</span>
                                <span className={styles.legendExpense}>{t('preview.hobbyData.fin.out')}</span>
                            </div>
                            <table className="vw-table vw-table--numeric">
                                <thead>
                                    <tr>
                                        <th>{t('preview.hobbyData.fin.month')}</th>
                                        <th>{t('preview.hobbyData.fin.in')}</th>
                                        <th>{t('preview.hobbyData.fin.out')}</th>
                                        <th>{t('preview.hobbyData.fin.net')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {months.map(m => (
                                        <tr key={m.month}>
                                            <td>{m.month}</td>
                                            <td className={styles.plus}>{fmt(m.income)}</td>
                                            <td className={styles.minus}>{fmt(m.expense)}</td>
                                            <td>{fmt(m.income - m.expense)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </>
                    )}
                </div>
            )}
        </div>
    );
};

export default FinanceView;
