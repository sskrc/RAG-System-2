import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ViewModeTabs from '../Common/ViewModeTabs';
import { useElementWidth } from '../Common/useElementWidth';
import { drawHeat, drawTraces } from './hdf5/drawing';
import { H5Error, attrValue, datasetOf, describeDataset, type H5Source } from './hdf5/h5io';
import { readLine, readPlane, readTable, readTraces, type TraceAxis } from './hdf5/h5read';
import styles from './DatasetView.module.css';

// One dataset of an HDF5 file: a line, stacked traces, a heat map (one plane at a time for three or more
// axes) or a table of the first rows. The data is read as a window (hdf5/h5read.ts), never whole.

type Mode = 'line' | 'traces' | 'heat' | 'table';

interface DatasetViewProps {
    src: H5Source;
    path: string;
}

const TRACE_HEIGHT = 56;
const LEGEND = Float64Array.from({ length: 160 }, (_, i) => i);

const summarize = (values: Float64Array) => {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let n = 0;
    for (const v of values) {
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
        n++;
    }
    return n ? { min, max, mean: sum / n } : null;
};

const num = (x: number) => String(Number(x.toPrecision(5)));

const Heat: React.FC<{ values: Float64Array; width: number; height: number; min: number; max: number }> = ({ values, width, height, min, max }) => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const legend = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        if (canvas.current) drawHeat(canvas.current, values, width, height, min, max);
        if (legend.current) drawHeat(legend.current, LEGEND, LEGEND.length, 1, 0, LEGEND.length - 1);
    }, [values, width, height, min, max]);
    return (
        <>
            <canvas ref={canvas} className={styles.heat} style={{ aspectRatio: `${width} / ${height}`, width: Math.max(width, Math.min(width * 8, 640)) }} />
            <div className={styles.legendRow}>
                <span>{num(min)}</span>
                <canvas ref={legend} className={styles.legend} />
                <span>{num(max)}</span>
            </div>
        </>
    );
};

const Traces: React.FC<{ traces: Float64Array[]; names: string[] }> = ({ traces, names }) => {
    const host = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(host);
    useEffect(() => {
        if (canvas.current && width > 0) drawTraces(canvas.current, traces, names, Math.floor(width), TRACE_HEIGHT * Math.max(1, traces.length));
    }, [traces, names, width]);
    return (
        <div ref={host} className={styles.plotHost}>
            <canvas ref={canvas} className={styles.canvas} />
        </div>
    );
};

