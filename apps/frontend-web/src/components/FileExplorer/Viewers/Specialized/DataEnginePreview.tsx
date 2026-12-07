import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Database, Eye, Play, Table2 } from 'lucide-react';
import { formatSize } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { dataEngineKind } from './dataEngine/kind';
import { FileTooLargeError, loadWholeFile } from './dataEngine/loadWholeFile';
import { DataEngineError } from './dataEngine/tableSource';
import type { GridCell, GridColumn, GridPage, QueryResult, TableEntry, TableSource } from './dataEngine/tableSource';
import styles from './DataEnginePreview.module.css';

// DuckDB databases, Apache Arrow / Feather tables and Microsoft Access databases in one table viewer: a list of
// tables, a page of rows at a time, and for DuckDB a read-only SQL box. The readers (dataEngine/) hand over a
// TableSource, so this file knows nothing about the formats.

interface DataEnginePreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
    shareParentUuid?: string;
}

const PAGE_SIZE = 100;
const SQL_ROWS = 1000;
/** The readers hold the whole file in memory (DuckDB and Arrow need all of it, Access too). */
const MAX_FILE_BYTES = 256 * 1024 * 1024;

type Tab = 'data' | 'sql' | 'info';

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

const Grid: React.FC<{ columns: GridColumn[]; rows: GridCell[][]; firstRow: number }> = ({ columns, rows, firstRow }) => (
    <table className={`vw-table vw-table--numeric ${styles.grid}`}>
        <thead>
            <tr>
                <th className={styles.rowNumber}>#</th>
                {columns.map((c, i) => (
                    <th key={i}>
                        <span>{c.name}</span>
                        <span className={styles.columnType}>{c.type}</span>
                    </th>
                ))}
            </tr>
        </thead>
        <tbody>
            {rows.map((row, i) => (
                <tr key={i}>
                    <td className={styles.rowNumber}>{firstRow + i + 1}</td>
                    {row.map((cell, j) => (
                        <td key={j} className={`ui-text-ellipsis ${styles.cell}`}>
                            {cell === null ? <span className={styles.nullValue}>NULL</span> : cell}
                        </td>
                    ))}
                </tr>
            ))}
        </tbody>
    </table>
);

