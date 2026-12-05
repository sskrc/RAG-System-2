import React from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import type { GeoExtra } from './types';
import GeoSeriesChart from './GeoSeriesChart';
import styles from './GeoExtraPanel.module.css';

/** What sits under the map for the extra formats: notes, facts, charts and tables. */
const GeoExtraPanel: React.FC<{ extra: GeoExtra }> = ({ extra }) => {
    const { t } = useTranslation();
    const empty = extra.notes.length === 0 && extra.facts.length === 0 && extra.series.length === 0 && extra.tables.length === 0;
    if (empty) return null;
    return (
        <div className={`${styles.panel} scrollbar-hidden`}>
            {extra.notes.map(n => (
                <p key={n} className={styles.note}>
                    <Info size={14} className={styles.noteIcon} />
                    <span>{t(`preview.geoExtra.note.${n}`)}</span>
                </p>
            ))}
            {extra.facts.length > 0 && (
                <dl className={styles.facts}>
                    {extra.facts.map((f, i) => (
                        <div key={`${f.labelKey}-${i}`} className={styles.fact}>
                            <dt className={styles.factLabel}>{t(`preview.geoExtra.fact.${f.labelKey}`, { defaultValue: f.labelKey })}</dt>
                            <dd className={styles.factValue}>{f.value}</dd>
                        </div>
                    ))}
                </dl>
            )}
            {extra.series.length > 0 && <GeoSeriesChart series={extra.series} />}
            {extra.tables.map(table => (
                <section key={table.titleKey} className={styles.tableBlock}>
                    <h4 className={styles.tableTitle}>
                        {t(`preview.geoExtra.table.${table.titleKey}`)}
                        {table.totalRows != null && table.totalRows > table.rows.length && (
                            <span className={styles.tableCount}>
                                {t('preview.geoExtra.firstRows', { shown: table.rows.length, total: table.totalRows })}
                            </span>
                        )}
                    </h4>
                    <div className={styles.tableScroll}>
                        <table className={styles.table}>
                            <thead>
                                <tr>{table.headers.map((h, i) => <th key={`${h}-${i}`} className={styles.headCell}>{t(`preview.geoExtra.col.${h}`, { defaultValue: h })}</th>)}</tr>
                            </thead>
                            <tbody>
                                {table.rows.map((row, r) => (
                                    <tr key={r}>{row.map((cell, c) => <td key={c} className={styles.cell}>{cell}</td>)}</tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            ))}
        </div>
    );
};

export default GeoExtraPanel;
