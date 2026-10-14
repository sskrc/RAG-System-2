import React, { useState, useEffect } from 'react';
import { useEventCallback } from '../../../../hooks/useEventCallback';
import { useTranslation } from 'react-i18next';
import { apiClient, errorMessage } from '../../../../lib/api';
import { Database, Table, AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';
import styles from './DatabasePreview.module.css';

interface DatabasePreviewProps {
    uuid: string;
    shareToken?: string;
}

const DatabasePreview: React.FC<DatabasePreviewProps> = ({ uuid, shareToken }) => {
    const { t } = useTranslation();
    const { sqliteTablesUrl, sqliteTableContentUrl } = useFileUrls({ shareToken });
    const [tables, setTables] = useState<string[]>([]);
    const [selectedTable, setSelectedTable] = useState<string | null>(null);
    const [data, setData] = useState<{ columns: string[], rows: any[][] } | null>(null);
    const [loading, setLoading] = useState(true);
    const [dataLoading, setDataLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const fetchTables = useEventCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await apiClient.get(sqliteTablesUrl(uuid));
            const tableList = res.data?.tables || [];
            setTables(tableList);
            if (tableList.length > 0) {
                handleTableSelect(tableList[0]);
            } else {
                setLoading(false);
            }
        } catch (e) {
            setError(errorMessage(e, t('preview.database.error')));
            setLoading(false);
        }
    });

    useEffect(() => {
        fetchTables();
    }, [uuid, fetchTables]);


    const handleTableSelect = async (table: string) => {
        setSelectedTable(table);
        setDataLoading(true);
        try {
            const res = await apiClient.get(sqliteTableContentUrl(uuid, table));
            setData(res.data);
        } catch (e) {
            setError(errorMessage(e, t('preview.database.error')));
        } finally {
            setDataLoading(false);
            setLoading(false);
        }
    };

    if (loading) {
        return (
            <div className="status-pane status-pane--stacked">
                <Loader2 className={`animate-spin ${styles.loadingSpinner}`} size={32} />
                <span className={styles.readingMessage}>{t('preview.database.reading')}</span>
            </div>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <div className={styles.errorIconBadge}>
                    <AlertCircle size={32} />
                </div>
                <div className={styles.errorText}>
                    {/* No colour of its own: `.status-pane--error` already paints the
                        whole pane `--danger`, and the heading used to restate it as a
                        second, lighter red that only worked on a dark ground. */}
                    <span className={styles.errorTitle}>{t('preview.database.error')}</span>
                    <span className={styles.errorDetail}>{error}</span>
                </div>
                <button
                    onClick={fetchTables}
                    className={`ui-primary-action ${styles.retryButton}`}
                >
                    <RefreshCw size={14} />
                    {t('preview.database.retry')}
                </button>
            </div>
        );
    }

    return (
        <div className="vw-shell vw-shell--row">
            {/* Sidebar (Tables) */}
            <div
                className={`vw-panel vw-panel--left vw-panel--stack ${styles.tablesPanel}`}
                /* `--stack` because the "TABLES (n)" header stays pinned while only
                   the list under it travels, so the scroll and the padding move one
                   level in.

                   The ground is overridden, and that is deliberate. `.vw-panel` is a
                   well - sunken, for a panel the content sits NEXT to - and this one
                   was drawn the other way round: #111 beside a #050505 grid, i.e.
                   raised above it. Taking the class's ground would have reversed
                   which of the two columns reads as the surface, which is a bigger
                   change than the class is worth. Tokens, not the literal, so it
                   still follows the theme.

                   `zIndex` keeps the panel over the content column, which is
                   positioned for the sake of its own loading overlay. */
            >
                <div className={`vw-section ${styles.tablesHeader}`}>
                    <Database size={14} />
                    {t('preview.database.tables', { count: tables.length })}
                </div>
                <div className={`vw-scroll ${styles.tableList}`}>
                    {tables.map(table => (
                        <button
                            key={table}
                            onClick={() => handleTableSelect(table)}
                            className={`vw-row${selectedTable === table ? ' is-active' : ''} ${styles.tableButton}`}
                            style={{
                                /* The selected table is the one being read, so it is
                                   named in the accent; the rest inherit the panel's
                                   ink and are distinguished by `.vw-row`'s hover
                                   instead of by the two greys the handlers used to
                                   swap between. */
                                color: selectedTable === table ? 'var(--accent-primary)' : undefined,
                                fontWeight: selectedTable === table ? 'var(--weight-semibold)' : undefined,
                            }}
                        >
                            <Table size={16} className={styles.tableIcon} style={{
                                opacity: selectedTable === table ? 1 : 0.4,
                                transform: selectedTable === table ? 'scale(1.1)' : 'scale(1)'
                            }} />
                            <span className="vw-row-name">{table}</span>
                        </button>
                    ))}
                    {tables.length === 0 && (
                        <div className="status-pane status-pane--stacked status-pane--padded">
                            <AlertCircle size={32} opacity={0.1} />
                            <span>{t('preview.database.noTables')}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Content area */}
            <div className={styles.contentArea}>
                {dataLoading && (
                    <div
                        className={`status-pane status-pane--overlay ${styles.loadingOverlay}`}
                        /* A scrim over the grid that is already on screen rather than
                           `--filled`, which would hide it: the point is that the
                           previous table is still there, greyed, while the next one
                           loads. `--overlay-scrim` is app chrome dimming app chrome,
                           not a plate over the file's pixels. */
                    >
                        <Loader2 className={`animate-spin ${styles.loadingSpinner}`} size={32} />
                    </div>
                )}

                {data && (
                    <div className={`vw-scroll ${styles.gridScroll}`}>
                        <table className="vw-table vw-table--grid">
                            <thead className={styles.gridHead}>
                                <tr>
                                    {data.columns.map(col => (
                                        <th key={col}>{col}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {data.rows.map((row, i) => (
                                    /* The zebra comes from `.vw-table` (every even row)
                                       and the hover from `.ui-state-row`, which is more
                                       specific than the stripe and so survives it. Both
                                       used to be inline, which is why the row hover was
                                       a pair of JS handlers in the first place. */
                                    <tr key={i} className="ui-state-row">
                                        {row.map((cell, j) => (
                                            <td key={j} className={`ui-text-ellipsis ${styles.gridCell}`}>
                                                {cell === null ? <span className={styles.nullValue}>NULL</span> : String(cell)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                                {data.rows.length === 0 && (
                                    <tr>
                                        <td colSpan={data.columns.length} className={styles.emptyTableCell}>
                                            <div className="status-pane status-pane--stacked">
                                                <div className={styles.emptyTableIconBadge}>
                                                    <Table size={40} opacity={0.1} />
                                                </div>
                                                <span className={styles.emptyTableMessage}>{t('preview.database.emptyTable')}</span>
                                            </div>
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                        {data.rows.length === 100 && (
                            /* The viewer apologising for its own row cap, which is what
                               `.vw-note` is for. `--ruled-top` because the note trails
                               the grid instead of heading it. */
                            <div className={`vw-note vw-note--ruled-top ${styles.rowCapNote}`}>
                                {t('preview.database.firstRows')}
                            </div>
                        )}
                    </div>
                )}
                {!selectedTable && !dataLoading && !error && (
                    <div className="status-pane status-pane--stacked">
                        <Database size={64} opacity={0.05} />
                        <span className={styles.selectTablePrompt}>{t('preview.database.selectTable')}</span>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DatabasePreview;
