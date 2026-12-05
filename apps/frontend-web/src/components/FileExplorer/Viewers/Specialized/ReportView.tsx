import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import type { Report, Section } from './gameAsset/report';
import InputStrip from './InputStrip';
import TreeView from './TreeView';
import styles from './ReportView.module.css';

interface ReportViewProps {
    filename: string;
    report: Report;
}

type Tab = 'report' | 'source';

const SectionView: React.FC<{ section: Section }> = ({ section }) => {
    const { t } = useTranslation();
    return (
        <section className={styles.section}>
            {section.title && <h3 className="vw-section">{section.title}</h3>}
            {section.kind === 'kv' && (
                <dl className="vw-kv">
                    {section.rows.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <dt className="vw-kv-key">{k}</dt>
                            <dd className={`vw-kv-value ${styles.value}`}>{v}</dd>
                        </React.Fragment>
                    ))}
                </dl>
            )}
            {section.kind === 'table' && (
                <>
                    <table className="vw-table vw-table--numeric">
                        <thead><tr>{section.head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                        <tbody>
                            {section.rows.map((r, i) => (
                                <tr key={i}>{r.map((c, j) => <td key={j} className={styles.cell}>{c}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                    {(section.total ?? section.rows.length) > section.rows.length && (
                        <p className={styles.more}>{t('preview.gameAsset.moreRows', { shown: section.rows.length, total: section.total })}</p>
                    )}
                </>
            )}
            {section.kind === 'text' && <pre className={`vw-code ${styles.text}`}>{section.text}</pre>}
            {section.kind === 'tree' && <TreeView root={section.root} />}
            {section.kind === 'strip' && <InputStrip frames={section.frames} rows={section.rows} />}
        </section>
    );
};

/** Any `Report`: its summary in the bar, its sections in order, and the file's own text as a second tab when it has one. */
const ReportView: React.FC<ReportViewProps> = ({ filename, report }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('report');
    const source = report.source;
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{report.summary}</span>
                {source !== undefined && (
                    <div className="vw-bar-actions">
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[{ key: 'report', label: t('preview.gameAsset.tabReport') }, { key: 'source', label: t('preview.gameAsset.tabSource') }]}
                        />
                    </div>
                )}
            </div>
            {tab === 'source' && source !== undefined
                ? <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{source.slice(0, 2_000_000)}</pre>
                : <div className={`vw-scroll ${styles.body}`}>{report.sections.map((s, i) => <SectionView key={i} section={s} />)}</div>}
        </div>
    );
};

export default ReportView;
