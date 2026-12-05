import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BarChart3 } from 'lucide-react';
import { apiFetch } from '../../../../lib/api';
import { formatSize } from '../../../../utils/fileUtils';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import type { TableauDatasource, TableauWorkbook } from './tableau/tableau';
import styles from './TableauPreview.module.css';

// Tableau workbook (.twb / .twbx): an information view of what the workbook is
// made of (data sources and their fields, calculated fields with formulas,
// worksheets, dashboards). The workbook is not rendered.

interface TableauPreviewProps {
    fileUuid: string;
    filename: string;
    fileSizeBytes?: number;
    shareToken?: string;
}

const FIELD_STEP = 200;
const MAX_FILE_BYTES = 256 * 1024 * 1024;

const DatasourceCard: React.FC<{ ds: TableauDatasource }> = ({ ds }) => {
    const { t } = useTranslation();
    const [calcOnly, setCalcOnly] = useState(false);
    const [limit, setLimit] = useState(FIELD_STEP);
    const calcCount = ds.fields.filter(f => f.formula).length;
    const list = calcOnly ? ds.fields.filter(f => f.formula) : ds.fields;
    return (
        <div className={styles.card}>
            <div>
                <div className={styles.cardTitle}>{ds.isParameters ? t('preview.dataTable.tableau.parameters') : ds.caption}</div>
                {ds.caption !== ds.name && !ds.isParameters && <div className={styles.sub}>{ds.name}</div>}
            </div>
            {ds.connections.map((c, i) => (
                <div key={i} className="vw-kv">
                    <span className="vw-kv-key">{t('preview.dataTable.tableau.connection')}</span>
                    <span className="vw-kv-value">{c.cls}</span>
                    {c.details.map(([k, v]) => (
                        <React.Fragment key={k}>
                            <span className="vw-kv-key">{t(`preview.dataTable.tableau.detail.${k}`, { defaultValue: k })}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
            ))}
            {ds.fields.length > 0 && (
                <>
                    <div className={styles.sub}>
                        {t('preview.dataTable.tableau.fieldCount', { n: ds.fields.length })}
                        {calcCount > 0 ? ` · ${t('preview.dataTable.tableau.calcCount', { n: calcCount })}` : ''}
                    </div>
                    {calcCount > 0 && (
                        <button
                            type="button"
                            className={`ui-icon-button ${styles.toggle}`}
                            aria-pressed={calcOnly}
                            aria-label={t('preview.dataTable.tableau.calcOnly')}
                            title={t('preview.dataTable.tableau.calcOnly')}
                            onClick={() => { setCalcOnly(v => !v); setLimit(FIELD_STEP); }}
                        >
                            {t('preview.dataTable.tableau.calcOnly')}
                        </button>
                    )}
                    <table className="vw-table">
                        <thead>
                            <tr>
                                <th>{t('preview.dataTable.tableau.field')}</th>
                                <th>{t('preview.dataTable.tableau.datatype')}</th>
                                <th>{t('preview.dataTable.tableau.role')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {list.slice(0, limit).map((f, i) => (
                                <tr key={i} className={f.hidden ? styles.hidden : undefined}>
                                    <td>
                                        <span className={f.formula ? styles.calc : undefined}>{f.caption}</span>
                                        {f.caption !== f.name && <div className={styles.sub}>{f.name}</div>}
                                        {f.formula && <div className={styles.formula}>{f.formula}</div>}
                                    </td>
                                    <td>{f.datatype}</td>
                                    <td>{[f.role, f.type].filter(Boolean).join(' / ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {list.length > limit && (
                        <button type="button" className={`ui-icon-button ${styles.toggle}`} onClick={() => setLimit(l => l + FIELD_STEP * 5)}>
                            {t('preview.dataTable.tableau.more', { n: (list.length - limit).toLocaleString() })}
                        </button>
                    )}
                </>
            )}
        </div>
    );
};

const TableauPreview: React.FC<TableauPreviewProps> = ({ fileUuid, filename, fileSizeBytes, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [wb, setWb] = useState<TableauWorkbook | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        setWb(null);
        setError(null);
        (async () => {
            try {
                if (fileSizeBytes && fileSizeBytes > MAX_FILE_BYTES) throw new Error(t('preview.dataTable.tableau.errors.tooLarge', { size: formatSize(fileSizeBytes) }));
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                const bytes = new Uint8Array(await res.arrayBuffer());
                const { parseTableau } = await import('./tableau/tableau');
                const parsed = await parseTableau(bytes, filename);
                if (!controller.signal.aborted) setWb(parsed);
            } catch (e) {
                if (controller.signal.aborted) return;
                const code = (e as { code?: string })?.code;
                setError(code && (e as Error).name === 'TableauError'
                    ? t(`preview.dataTable.tableau.errors.${code}`, { defaultValue: t('preview.dataTable.tableau.errors.generic', { code }) })
                    : e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [contentUrl, filename]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!wb) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <BarChart3 size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.dataTable.tableau.stats', { sources: wb.datasources.length, sheets: wb.worksheets.length, dashboards: wb.dashboards.length })}
                    {fileSizeBytes ? ` · ${formatSize(fileSizeBytes)}` : ''}
                </span>
            </div>
            <div className={styles.pane}>
                <div className={styles.column}>
                    <div className="vw-kv">
                        {wb.version && <><span className="vw-kv-key">{t('preview.dataTable.tableau.version')}</span><span className="vw-kv-value">{wb.version}</span></>}
                        {wb.build && <><span className="vw-kv-key">{t('preview.dataTable.tableau.build')}</span><span className="vw-kv-value">{wb.build}</span></>}
                        {wb.platform && <><span className="vw-kv-key">{t('preview.dataTable.tableau.platform')}</span><span className="vw-kv-value">{wb.platform}</span></>}
                    </div>
                    {wb.datasources.length > 0 && (
                        <section className={styles.section}>
                            <h3 className={styles.heading}>{t('preview.dataTable.tableau.datasources')}<span className={styles.count}>{wb.datasources.length}</span></h3>
                            {wb.datasources.map((ds, i) => <DatasourceCard key={`${ds.name}-${i}`} ds={ds} />)}
                        </section>
                    )}
                    {wb.worksheets.length > 0 && (
                        <section className={styles.section}>
                            <h3 className={styles.heading}>{t('preview.dataTable.tableau.worksheets')}<span className={styles.count}>{wb.worksheets.length}</span></h3>
                            <table className="vw-table">
                                <thead>
                                    <tr>
                                        <th>{t('preview.dataTable.tableau.sheet')}</th>
                                        <th>{t('preview.dataTable.tableau.usesSources')}</th>
                                        <th>{t('preview.dataTable.tableau.rows')}</th>
                                        <th>{t('preview.dataTable.tableau.columns')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {wb.worksheets.map((s, i) => (
                                        <tr key={i}>
                                            <td>{s.name}</td>
                                            <td>{s.datasources.join(', ')}</td>
                                            <td className={styles.formula}>{s.rows}</td>
                                            <td className={styles.formula}>{s.cols}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </section>
                    )}
                    {wb.dashboards.length > 0 && (
                        <section className={styles.section}>
                            <h3 className={styles.heading}>{t('preview.dataTable.tableau.dashboards')}<span className={styles.count}>{wb.dashboards.length}</span></h3>
                            {wb.dashboards.map((d, i) => (
                                <div key={i} className={styles.card}>
                                    <div className={styles.cardTitle}>{d.name}</div>
                                    {d.sheets.length > 0 && <div className={styles.sub}>{d.sheets.join(', ')}</div>}
                                </div>
                            ))}
                        </section>
                    )}
                    {wb.files.length > 0 && (
                        <section className={styles.section}>
                            <h3 className={styles.heading}>{t('preview.dataTable.tableau.files')}<span className={styles.count}>{wb.files.length}</span></h3>
                            <table className="vw-table vw-table--numeric">
                                <tbody>
                                    {wb.files.map((f, i) => (
                                        <tr key={i}><td>{f.name}</td><td>{f.size ? formatSize(f.size) : ''}</td></tr>
                                    ))}
                                </tbody>
                            </table>
                        </section>
                    )}
                </div>
            </div>
        </div>
    );
};

export default TableauPreview;
