import React, { useState, useEffect } from 'react';
import { useEventCallback } from '../../../../hooks/useEventCallback';
import { useTranslation } from 'react-i18next';
import { apiClient, errorMessage } from '../../../../lib/api';
import { Database, Table, AlertCircle, Loader2, RefreshCw } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';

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
                <Loader2 className="animate-spin" size={32} style={{ color: 'var(--info)' }} />
                <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', letterSpacing: '0.02em' }}>{t('preview.database.reading')}</span>
            </div>
        );
    }

    if (error) {
        return (
            <div className="status-pane status-pane--stacked status-pane--padded status-pane--error">
                <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'var(--danger-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <AlertCircle size={32} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    {/* No colour of its own: `.status-pane--error` already paints the
                        whole pane `--danger`, and the heading used to restate it as a
                        second, lighter red that only worked on a dark ground. */}
                    <span style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-5)' }}>{t('preview.database.error')}</span>
                    <span style={{ fontSize: 'var(--text-3)', opacity: 0.8, maxWidth: '400px', lineHeight: 'var(--leading-normal)' }}>{error}</span>
                </div>
                <button
                    onClick={fetchTables}
                    className="ui-primary-action"
                    style={{ marginTop: 'var(--space-4)' }}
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
                className="vw-panel vw-panel--left vw-panel--stack"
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
                style={{ background: 'var(--bg-elevated)', zIndex: 2 }}
            >
                <div className="vw-section" style={{ margin: 0, padding: 'var(--space-7) var(--space-8)', borderBottom: '1px solid var(--border-hairline)' }}>
                    <Database size={14} />
                    {t('preview.database.tables', { count: tables.length })}
                </div>
                <div className="vw-scroll" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-4)' }}>
                    {tables.map(table => (
                        <button
                            key={table}
                            onClick={() => handleTableSelect(table)}
                            className={`vw-row${selectedTable === table ? ' is-active' : ''}`}
                            style={{
                                marginBottom: 'var(--space-2)',
                                /* The selected table is the one being read, so it is
                                   named in the accent; the rest inherit the panel's
                                   ink and are distinguished by `.vw-row`'s hover
                                   instead of by the two greys the handlers used to
                                   swap between. */
                                color: selectedTable === table ? 'var(--accent-primary)' : undefined,
                                fontWeight: selectedTable === table ? 'var(--weight-semibold)' : undefined,
                            }}
                        >
                            <Table size={16} style={{
                                opacity: selectedTable === table ? 1 : 0.4,
                                transform: selectedTable === table ? 'scale(1.1)' : 'scale(1)',
                                transition: 'transform var(--duration-base)'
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
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
                {dataLoading && (
                    <div
                        className="status-pane status-pane--overlay"
                        /* A scrim over the grid that is already on screen rather than
                           `--filled`, which would hide it: the point is that the
                           previous table is still there, greyed, while the next one
                           loads. `--overlay-scrim` is app chrome dimming app chrome,
                           not a plate over the file's pixels. */
                        style={{
                            background: 'var(--overlay-scrim)',
                            backdropFilter: 'blur(4px)',
                            zIndex: 10,
                            transition: 'opacity var(--duration-base)'
                        }}
                    >
                        <Loader2 className="animate-spin" size={32} style={{ color: 'var(--info)' }} />
                    </div>
                )}

                {data && (
                    <div className="vw-scroll" style={{ flex: 1, overflow: 'auto' }}>
                        <table className="vw-table vw-table--grid">
                            <thead style={{ position: 'sticky', top: 0, zIndex: 5 }}>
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
                                            <td key={j} className="ui-text-ellipsis" style={{ maxWidth: '450px' }}>
                                                {cell === null ? <span style={{ color: 'var(--danger)', fontStyle: 'italic', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-medium)' }}>NULL</span> : String(cell)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                                {data.rows.length === 0 && (
                                    <tr>
                                        <td colSpan={data.columns.length} style={{ padding: 'var(--space-12) var(--space-10)' }}>
                                            <div className="status-pane status-pane--stacked">
                                                <div style={{
                                                    width: '80px',
                                                    height: '80px',
                                                    borderRadius: '50%',
                                                    background: 'var(--surface-color)',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center'
                                                }}>
                                                    <Table size={40} opacity={0.1} />
                                                </div>
                                                <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', letterSpacing: '0.02em' }}>{t('preview.database.emptyTable')}</span>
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
                            <div className="vw-note vw-note--ruled-top" style={{ textAlign: 'center' }}>
                                {t('preview.database.firstRows')}
                            </div>
                        )}
                    </div>
                )}
                {!selectedTable && !dataLoading && !error && (
                    <div className="status-pane status-pane--stacked">
                        <Database size={64} opacity={0.05} />
                        <span style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', letterSpacing: '0.05em' }}>{t('preview.database.selectTable')}</span>
                    </div>
                )}
            </div>
        </div>
    );
};

export default DatabasePreview;
