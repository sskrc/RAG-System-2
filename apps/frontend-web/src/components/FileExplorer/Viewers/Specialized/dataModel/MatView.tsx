import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ViewModeTabs } from '../../Common/ViewModeTabs';
import type { MatFile, MatValue } from '../matFile/matV5';
import DataGrid from './DataGrid';
import MatPlot, { type PlotData } from './MatPlot';
import SplitPane from './SplitPane';
import styles from './MatView.module.css';

const MAX_CHILDREN = 200;

const dimsText = (d: number[]): string => d.join('×');
const count = (d: number[]): number => d.reduce((a, b) => a * b, 1);

function classOf(v: MatValue): string {
    switch (v.kind) {
        case 'numeric': return v.im ? `${v.cls} (complex)` : v.cls;
        case 'struct': return v.className || 'struct';
        case 'opaque': return v.cls;
        default: return v.kind;
    }
}

const num = (x: number, logical: boolean): string => {
    if (logical) return x ? 'true' : 'false';
    if (Number.isNaN(x)) return 'NaN';
    if (Number.isInteger(x)) return String(x);
    return String(Number(x.toPrecision(6)));
};

function numericAt(v: Extract<MatValue, { kind: 'numeric' }>, i: number): string {
    const logical = v.cls === 'logical';
    const re = num(v.re[i], logical);
    if (!v.im) return re;
    const im = v.im[i];
    return `${re}${im < 0 ? '-' : '+'}${num(Math.abs(im), false)}i`;
}

/** A short inline rendering of a value: a few numbers, a string, or its shape. */
function preview(v: MatValue): string {
    if (v.kind === 'numeric') {
        const n = v.re.length;
        if (n === 0) return '[]';
        const shown = Array.from({ length: Math.min(n, 8) }, (_, i) => numericAt(v, i));
        return n === 1 ? shown[0] : `[${shown.join(' ')}${n > 8 ? ' …' : ''}]`;
    }
    if (v.kind === 'char') {
        const s = v.rows.join(' / ');
        return `'${s.length > 120 ? `${s.slice(0, 120)}…` : s}'`;
    }
    return '';
}

const MatNode: React.FC<{ name: string; value: MatValue; depth: number }> = ({ name, value, depth }) => {
    const { t } = useTranslation();
    const head = (
        <>
            <span className={styles.key}>{name}</span>
            <span className={styles.type}>{classOf(value)} {dimsText(value.dims)}</span>
            <span className={styles.value}>{preview(value)}</span>
        </>
    );
    if ((value.kind !== 'cell' && value.kind !== 'struct') || depth > 12) return <div className={styles.leaf}>{head}</div>;
    const children: { key: string; value: MatValue }[] = [];
    if (value.kind === 'cell') {
        for (let i = 0; i < Math.min(value.cells.length, MAX_CHILDREN); i++) children.push({ key: `{${i + 1}}`, value: value.cells[i] });
    } else {
        const many = value.elements.length > 1;
        for (let e = 0; e < Math.min(value.elements.length, MAX_CHILDREN); e++) {
            value.fields.forEach((f, fi) => children.push({ key: many ? `(${e + 1}).${f}` : f, value: value.elements[e][fi] }));
        }
    }
    const total = value.kind === 'cell' ? value.cells.length : value.elements.length;
    return (
        <details className={styles.node} open={depth < 1}>
            <summary className={styles.summary}>{head}</summary>
            <div className={styles.nested}>
                {children.map((c, i) => <MatNode key={i} name={c.key} value={c.value} depth={depth + 1} />)}
                {total > MAX_CHILDREN && <div className={styles.note}>{t('preview.dataModel.moreItems', { n: total - MAX_CHILDREN })}</div>}
            </div>
        </details>
    );
};

type Tab = 'table' | 'plot';