const DataEnginePreview: React.FC<DataEnginePreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const contentUrl = urls.contentUrl(fileUuid);
    const kind = dataEngineKind(filename);

    const [source, setSource] = useState<TableSource | null>(null);
    const [error, setError] = useState<{ code: string; detail?: string } | null>(null);
    const [password, setPassword] = useState('');
    const [typed, setTyped] = useState('');
    const [tab, setTab] = useState<Tab>('data');
    const [selected, setSelected] = useState<string | null>(null);
    const [page, setPage] = useState(0);
    const [pageData, setPageData] = useState<GridPage | null>(null);
    const [pageError, setPageError] = useState<string | null>(null);
    const [pageLoading, setPageLoading] = useState(false);
    const [sql, setSql] = useState('');
    const [sqlResult, setSqlResult] = useState<QueryResult | null>(null);
    const [sqlError, setSqlError] = useState<string | null>(null);
    const [running, setRunning] = useState(false);
    const sqlSeed = useRef(false);

    useEffect(() => {
        if (!kind) return;
        const controller = new AbortController();
        let opened: TableSource | null = null;
        let cancelled = false;
        setSource(null);
        setError(null);
        setSelected(null);
        setPage(0);
        setPageData(null);
        setSqlResult(null);
        setSqlError(null);
        sqlSeed.current = false;
        (async () => {
            try {
                const bytes = await loadWholeFile(contentUrl, MAX_FILE_BYTES, controller.signal);
                if (cancelled) return;
                if (kind === 'duckdb') opened = await (await import('./dataEngine/duckdbEngine')).openDuckdb(bytes);
                else if (kind === 'arrow') opened = (await import('./dataEngine/arrowTable')).openArrow(bytes, filename);
                else opened = (await import('./dataEngine/accessTable')).openAccess(bytes, password || undefined);
                if (cancelled) {
                    opened.close();
                    return;
                }
                setSource(opened);
                const first = opened.tables.find((e) => e.group === 'table') ?? opened.tables[0];
                setSelected(first?.id ?? null);
            } catch (e) {
                if (cancelled) return;
                if (e instanceof FileTooLargeError) setError({ code: 'tooLarge' });
                else if (e instanceof DataEngineError) setError({ code: e.code, detail: e.message.includes(': ') ? e.message.split(': ').slice(1).join(': ') : undefined });
                else setError({ code: 'generic', detail: e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => {
            cancelled = true;
            controller.abort();
            opened?.close();
        };
    }, [contentUrl, kind, filename, password]);

    useEffect(() => {
        if (!source || selected === null) return;
        let cancelled = false;
        setPageLoading(true);
        setPageError(null);
        source.readPage(selected, page * PAGE_SIZE, PAGE_SIZE)
            .then((result) => { if (!cancelled) setPageData(result); })
            .catch((e: unknown) => { if (!cancelled) setPageError(e instanceof Error ? e.message : String(e)); })
            .finally(() => { if (!cancelled) setPageLoading(false); });
        return () => { cancelled = true; };
    }, [source, selected, page]);

    // The SQL box starts with a query for the table that is open.
    useEffect(() => {
        if (source?.runSql && selected && !sqlSeed.current) {
            const entry = source.tables.find((e) => e.id === selected);
            if (entry) {
                sqlSeed.current = true;
                const [schema, name] = JSON.parse(entry.id) as [string, string];
                setSql(`SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(name)} LIMIT 100;`);
            }
        }
    }, [source, selected]);

    if (!kind) return <StatusPane tone="error">{t('preview.dataEngine.errors.generic')}</StatusPane>;

    if (error) {
        if (error.code === 'password') {
            return (
                <div className="vw-shell">
                    <form className={`vw-card ${styles.passwordForm}`} onSubmit={(e) => { e.preventDefault(); setPassword(typed); }}>
                        <label htmlFor="data-engine-password">{t('preview.dataEngine.passwordLabel')}</label>
                        <input id="data-engine-password" type="password" className="glass-input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
                        <button type="submit" className="ui-tab-btn is-active">{t('preview.dataEngine.unlock')}</button>
                        {password !== '' && <span className={styles.passwordWrong}>{t('preview.dataEngine.errors.password')}</span>}
                    </form>
                </div>
            );
        }
        const text = t(`preview.dataEngine.errors.${error.code}`, { mb: MAX_FILE_BYTES / 1048576, defaultValue: t('preview.dataEngine.errors.generic') });
        return <StatusPane tone="error">{error.detail && error.code !== 'missingRuntime' ? `${text} (${error.detail})` : text}</StatusPane>;
    }
    if (!source) return <StatusPane tone="loading">{t('preview.dataEngine.reading')}</StatusPane>;

    const runSql = source.runSql?.bind(source);
    const run = () => {
        if (!runSql || running || sql.trim() === '') return;
        setRunning(true);
        setSqlError(null);
        runSql(sql, SQL_ROWS)
            .then(setSqlResult)
            .catch((e: unknown) => { setSqlResult(null); setSqlError(e instanceof Error ? e.message : String(e)); })
            .finally(() => setRunning(false));
    };

    const groups: Array<{ key: TableEntry['group']; entries: TableEntry[] }> = (['table', 'view', 'system'] as const)
        .map((key) => ({ key, entries: source.tables.filter((e) => e.group === key) }))
        .filter((g) => g.entries.length > 0);
    const total = pageData?.total ?? null;
    const totalPages = total === null ? page + 2 : Math.max(1, Math.ceil(total / PAGE_SIZE));
    const tabs: Array<{ key: Tab; label: string }> = [{ key: 'data', label: t('preview.dataEngine.tabData') }];
    if (source.runSql) tabs.push({ key: 'sql', label: t('preview.dataEngine.tabSql') });
    tabs.push({ key: 'info', label: t('preview.dataEngine.tabInfo') });
    const selectedEntry = source.tables.find((e) => e.id === selected);

    return (
        <div className="vw-shell vw-shell--row">
            {kind !== 'arrow' && (
                <div className={`vw-panel vw-panel--left vw-panel--stack ${styles.tablesPanel}`}>
                    <div className={`vw-scroll ${styles.tableList}`}>
                        {source.tables.length === 0 && <StatusPane tone="info" filled={false}>{t('preview.dataEngine.noTables')}</StatusPane>}
                        {groups.map((group) => (
                            <React.Fragment key={group.key}>
                                <div className={`vw-section ${styles.groupHeader}`}>
                                    <Database size={14} />
                                    {t(`preview.dataEngine.group.${group.key}`, { count: group.entries.length })}
                                </div>
                                {group.entries.map((entry) => (
                                    <button
                                        key={entry.id}
                                        className={`vw-row${selected === entry.id ? ' is-active' : ''} ${styles.tableButton}`}
                                        onClick={() => { setSelected(entry.id); setPage(0); setTab('data'); }}
                                    >
                                        <Table2 size={16} />
                                        <span className="vw-row-name">{entry.label}</span>
                                    </button>
                                ))}
                            </React.Fragment>
                        ))}
                    </div>
                </div>
            )}
            <div className={styles.content}>
                <div className="vw-bar">
                    <Database size={16} />
                    <span className="vw-bar-title">{filename}</span>
                    <span className="vw-bar-note">
                        {selectedEntry && total !== null ? t('preview.dataEngine.stats', { rows: total.toLocaleString(), cols: pageData?.columns.length ?? selectedEntry.columnCount ?? 0 }) : ''}
                        {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
                    </span>
                    <div className="vw-bar-actions">
                        <ViewModeTabs active={tab} items={tabs} onChange={setTab} />
                    </div>
                </div>
                {tab === 'data' && (
                    <>
                        <div className={`vw-scroll ${styles.gridScroll}`}>
                            {pageLoading && <StatusPane tone="loading" overlay />}
                            {pageError && <StatusPane tone="error">{pageError}</StatusPane>}
                            {!pageError && pageData && (pageData.rows.length > 0 || pageData.columns.length > 0
                                ? <Grid columns={pageData.columns} rows={pageData.rows} firstRow={page * PAGE_SIZE} />
                                : <StatusPane tone="info" filled={false}>{t('preview.dataEngine.emptyTable')}</StatusPane>)}
                            {!pageData && !pageLoading && !pageError && <StatusPane tone="info" filled={false}>{t('preview.dataEngine.selectTable')}</StatusPane>}
                        </div>
                        {(totalPages > 1) && (
                            <div className={`vw-bar ${styles.pager}`}>
                                <button className="ui-icon-button" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label={t('preview.dataEngine.prevPage')} title={t('preview.dataEngine.prevPage')}>←</button>
                                <span className="vw-bar-note">{page + 1}{total !== null ? ` / ${totalPages}` : ''}</span>
                                <button
                                    className="ui-icon-button"
                                    onClick={() => setPage((p) => p + 1)}
                                    disabled={total === null ? (pageData?.rows.length ?? 0) < PAGE_SIZE : page >= totalPages - 1}
                                    aria-label={t('preview.dataEngine.nextPage')}
                                    title={t('preview.dataEngine.nextPage')}
                                >→</button>
                            </div>
                        )}
                    </>
                )}
                {tab === 'sql' && (
                    <div className={styles.sqlPane}>
                        <div className="vw-notice-bar"><span><Eye size={14} /> {t('preview.dataEngine.readOnly')}</span></div>
                        <textarea
                            className={`glass-input ${styles.sqlInput}`}
                            value={sql}
                            onChange={(e) => setSql(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } }}
                            spellCheck={false}
                            aria-label={t('preview.dataEngine.sqlLabel')}
                            placeholder={t('preview.dataEngine.sqlPlaceholder')}
                        />
                        <div className={styles.sqlActions}>
                            <button className="ui-primary-action" onClick={run} disabled={running || sql.trim() === ''}>
                                <Play size={14} /> {running ? t('preview.dataEngine.running') : t('preview.dataEngine.run')}
                            </button>
                            <span className="vw-bar-note">Ctrl+Enter</span>
                        </div>
                        <div className={`vw-scroll ${styles.gridScroll}`}>
                            {sqlError && <pre className={`vw-code ${styles.sqlError}`}>{sqlError}</pre>}
                            {sqlResult && (
                                <>
                                    <Grid columns={sqlResult.columns} rows={sqlResult.rows} firstRow={0} />
                                    {sqlResult.truncated && <div className="vw-notice-bar"><span>{t('preview.dataEngine.resultTruncated', { count: SQL_ROWS })}</span></div>}
                                    {sqlResult.rows.length === 0 && <StatusPane tone="info" filled={false}>{t('preview.dataEngine.noRows')}</StatusPane>}
                                </>
                            )}
                        </div>
                    </div>
                )}
                {tab === 'info' && (
                    <div className={`vw-scroll ${styles.infoPane}`}>
                        <section className="vw-card">
                            <div className="vw-kv">
                                {source.meta.map(([key, value]) => (
                                    <React.Fragment key={key}>
                                        <span className="vw-kv-key">{t(`preview.dataEngine.meta.${key}`, { defaultValue: key.replace(/^meta:/, '') })}</span>
                                        <span className={styles.kvValue}>{value}</span>
                                    </React.Fragment>
                                ))}
                            </div>
                        </section>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DataEnginePreview;