const DatasetView: React.FC<DatasetViewProps> = ({ src, path }) => {
    const { t } = useTranslation();
    const ds = useMemo(() => datasetOf(src, path), [src, path]);
    const info = useMemo(() => (ds ? describeDataset(ds) : null), [ds]);
    const rank = info?.shape.length ?? 0;
    const isChar = info?.kind === 'numeric' && attrValue(src, path, 'MATLAB_class') === 'char';
    const modes: Mode[] = !info || info.kind !== 'numeric' || isChar ? ['table'] : rank <= 1 ? ['line', 'table'] : rank === 2 ? ['heat', 'traces', 'table'] : ['heat', 'table'];
    const [picked, setMode] = useState<Mode>(modes[0]);
    const mode = modes.includes(picked) ? picked : modes[0];
    const [slice, setSlice] = useState(0);
    const [axis, setAxis] = useState<TraceAxis>('columns');

    const result = useMemo(() => {
        if (!ds || !info) return null;
        try {
            if (info.kind === 'other') return { error: 'unsupportedType' as const };
            if (isChar) {
                const v = ds.slice([[0, Math.min(info.count, 4000)]]);
                return { text: String.fromCharCode(...Array.from(v as unknown as ArrayLike<number>)) };
            }
            if (mode === 'table') return { table: readTable(ds, info) };
            if (mode === 'line') return { line: readLine(ds, info) };
            if (mode === 'heat') return { plane: readPlane(ds, info, slice) };
            const read = readTraces(ds, info, axis);
            return { traces: read, names: read.traces.map((_, i) => String(i)) };
        } catch (e) {
            if (e instanceof H5Error && e.code === 'filter') return { error: 'filter' as const, detail: e.message };
            return { error: 'read' as const, detail: e instanceof Error ? e.message : String(e) };
        }
    }, [ds, info, mode, slice, axis, isChar]);

    const lineStats = useMemo(() => (result && 'line' in result && result.line ? summarize(result.line.values) : null), [result]);
    const lineArray = useMemo(() => (result && 'line' in result && result.line ? [result.line.values] : []), [result]);

    if (!ds || !info) return null;
    if (result && 'error' in result && result.error) {
        const key = result.error === 'filter' ? 'preview.sciDoc.h5.filterMissing' : result.error === 'read' ? 'preview.sciDoc.h5.readFailed' : 'preview.sciDoc.h5.noPreviewType';
        return <div className="vw-note">{t(key, { filter: 'detail' in result ? result.detail : '', detail: 'detail' in result ? result.detail : '', type: info.type })}</div>;
    }

    return (
        <div className={styles.root}>
            <div className={styles.tabs}>
                {modes.length > 1 && (
                    <ViewModeTabs
                        active={mode}
                        items={modes.map((m) => ({ key: m, label: t(`preview.sciDoc.h5.mode.${m}`) }))}
                        onChange={setMode}
                    />
                )}
                {mode === 'traces' && (
                    <ViewModeTabs
                        active={axis}
                        items={[{ key: 'columns', label: t('preview.sciDoc.h5.axisColumns') }, { key: 'rows', label: t('preview.sciDoc.h5.axisRows') }]}
                        onChange={setAxis}
                    />
                )}
            </div>
            {result && 'text' in result && <pre className={`vw-code ${styles.text}`}>{result.text}</pre>}
            {result && 'line' in result && result.line && (
                <>
                    <Traces traces={lineArray} names={[path.split('/').pop() ?? '']} />
                    <div className={styles.stats}>
                        {lineStats && t('preview.sciDoc.h5.lineStats', { min: num(lineStats.min), max: num(lineStats.max), mean: num(lineStats.mean), n: result.line.length.toLocaleString() })}
                        {result.line.step > 1 && ` ${t('preview.sciDoc.h5.strided', { step: result.line.step })}`}
                    </div>
                </>
            )}
            {result && 'plane' in result && result.plane && (
                <>
                    {result.plane.slices > 1 && (
                        <label className={styles.sliderRow}>
                            <span>{t('preview.sciDoc.h5.slice', { i: result.plane.slice, n: result.plane.slices })}</span>
                            <input className={styles.slider} type="range" min={0} max={result.plane.slices - 1} value={result.plane.slice} onChange={(e) => setSlice(Number(e.target.value))} />
                        </label>
                    )}
                    <Heat values={result.plane.values} width={result.plane.width} height={result.plane.height} min={result.plane.min} max={result.plane.max} />
                    {(result.plane.stepX > 1 || result.plane.stepY > 1) && <div className={styles.stats}>{t('preview.sciDoc.h5.stridedPlane', { y: result.plane.stepY, x: result.plane.stepX })}</div>}
                </>
            )}
            {result && 'traces' in result && result.traces && (
                <>
                    <Traces traces={result.traces.traces} names={result.names} />
                    <div className={styles.stats}>
                        {t('preview.sciDoc.h5.tracesShown', { shown: result.traces.traces.length, total: result.traces.channels })}
                        {result.traces.step > 1 && ` ${t('preview.sciDoc.h5.strided', { step: result.traces.step })}`}
                    </div>
                </>
            )}
            {result && 'table' in result && result.table && (
                <>
                    <div className={styles.tableWrap}>
                        <table className="vw-table vw-table--numeric vw-table--grid">
                            <thead><tr>{result.table.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
                            <tbody>{result.table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                        </table>
                    </div>
                    {result.table.cut && <div className={styles.stats}>{t('preview.sciDoc.h5.firstRows', { n: result.table.rows.length, total: result.table.total.toLocaleString() })}</div>}
                </>
            )}
        </div>
    );
};

export default DatasetView;
