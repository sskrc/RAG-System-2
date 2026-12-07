import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Landmark } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { useArtifact } from './devArtifact/useArtifact';
import { accountTree, formatAmount, parseJournal, type AccountNode } from './ledger/parse';
import styles from './LedgerPreview.module.css';

// Double-entry books (.ledger .hledger): the transactions, the accounts as a tree with their balances,
// and the income and expenses of each month as bars.

interface LedgerPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 3000;
const RAW_LIMIT = 2_000_000;

type Mode = 'transactions' | 'accounts' | 'months' | 'source';

const parse = (bytes: Uint8Array) => parseJournal(new TextDecoder('utf-8').decode(bytes));

const balanceText = (b: Map<string, number>): string =>
    [...b].filter(([, q]) => Math.abs(q) > 1e-9).map(([c, q]) => formatAmount({ q, c })).join(', ') || '0';

const Branch: React.FC<{ node: AccountNode; depth: number }> = ({ node, depth }) => {
    const label = (
        <span className={styles.accountRow}>
            <span className={styles.accountName}>{node.name}</span>
            <span className={styles.accountBalance}>{balanceText(node.balance)}</span>
        </span>
    );
    if (node.children.length === 0) return <div className={styles.leaf}>{label}</div>;
    return (
        <details open={depth < 1}>
            <summary className={styles.summary}>{label}</summary>
            <div className={styles.nested}>{node.children.map(c => <Branch key={c.full} node={c} depth={depth + 1} />)}</div>
        </details>
    );
};

const LedgerPreview: React.FC<LedgerPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const state = useArtifact(url, MAX_BYTES, parse);
    const [mode, setMode] = useState<Mode>('transactions');
    const [filter, setFilter] = useState('');
    const [open, setOpen] = useState<number | null>(null);

    const journal = state.status === 'ready' ? state.value : null;
    const tree = useMemo(() => (journal ? accountTree(journal) : []), [journal]);
    const rows = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        return (journal?.transactions ?? []).filter(x => !needle || x.description.toLowerCase().includes(needle) || x.postings.some(p => p.account.toLowerCase().includes(needle)));
    }, [journal, filter]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.smallFormats.ledger.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!journal) return null;

    const peak = Math.max(1, ...journal.months.flatMap(m => [m.income, m.expense]));
    const unbalanced = journal.transactions.filter(x => x.unbalanced).length;
    const dates = journal.transactions.map(x => x.date).filter(d => !d.startsWith('????')).sort();
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <Landmark size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.smallFormats.ledger.summary', { transactions: journal.transactions.length, accounts: journal.accounts.size })}
                    {dates.length > 0 ? ` · ${dates[0]} – ${dates[dates.length - 1]}` : ''}
                </span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={mode}
                        onChange={setMode}
                        items={[
                            { key: 'transactions', label: t('preview.smallFormats.ledger.tabs.transactions') },
                            { key: 'accounts', label: t('preview.smallFormats.ledger.tabs.accounts') },
                            { key: 'months', label: t('preview.smallFormats.ledger.tabs.months') },
                            { key: 'source', label: t('preview.smallFormats.source') },
                        ]}
                    />
                </div>
            </div>
            {state.truncated && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.truncated')}</div>}
            {unbalanced > 0 && <div className="vw-note vw-note--ruled">{t('preview.smallFormats.ledger.unbalanced', { n: unbalanced })}</div>}
            {mode === 'transactions' && (
                <div className="vw-scroll">
                    <div className="vw-note vw-note--ruled">
                        <input type="search" className="vw-field" value={filter} onChange={e => { setFilter(e.target.value); setOpen(null); }} placeholder={t('preview.smallFormats.ledger.filter')} aria-label={t('preview.smallFormats.ledger.filter')} />
                    </div>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>
                            <th>{t('preview.smallFormats.ledger.col.date')}</th>
                            <th />
                            <th>{t('preview.smallFormats.ledger.col.description')}</th>
                            <th>{t('preview.smallFormats.ledger.col.postings')}</th>
                        </tr></thead>
                        <tbody>
                            {rows.slice(0, MAX_ROWS).map(x => (
                                <React.Fragment key={x.line}>
                                    <tr className={x.unbalanced ? styles.unbalancedRow : undefined}>
                                        <td className={styles.date}>{x.date}</td>
                                        <td>{x.status}</td>
                                        <td className={styles.desc}>
                                            <button type="button" className="ui-plain-button" aria-expanded={open === x.line} onClick={() => setOpen(open === x.line ? null : x.line)}>
                                                {x.code ? `(${x.code}) ` : ''}{x.description || '—'}
                                            </button>
                                        </td>
                                        <td>{x.postings.length}</td>
                                    </tr>
                                    {open === x.line && (
                                        <tr>
                                            <td colSpan={4} className={styles.detail}>
                                                {x.postings.map((p, i) => (
                                                    <div key={i} className={styles.posting}>
                                                        <span className={styles.postingAccount}>{p.account}</span>
                                                        <span className={`${styles.postingAmount} ${p.inferred ? styles.inferred : ''}`}>
                                                            {p.amount ? formatAmount(p.amount) : ''}{p.cost ? ` @ ${formatAmount({ q: p.cost.q / (p.amount?.q || 1), c: p.cost.c })}` : ''}
                                                        </span>
                                                    </div>
                                                ))}
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                    {rows.length > MAX_ROWS && <div className="vw-note">{t('preview.smallFormats.rowsShown', { shown: MAX_ROWS, total: rows.length })}</div>}
                </div>
            )}
            {mode === 'accounts' && <div className={`vw-scroll ${styles.tree}`}>{tree.map(n => <Branch key={n.full} node={n} depth={0} />)}</div>}
            {mode === 'months' && (
                <div className={`vw-scroll ${styles.months}`}>
                    {journal.months.length === 0 ? <StatusPane tone="info">{t('preview.smallFormats.ledger.noMonths')}</StatusPane> : (
                        <>
                            <div className={styles.legend}>
                                <span className={styles.keyIncome}>{t('preview.smallFormats.ledger.income')}</span>
                                <span className={styles.keyExpense}>{t('preview.smallFormats.ledger.expense')}</span>
                                {journal.barCommodity && <span className="vw-bar-note">{journal.barCommodity}</span>}
                            </div>
                            {journal.months.map(m => (
                                <div key={m.month} className={styles.month}>
                                    <span className={styles.monthLabel}>{m.month}</span>
                                    <span className={styles.bars}>
                                        <span className={styles.barRow}><span className={styles.income} style={{ width: `${(m.income / peak) * 100}%` }} /><span className={styles.value}>{m.income.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span></span>
                                        <span className={styles.barRow}><span className={styles.expense} style={{ width: `${(m.expense / peak) * 100}%` }} /><span className={styles.value}>{m.expense.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span></span>
                                    </span>
                                    <span className={`${styles.net} ${m.income - m.expense < 0 ? styles.loss : ''}`}>{(m.income - m.expense).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
                                </div>
                            ))}
                        </>
                    )}
                </div>
            )}
            {mode === 'source' && <pre className={`vw-code ${styles.source}`}>{journal.raw.length > RAW_LIMIT ? `${journal.raw.slice(0, RAW_LIMIT)}\n…` : journal.raw}</pre>}
        </div>
    );
};

export default LedgerPreview;
