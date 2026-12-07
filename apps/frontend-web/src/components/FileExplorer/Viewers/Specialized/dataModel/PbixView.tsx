import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ViewModeTabs } from '../../Common/ViewModeTabs';
import type { PbiFile, PbiPage, PbiVisual } from './pbix';
import DataGrid from './DataGrid';
import SplitPane from './SplitPane';
import styles from './PbixView.module.css';

type Tab = 'pages' | 'model' | 'files';

const PageDrawing: React.FC<{ page: PbiPage }> = ({ page }) => {
    const { t } = useTranslation();
    const [picked, setPicked] = useState('');
    const ordered = [...page.visuals].sort((a, b) => a.z - b.z);
    const current: PbiVisual | undefined = ordered.find(v => v.id === picked);
    const fontSize = Math.max(10, Math.round(page.width / 70));
    return (
        <div className={styles.body}>
            <div className={styles.canvas}>
                <svg className={styles.page} viewBox={`0 0 ${page.width} ${page.height}`} role="img" aria-label={t('preview.dataModel.pbix.pageLabel', { name: page.name })}>
                    {ordered.map(v => (
                        <g
                            key={v.id}
                            className={`${styles.visualGroup}${v.id === picked ? ` ${styles.selected}` : ''}${v.hidden ? ` ${styles.hidden}` : ''}`}
                            role="button"
                            tabIndex={0}
                            aria-label={`${v.type} ${v.title}`.trim()}
                            onClick={() => setPicked(v.id)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setPicked(v.id); } }}
                        >
                            <rect className={styles.visual} x={v.x} y={v.y} width={Math.max(v.w, 4)} height={Math.max(v.h, 4)} rx={4} />
                            <text className={styles.visualText} x={v.x + 8} y={v.y + fontSize + 6} fontSize={fontSize}>{v.title || v.text.split('\n')[0] || v.type}</text>
                            {(v.title || v.text) && <text className={styles.visualSub} x={v.x + 8} y={v.y + fontSize * 2.3 + 6} fontSize={Math.round(fontSize * 0.8)}>{v.type}</text>}
                        </g>
                    ))}
                </svg>
            </div>
            <div className={styles.details}>
                {current ? (
                    <>
                        <div><strong>{current.type}</strong>{current.title ? ` · ${current.title}` : ''}</div>
                        <div className={styles.meta}>{Math.round(current.w)} × {Math.round(current.h)} @ {Math.round(current.x)}, {Math.round(current.y)}{current.hidden ? ` · ${t('preview.dataModel.pbix.hidden')}` : ''}</div>
                        {current.fields.length > 0 && <ul className={styles.fieldList}>{current.fields.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                        {current.text && <p className={styles.text}>{current.text}</p>}
                    </>
                ) : <span className={styles.meta}>{t('preview.dataModel.pbix.pick')}</span>}
            </div>
        </div>
    );
};

const ModelView: React.FC<{ file: PbiFile }> = ({ file }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const table = file.tables[Math.min(selected, file.tables.length - 1)];
    return (
        <SplitPane
            side={(
                <>
                    <div className="vw-section">{t('preview.dataModel.pbix.tables')}</div>
                    {file.tables.map((tb, i) => (
                        <button key={i} type="button" className={`vw-row${i === selected ? ' is-active' : ''}${tb.hidden ? ' is-off' : ''}`} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{tb.name}</span>
                            <span className="vw-row-count">{tb.columns.length}</span>
                        </button>
                    ))}
                    {file.relationships.length > 0 && (
                        <>
                            <div className="vw-section">{t('preview.dataModel.pbix.relationships')}</div>
                            {file.relationships.map((r, i) => <div key={i} className={styles.meta}>{r}</div>)}
                        </>
                    )}
                </>
            )}
        >
            {table && (
                <div className={styles.content}>
                    <DataGrid
                        columns={[t('preview.dataModel.pbix.column'), t('preview.dataModel.pbix.type'), t('preview.dataModel.pbix.expression')]}
                        rowCount={table.columns.length}
                        first={null}
                        cell={(r, c) => (c === 0 ? table.columns[r].name : c === 1 ? table.columns[r].dataType : table.columns[r].expression)}
                    />
                    {table.measures.length > 0 && (
                        <div className={`vw-scroll ${styles.scroll}`}>
                            <div className="vw-section">{t('preview.dataModel.pbix.measures')}</div>
                            {table.measures.map((m, i) => (
                                <div key={i}>
                                    <div className={styles.measure}>{m.name}</div>
                                    <pre className={styles.dax}>{m.expression}</pre>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </SplitPane>
    );
};

const PbixView: React.FC<{ file: PbiFile }> = ({ file }) => {
    const { t } = useTranslation();
    const tabs: { key: Tab; label: string }[] = [];
    if (file.pages.length) tabs.push({ key: 'pages', label: t('preview.dataModel.pbix.pages') });
    if (file.tables.length) tabs.push({ key: 'model', label: t('preview.dataModel.pbix.model') });
    tabs.push({ key: 'files', label: t('preview.dataModel.pbix.files') });
    const [tab, setTab] = useState<Tab>(tabs[0].key);
    const [pageIndex, setPageIndex] = useState(0);
    const page = file.pages[Math.min(pageIndex, file.pages.length - 1)];
    return (
        <div className={styles.content}>
            <div className={styles.toolbar}>
                <ViewModeTabs active={tab} onChange={setTab} items={tabs} />
                <span className={styles.meta}>
                    {file.version ? `${t('preview.dataModel.pbix.version')} ${file.version} · ` : ''}
                    {t('preview.dataModel.pbix.layout', { kind: file.layout })}
                    {file.hasDataModel ? ` · ${t('preview.dataModel.pbix.dataModel')}` : ''}
                </span>
            </div>
            {tab === 'pages' && page && (
                <SplitPane
                    side={(
                        <>
                            <div className="vw-section">{t('preview.dataModel.pbix.pages')}</div>
                            {file.pages.map((p, i) => (
                                <button key={p.id} type="button" className={`vw-row${i === pageIndex ? ' is-active' : ''}`} onClick={() => setPageIndex(i)}>
                                    <span className="vw-row-name">{p.name}</span>
                                    <span className="vw-row-count">{p.visuals.length}</span>
                                </button>
                            ))}
                        </>
                    )}
                >
                    <PageDrawing key={page.id} page={page} />
                </SplitPane>
            )}
            {tab === 'model' && <ModelView file={file} />}
            {tab === 'files' && (
                <DataGrid
                    columns={[t('preview.dataModel.pbix.part'), t('preview.dataModel.pbix.size')]}
                    rowCount={file.files.length}
                    first={null}
                    cell={(r, c) => (c === 0 ? file.files[r].name : file.files[r].size.toLocaleString())}
                />
            )}
        </div>
    );
};

export default PbixView;
