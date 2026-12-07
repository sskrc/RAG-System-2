import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LmdbDb, LmdbEntry, LmdbFile } from './lmdb';
import DataGrid from './DataGrid';
import SplitPane from './SplitPane';
import styles from './LmdbView.module.css';

const LIMIT = 2000;

const hex = (b: Uint8Array): string => Array.from(b, x => x.toString(16).padStart(2, '0')).join(' ');
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** No control characters other than tab and line breaks: the bytes are text, not binary. */
function isText(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 9 || (c > 13 && c < 32)) return false;
    }
    return true;
}

/** A key or value as text when it is text, else as hex bytes. */
function show(b: Uint8Array, more: boolean): string {
    if (b.length === 0) return '';
    try {
        const s = utf8.decode(b);
        if (isText(s)) return more ? `${s}…` : s;
    } catch {
        // not UTF-8: fall through to hex
    }
    return `${hex(b.subarray(0, 48))}${b.length > 48 || more ? ' …' : ''}`;
}

const LmdbView: React.FC<{ db: LmdbFile }> = ({ db }) => {
    const { t } = useTranslation();
    const dbs: LmdbDb[] = useMemo(() => [db.main, ...db.databases], [db]);
    const [selected, setSelected] = useState(0);
    const current = dbs[Math.min(selected, dbs.length - 1)];
    const { rows, truncated } = useMemo(() => db.entries(current, LIMIT), [db, current]);
    const columns = [t('preview.dataModel.lmdb.key'), t('preview.dataModel.lmdb.size'), t('preview.dataModel.lmdb.value')];
    const cell = (e: LmdbEntry, c: number): string => {
        if (c === 0) return show(e.key, false);
        if (e.sub) return c === 1 ? '' : t('preview.dataModel.lmdb.database', { n: e.sub.entries.toLocaleString() });
        if (e.dups !== undefined) return c === 1 ? '' : t('preview.dataModel.lmdb.duplicates', { n: e.dups });
        return c === 1 ? String(e.size) : show(e.value, e.size > e.value.length);
    };
    return (
        <SplitPane
            side={(
                <>
                    <div className="vw-section">{t('preview.dataModel.lmdb.databases')}</div>
                    {dbs.map((d, i) => (
                        <button key={i} type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{d.name || t('preview.dataModel.lmdb.main')}</span>
                            <span className="vw-row-count">{d.entries.toLocaleString()}</span>
                        </button>
                    ))}
                    <div className={`vw-kv ${styles.facts}`}>
                        <span className="vw-kv-key">{t('preview.dataModel.lmdb.pageSize')}</span><span className="vw-kv-value">{db.pageSize}</span>
                        <span className="vw-kv-key">{t('preview.dataModel.lmdb.mapSize')}</span><span className="vw-kv-value">{db.mapSize.toLocaleString()}</span>
                        <span className="vw-kv-key">{t('preview.dataModel.lmdb.lastPage')}</span><span className="vw-kv-value">{db.lastPage.toLocaleString()}</span>
                        <span className="vw-kv-key">{t('preview.dataModel.lmdb.txn')}</span><span className="vw-kv-value">{db.txn}</span>
                        <span className="vw-kv-key">{t('preview.dataModel.lmdb.depth')}</span><span className="vw-kv-value">{current.depth}</span>
                    </div>
                </>
            )}
        >
            <DataGrid columns={columns} rowCount={rows.length} cell={(r, c) => cell(rows[r], c)} />
            {(truncated || current.entries > rows.length) && <div className={styles.note}>{t('preview.dataModel.lmdb.shown', { n: rows.length.toLocaleString(), total: current.entries.toLocaleString() })}</div>}
        </SplitPane>
    );
};

export default LmdbView;
