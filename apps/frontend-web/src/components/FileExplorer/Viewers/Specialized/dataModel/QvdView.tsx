import React from 'react';
import { useTranslation } from 'react-i18next';
import type { QvdTable } from './qvd';
import DataGrid from './DataGrid';
import SplitPane from './SplitPane';
import styles from './QvdView.module.css';

const QvdView: React.FC<{ table: QvdTable }> = ({ table }) => {
    const { t } = useTranslation();
    const facts: [string, string][] = [
        [t('preview.dataModel.qvd.table'), table.tableName],
        [t('preview.dataModel.qvd.records'), table.records.toLocaleString()],
        [t('preview.dataModel.qvd.created'), table.created],
        [t('preview.dataModel.qvd.creator'), table.creator],
        [t('preview.dataModel.qvd.build'), table.buildNo],
    ].filter((f): f is [string, string] => !!f[1]);
    return (
        <SplitPane
            side={(
                <>
                    <div className={`vw-kv ${styles.facts}`}>
                        {facts.map(([k, v]) => (
                            <React.Fragment key={k}>
                                <span className="vw-kv-key">{k}</span>
                                <span className="vw-kv-value">{v}</span>
                            </React.Fragment>
                        ))}
                    </div>
                    <div className="vw-section">{t('preview.dataModel.qvd.fields')}</div>
                    {table.fields.map((f, i) => (
                        <div key={i} className="vw-row">
                            <span className="vw-row-name">
                                {f.name}
                                <span className={styles.detail}>{[f.format !== 'UNKNOWN' ? f.format : '', f.tags.filter(x => x.startsWith('$')).join(' ')].filter(Boolean).join(' · ')}</span>
                            </span>
                            <span className="vw-row-count">{f.symbols.length.toLocaleString()}</span>
                        </div>
                    ))}
                </>
            )}
        >
            {table.records === 0
                ? <div className="vw-note">{t('preview.dataModel.qvd.empty')}</div>
                : <DataGrid columns={table.fields.map(f => f.name)} rowCount={table.records} cell={table.cell} />}
        </SplitPane>
    );
};

export default QvdView;
