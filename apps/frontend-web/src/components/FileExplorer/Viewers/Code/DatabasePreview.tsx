import React, { useState, useEffect } from 'react';
import { useEventCallback } from '../../../../hooks/useEventCallback';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../../lib/api';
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
        } catch (e: any) {
            setError(e.response?.data || e.message);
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
        } catch (e: any) {
            setError(e.response?.data || e.message);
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
                <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(239, 68, 68, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <AlertCircle size={32} />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    <span style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-5)', color: '#fca5a5' }}>{t('preview.database.error')}</span>
                    <span style={{ fontSize: 'var(--text-3)', opacity: 0.8, maxWidth: '400px', lineHeight: 'var(--leading-normal)' }}>{error}</span>
                </div>
                <button
                    onClick={fetchTables}
                    style={{ marginTop: 'var(--space-4)', padding: 'var(--space-4) var(--space-8)', borderRadius: 'var(--radius-2)', background: '#3b82f6', color: '#fff', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', transition: 'all var(--duration-base)', boxShadow: '0 4px 12px rgba(59, 130, 246, 0.3)' }}
                    onMouseOver={(e) => e.currentTarget.style.background = '#2563eb'}
                    onMouseOut={(e) => e.currentTarget.style.background = '#3b82f6'}
                >
                    <RefreshCw size={14} />
                    {t('preview.database.retry')}
                </button>
            </div>
        );
    }

    return (
        <div style={{ height: '100%', width: '100%', display: 'flex', background: '#0a0a0a', overflow: 'hidden' }}>
            {/* Sidebar (Tables) */}
            <div style={{
                width: '240px',
                borderRight: '1px solid var(--border-hairline)',
                display: 'flex',
                flexDirection: 'column',
                background: '#111',
                zIndex: 2,
                boxShadow: '4px 0 10px rgba(0,0,0,0.2)'
            }}>
                <div style={{
                    padding: 'var(--space-7) var(--space-8)',
                    fontSize: 'var(--text-2)',
                    fontWeight: 'var(--weight-bold)',
                    color: '#555',
                    textTransform: 'uppercase',
                    letterSpacing: '0.12em',
                    borderBottom: '1px solid var(--surface-color)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-4)'
                }}>
                    <Database size={14} />
                    {t('preview.database.tables', { count: tables.length })}
                </div>
                <div className="db-sidebar-scrollable" style={{ flex: 1, overflowY: 'auto', padding: 'var(--space-5)' }}>
                    {tables.map(table => (
                        <button
                            key={table}
                            onClick={() => handleTableSelect(table)}
                            style={{
                                width: '100%',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 'var(--space-5)',
                                padding: 'var(--space-5)',
                                border: 'none',
                                borderRadius: 'var(--radius-2)',
                                background: selectedTable === table ? 'rgba(59, 130, 246, 0.12)' : 'transparent',
                                color: selectedTable === table ? '#60a5fa' : '#888',
                                cursor: 'pointer',
                                textAlign: 'left',
                                fontSize: 'var(--text-3)',
                                transition: 'all var(--duration-fast) var(--ease-standard)',
                                marginBottom: 'var(--space-2)',
                                fontWeight: selectedTable === table ? 'var(--weight-semibold)' : 'var(--weight-normal)',
                            }}
                            onMouseOver={(e) => {
                                if (selectedTable !== table) {
                                    e.currentTarget.style.background = 'rgba(255, 255, 255, 0.03)';
                                    e.currentTarget.style.color = '#ccc';
                                }
                            }}
                            onMouseOut={(e) => {
                                if (selectedTable !== table) {
                                    e.currentTarget.style.background = 'transparent';
                                    e.currentTarget.style.color = '#888';
                                }
                            }}
                        >
                            <Table size={16} style={{
                                opacity: selectedTable === table ? 1 : 0.4,
                                transform: selectedTable === table ? 'scale(1.1)' : 'scale(1)',
                                transition: 'transform var(--duration-base)'
                            }} />
                            <span className="ui-text-ellipsis" >{table}</span>
                        </button>
                    ))}
                    {tables.length === 0 && (
                        <div style={{ padding: 'var(--space-12) var(--space-7)', textAlign: 'center', color: '#444', fontSize: 'var(--text-3)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-6)' }}>
                            <AlertCircle size={32} opacity={0.1} />
                            <span>{t('preview.database.noTables')}</span>
                        </div>
                    )}
                </div>
            </div>

            {/* Content area */}
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative', background: '#050505' }}>
                {dataLoading && (
                    <div style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(5, 5, 5, 0.6)',
                        backdropFilter: 'blur(4px)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 10,
                        transition: 'opacity var(--duration-base)'
                    }}>
                        <Loader2 className="animate-spin" size={32} style={{ color: '#3b82f6' }} />
                    </div>
                )}

                {data && (
                    <div className="db-preview-scrollable" style={{ flex: 1, overflow: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, fontSize: 'var(--text-3)', color: '#ccc' }}>
                            <thead style={{ position: 'sticky', top: 0, zIndex: 5 }}>
                                <tr style={{ background: '#111' }}>
                                    {data.columns.map(col => (
                                        <th key={col} style={{
                                            padding: 'var(--space-6) var(--space-7)',
                                            textAlign: 'left',
                                            borderBottom: '1px solid rgba(59, 130, 246, 0.2)',
                                            fontWeight: 'var(--weight-bold)',
                                            color: 'var(--info)',
                                            whiteSpace: 'nowrap',
                                            fontSize: 'var(--text-2)',
                                            textTransform: 'uppercase',
                                            letterSpacing: '0.1em'
                                        }}>
                                            {col}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {data.rows.map((row, i) => (
                                    <tr
                                        key={i}
                                        style={{
                                            background: i % 2 === 0 ? 'transparent' : 'rgba(255, 255, 255, 0.01)',
                                            transition: 'background var(--duration-fast)'
                                        }}
                                        onMouseOver={(e) => e.currentTarget.style.background = 'rgba(255, 255, 255, 0.03)'}
                                        onMouseOut={(e) => e.currentTarget.style.background = i % 2 === 0 ? 'transparent' : 'rgba(255, 255, 255, 0.01)'}
                                    >
                                        {row.map((cell, j) => (
                                            <td key={j} className="ui-text-ellipsis" style={{
                                                padding: 'var(--space-5) var(--space-7)',
                                                maxWidth: '450px',
                                                borderBottom: '1px solid rgba(255, 255, 255, 0.02)',
                                                color: cell === null ? '#555' : '#aaa',
}}>
                                                {cell === null ? <span style={{ color: 'var(--danger)', fontStyle: 'italic', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-medium)' }}>NULL</span> : String(cell)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                                {data.rows.length === 0 && (
                                    <tr>
                                        <td colSpan={data.columns.length} style={{ padding: 'var(--space-12) var(--space-10)', textAlign: 'center', color: '#333' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'var(--space-7)' }}>
                                                <div style={{
                                                    width: '80px',
                                                    height: '80px',
                                                    borderRadius: '50%',
                                                    background: 'rgba(255,255,255,0.02)',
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
                            <div style={{
                                padding: 'var(--space-9)',
                                textAlign: 'center',
                                color: '#444',
                                fontSize: 'var(--text-2)',
                                fontWeight: 'var(--weight-semibold)',
                                borderTop: '1px solid var(--border-hairline)',
                                background: 'transparent',
                                letterSpacing: '0.05em'
                            }}>
                                {t('preview.database.firstRows')}
                            </div>
                        )}
                    </div>
                )}
                {!selectedTable && !dataLoading && !error && (
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#222', gap: 'var(--space-7)' }}>
                        <Database size={64} opacity={0.05} />
                        <span style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', letterSpacing: '0.05em' }}>{t('preview.database.selectTable')}</span>
                    </div>
                )}
            </div>

            <style dangerouslySetInnerHTML={{
                __html: `
                .db-preview-scrollable::-webkit-scrollbar {
                    width: 10px;
                    height: 10px;
                }
                .db-preview-scrollable::-webkit-scrollbar-track {
                    background: transparent;
                }
                .db-preview-scrollable::-webkit-scrollbar-thumb {
                    background: rgba(255, 255, 255, 0.05);
                    border-radius: 5px;
                    border: 2px solid #0a0a0a;
                }
                .db-preview-scrollable::-webkit-scrollbar-thumb:hover {
                    background: rgba(255, 255, 255, 0.1);
                }
                .db-preview-scrollable::-webkit-scrollbar-corner {
                    background: transparent;
                }

                /* Sidebar specific scrollbar */
                .db-sidebar-scrollable::-webkit-scrollbar {
                    width: 4px;
                }
                .db-sidebar-scrollable::-webkit-scrollbar-track {
                    background: transparent;
                }
                .db-sidebar-scrollable::-webkit-scrollbar-thumb {
                    background: rgba(255, 255, 255, 0.03);
                    border-radius: 2px;
                }
            `}} />
        </div>
    );
};

export default DatabasePreview;