const NumericDetail: React.FC<{ value: Extract<MatValue, { kind: 'numeric' }>; name: string }> = ({ value, name }) => {
    const { t } = useTranslation();
    const [tab, setTab] = useState<Tab>('table');
    const rows = value.dims[0] ?? 0;
    const cols = rows ? Math.floor(value.re.length / rows) : 0;
    const columns = useMemo(() => Array.from({ length: cols }, (_, i) => String(i + 1)), [cols]);
    const plot = useMemo((): PlotData | null => {
        if (value.re.length < 2 || value.cls === 'logical') return value.re.length >= 2 ? { mode: 'line', series: [{ label: name, values: value.re }] } : null;
        if (rows === 1 || cols === 1) return { mode: 'line', series: [{ label: name, values: value.re }] };
        if (cols <= 8) return { mode: 'line', series: Array.from({ length: cols }, (_, c) => ({ label: `${name}(:,${c + 1})`, values: value.re.subarray(c * rows, (c + 1) * rows) })) };
        if (rows <= 8) {
            return {
                mode: 'line',
                series: Array.from({ length: rows }, (_, r) => ({ label: `${name}(${r + 1},:)`, values: Array.from({ length: cols }, (_, c) => value.re[c * rows + r]) })),
            };
        }
        return { mode: 'heat', rows, cols, at: (r, c) => value.re[c * rows + r] };
    }, [value, rows, cols, name]);
    if (value.re.length === 0) return <div className={styles.note}>{t('preview.dataModel.mat.empty')}</div>;
    return (
        <>
            {plot && (
                <div className={styles.head}>
                    <span className={styles.meta}>{value.dims.length > 2 ? t('preview.dataModel.mat.ndim') : value.im ? t('preview.dataModel.mat.complexNote') : ''}</span>
                    <div className={styles.tabs}>
                        <ViewModeTabs
                            active={tab}
                            onChange={setTab}
                            items={[
                                { key: 'table', label: t('preview.dataModel.mat.table') },
                                { key: 'plot', label: t('preview.dataModel.mat.plot') },
                            ]}
                        />
                    </div>
                </div>
            )}
            {tab === 'plot' && plot
                ? <MatPlot data={plot} ariaLabel={t('preview.dataModel.mat.plotLabel', { name })} />
                : <DataGrid columns={columns} rowCount={rows} cell={(r, c) => numericAt(value, c * rows + r)} />}
        </>
    );
};

const MatView: React.FC<{ file: MatFile }> = ({ file }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const variable = file.variables[Math.min(selected, file.variables.length - 1)];
    return (
        <SplitPane
            side={(
                <>
                    <div className="vw-section">{t('preview.dataModel.mat.variables')}</div>
                    {file.variables.map((v, i) => (
                        <button key={i} type="button" className={`vw-row${i === selected ? ' is-active' : ''}`} onClick={() => setSelected(i)}>
                            <span className="vw-row-name">{v.name}</span>
                            <span className="vw-row-count">{classOf(v.value)} {dimsText(v.value.dims)}</span>
                        </button>
                    ))}
                    {file.skipped.length > 0 && <div className={styles.note}>{t('preview.dataModel.mat.skipped', { list: file.skipped.join(', ') })}</div>}
                    {file.description && <div className={styles.note}>{file.description}</div>}
                </>
            )}
        >
            {variable && (
                <div className={styles.content}>
                    <div className={styles.head}>
                        <span className={styles.title}>{variable.name}</span>
                        <span className={styles.meta}>{classOf(variable.value)} · {dimsText(variable.value.dims)}{variable.value.kind === 'numeric' ? ` · ${count(variable.value.dims).toLocaleString()}` : ''}</span>
                    </div>
                    {variable.value.kind === 'numeric' && <NumericDetail key={selected} value={variable.value} name={variable.name} />}
                    {variable.value.kind === 'char' && <pre className={styles.text}>{variable.value.rows.join('\n')}</pre>}
                    {(variable.value.kind === 'cell' || variable.value.kind === 'struct') && (
                        <div className={`vw-scroll ${styles.tree}`}><MatNode name={variable.name} value={variable.value} depth={0} /></div>
                    )}
                    {variable.value.kind === 'opaque' && <div className={styles.note}>{t('preview.dataModel.mat.opaque', { cls: variable.value.cls })}</div>}
                </div>
            )}
        </SplitPane>
    );
};

export default MatView;
