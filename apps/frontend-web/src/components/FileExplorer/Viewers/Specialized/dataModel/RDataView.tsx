import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    describeR, isDataFrame, rAttr, rCell, rClass, rDims, rLength, rNames, rowCount, rStrings,
    type RFile, type RList, type RValue,
} from './rdata';
import DataGrid from './DataGrid';
import SplitPane from './SplitPane';
import styles from './RDataView.module.css';

const MAX_CHILDREN = 200;
const HIDDEN_ATTRS = new Set(['names', 'row.names', 'class', 'dim', 'dimnames', 'levels']);

/** A short inline rendering: the first few elements of an atomic vector. */
function inline(v: RValue): string {
    if (v.t === 'str' || v.t === 'lgl' || v.t === 'int' || v.t === 'dbl' || v.t === 'cplx' || v.t === 'raw') {
        const n = v.len;
        if (n === 0) return '';
        const shown = Array.from({ length: Math.min(n, 8) }, (_, i) => (v.t === 'str' ? `"${rCell(v, i)}"` : rCell(v, i)));
        return `${shown.join(', ')}${n > 8 ? ', …' : ''}`;
    }
    if (v.t === 'sym') return v.name;
    if (v.t === 'builtin') return v.name ?? '';
    return '';
}

interface Child { key: string; value: RValue }

function childrenOf(v: RValue): Child[] {
    const out: Child[] = [];
    if (v.t === 'list' || v.t === 'expr') {
        const names = rNames(v);
        v.items.slice(0, MAX_CHILDREN).forEach((x, i) => out.push({ key: names?.[i] ? names[i] : `[[${i + 1}]]`, value: x }));
    } else if (v.t === 'pairlist' || v.t === 'lang') {
        v.items.slice(0, MAX_CHILDREN).forEach((x, i) => out.push({ key: x.tag || `[[${i + 1}]]`, value: x.value }));
    } else if (v.t === 'env') {
        v.vars.slice(0, MAX_CHILDREN).forEach(x => out.push({ key: x.tag, value: x.value }));
    }
    const attrs = (v as { attrs?: Map<string, RValue> }).attrs;
    if (attrs) for (const [k, x] of attrs) if (!HIDDEN_ATTRS.has(k)) out.push({ key: `attr(, "${k}")`, value: x });
    return out;
}

const Table: React.FC<{ value: RValue }> = ({ value }) => {
    const { t } = useTranslation();
    if (isDataFrame(value)) {
        const df = value as RList;
        const names = rNames(df) ?? [];
        const n = rowCount(df);
        const cols = df.items.map((_, i) => names[i] || `V${i + 1}`);
        // Text row names come first; the usual 1..n (stored as c(NA, -n)) is just the row number.
        const rn = rStrings(rAttr(value, 'row.names'));
        if (rn && rn.length === n) return <DataGrid columns={['', ...cols]} rowCount={n} first={null} cell={(r, c) => (c === 0 ? rn[r] : rCell(df.items[c - 1], r))} />;
        return <DataGrid columns={cols} rowCount={n} cell={(r, c) => rCell(df.items[c], r)} />;
    }
    const dims = rDims(value);
    if (dims && dims.length === 2 && value.t !== 'list') {
        const dn = rAttr(value, 'dimnames');
        const colNames = dn && dn.t === 'list' ? rStrings(dn.items[1]) : undefined;
        return <DataGrid columns={Array.from({ length: dims[1] }, (_, i) => colNames?.[i] ?? String(i + 1))} rowCount={dims[0]} cell={(r, c) => rCell(value, c * dims[0] + r)} />;
    }
    if (value.t === 'str' || value.t === 'lgl' || value.t === 'int' || value.t === 'dbl' || value.t === 'cplx' || value.t === 'raw') {
        const names = rNames(value);
        return (
            <DataGrid
                columns={names ? [t('preview.dataModel.r.name'), t('preview.dataModel.r.value')] : [t('preview.dataModel.r.value')]}
                rowCount={value.len}
                cell={(r, c) => (names && c === 0 ? names[r] ?? '' : rCell(value, r))}
            />
        );
    }
    return null;
};

const isTabular = (v: RValue): boolean => isDataFrame(v) || (!!rDims(v) && rDims(v)?.length === 2 && v.t !== 'list');

const RNode: React.FC<{ name: string; value: RValue; depth: number }> = ({ name, value, depth }) => {
    const { t } = useTranslation();
    const head = (
        <>
            <span className={styles.key}>{name}</span>
            <span className={styles.type}>{describeR(value)}</span>
            <span className={styles.value}>{inline(value)}</span>
        </>
    );
    const kids = depth > 14 ? [] : childrenOf(value);
    const tabular = isTabular(value);
    if (kids.length === 0 && !tabular) return <div className={styles.leaf}>{head}</div>;
    return (
        <details className={styles.node} open={depth < 1 && !tabular}>
            <summary className={styles.summary}>{head}</summary>
            <div className={styles.nested}>
                {tabular && <div className={`vw-scroll ${styles.embed}`}><Table value={value} /></div>}
                {kids.filter(c => !tabular || c.key.startsWith('attr')).map((c, i) => <RNode key={i} name={c.key} value={c.value} depth={depth + 1} />)}
                {rLength(value) > MAX_CHILDREN && (value.t === 'list' || value.t === 'pairlist') && <div className={styles.note}>{t('preview.dataModel.moreItems', { n: rLength(value) - MAX_CHILDREN })}</div>}
            </div>
        </details>
    );
};

const Detail: React.FC<{ name: string; value: RValue }> = ({ name, value }) => {
    const { t } = useTranslation();
    const cls = rClass(value);
    return (
        <div className={styles.content}>
            <div className={styles.head}>
                <span className={styles.title}>{name || t('preview.dataModel.r.object')}</span>
                <span className={styles.meta}>{describeR(value)}{cls.length > 1 ? ` · ${cls.join(', ')}` : ''}</span>
            </div>
            {isTabular(value) || ((value.t === 'str' || value.t === 'lgl' || value.t === 'int' || value.t === 'dbl' || value.t === 'cplx' || value.t === 'raw') && !isDataFrame(value))
                ? <Table value={value} />
                : <div className={`vw-scroll ${styles.tree}`}><RNode name={name || t('preview.dataModel.r.object')} value={value} depth={0} /></div>}
        </div>
    );
};

const RDataView: React.FC<{ file: RFile }> = ({ file }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const item = file.objects[Math.min(selected, file.objects.length - 1)];
    return (
        <SplitPane
            side={(
                <>
                    <div className="vw-section">{file.kind === 'rdata' ? t('preview.dataModel.r.objects') : t('preview.dataModel.r.object')}</div>
                    {file.objects.map((o, i) => (
                        <button key={i} type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{o.name || t('preview.dataModel.r.object')}</span>
                            <span className="vw-row-count">{describeR(o.value)}</span>
                        </button>
                    ))}
                    <div className={styles.note}>
                        {t('preview.dataModel.r.info', { version: file.version, writer: file.writer, compression: file.compression })}
                        {file.encoding ? ` · ${file.encoding}` : ''}
                    </div>
                </>
            )}
        >
            {item && <Detail key={selected} name={item.name} value={item.value} />}
        </SplitPane>
    );
};

export default RDataView;
