import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import { useFolderReader } from '../Common/useFolderReader';
import {
    NMR_TYPES, NmrError, guessSampleType, nmrParameters, parseBrukerPar, readSamples, spectrumOf, splitComplex,
    type Fid, type NmrParameters, type NmrSampleType,
} from './lifeSci/nmr';
import { PLOT_H, PLOT_W, compact, extent, linePath } from './lifeSci/seriesPath';
import styles from './NmrPreview.module.css';

// A bare Bruker NMR file: `fid` (time-domain, complex) with its Fourier
// transform, `1r` (a processed real spectrum) and `2rr` (a 2D matrix, shown as
// the flat run of points because its tile layout is in `procs`). The ppm axis:
// that needs `acqus` / `procs`, which are read from the folder the file sits in
// (the same routes any file has, so a share shows no more); without them the
// axes are point numbers.

interface NmrPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

const MAX_BYTES = 24 * 1024 * 1024;
const MAX_POINTS = 4 * 1024 * 1024;

type Kind = 'fid' | '1r' | '2rr';
type View = 'fid' | 'spectrum' | 'spectrumReal' | 'points';

const kindOf = (filename: string): Kind => {
    const n = (filename.split('/').pop() ?? '').toLowerCase();
    if (n === '2rr' || n.endsWith('.2rr')) return '2rr';
    if (n === '1r' || n.endsWith('.1r')) return '1r';
    return 'fid';
};

interface PlotAxis { left: number; right: number; unit: string }

const Plot: React.FC<{ series: { data: Float64Array; second?: boolean }[]; label: string; axis?: PlotAxis }> = ({ series, label, axis }) => {
    const { t } = useTranslation();
    const paths = useMemo(() => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const s of series) {
            const [a, b] = extent(s.data);
            if (a < lo) lo = a;
            if (b > hi) hi = b;
        }
        const n = Math.max(...series.map(s => s.data.length));
        const xs = (len: number) => Float64Array.from({ length: len }, (_, i) => i);
        return { lo, hi, n, items: series.map((s, k) => ({ key: k, second: !!s.second, d: linePath(xs(s.data.length), s.data, 0, Math.max(1, n - 1), lo, hi) })) };
    }, [series]);
    return (
        <div className={styles.plotBox}>
            <svg className={styles.plot} viewBox={`0 0 ${PLOT_W} ${PLOT_H}`} preserveAspectRatio="none" role="img" aria-label={label}>
                {paths.items.map(p => <path key={p.key} className={p.second ? styles.lineB : styles.lineA} d={p.d} />)}
            </svg>
            <div className={styles.axis}>
                <span>{axis ? `${axis.left.toFixed(2)} ${axis.unit}` : `${t('preview.lifeSci.point')} 1`}</span>
                <span>{compact(paths.lo)} … {compact(paths.hi)}</span>
                <span>{axis ? `${axis.right.toFixed(2)} ${axis.unit}` : `${t('preview.lifeSci.point')} ${paths.n.toLocaleString()}`}</span>
            </div>
        </div>
    );
};

interface NmrData { points?: Float64Array; fid?: Fid; magnitude?: Float64Array; real?: Float64Array }

type Loaded = { key: string; bytes?: Uint8Array; truncated?: boolean; error?: string };

const NmrPreview: React.FC<NmrPreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const reader = useFolderReader({ fileUuid, shareToken, shareParentUuid, isFolder: false });
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const kind = kindOf(filename);
    const [load, setLoad] = useState<Loaded | null>(null);
    const [type, setType] = useState<NmrSampleType | null>(null);
    const [view, setView] = useState<View | null>(null);
    const [pars, setPars] = useState<{ key: string; value: NmrParameters } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                if (head.bytes.length < 8) throw new NmrError('empty');
                if (!signal.aborted) setLoad({ key: loadKey, bytes: head.bytes, truncated: head.truncated });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof NmrError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [url, loadKey]);

    // `acqus` sits beside a `fid`; a processed spectrum has `procs` beside it and `acqus` two folders up (`pdata/1/1r`).
    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        void (async () => {
            const read = async (path: string) => {
                const text = await reader.readText(path, { signal: controller.signal, maxBytes: 1024 * 1024 }).catch(() => null);
                return text === null ? null : parseBrukerPar(text);
            };
            const acqus = await read(kind === 'fid' ? 'acqus' : '../../acqus');
            const procs = kind === 'fid' ? null : await read('procs');
            if (!cancelled) setPars({ key: loadKey, value: nmrParameters(kind, acqus, procs) });
        })();
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [reader, kind, loadKey]);
    const parameters = pars && pars.key === loadKey ? pars.value : null;

    const cur = load && load.key === loadKey ? load : null;
    const guessed = useMemo(() => (cur?.bytes ? guessSampleType(cur.bytes) : null), [cur]);
    const eff: NmrSampleType = type ?? parameters?.type ?? guessed ?? 'i32le';
    const views: View[] = kind === 'fid' ? ['fid', 'spectrum', 'spectrumReal'] : ['points'];
    const effView: View = view && views.includes(view) ? view : views[0];

    const data = useMemo<NmrData | null>(() => {
        if (!cur?.bytes) return null;
        const v = readSamples(cur.bytes, eff, MAX_POINTS);
        if (kind !== 'fid') return { points: v };
        const f = splitComplex(v);
        return { fid: f, ...(effView === 'fid' ? {} : spectrumOf(f)) };
    }, [cur, eff, kind, effView]);

    if (!cur) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.lifeSci.parsing')}</StatusPane></div>;
    if (cur.error || !data) return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{cur.error === 'empty' ? t('preview.lifeSci.err_empty') : t('preview.lifeSci.errOther', { message: cur.error ?? '' })}</StatusPane></div>;

    const labels: Record<View, string> = {
        fid: t('preview.lifeSci.nmrFid'), spectrum: t('preview.lifeSci.nmrSpectrum'), spectrumReal: t('preview.lifeSci.nmrSpectrumReal'), points: t('preview.lifeSci.nmrPoints'),
    };
    const count = kind === 'fid' ? data.fid?.real.length ?? 0 : data.points?.length ?? 0;
    let plot: React.ReactNode = null;
    const ppm: PlotAxis | undefined = parameters?.axis ? { left: parameters.axis.left, right: parameters.axis.right, unit: 'ppm' } : undefined;
    const time: PlotAxis | undefined = parameters?.acquisitionMs ? { left: 0, right: parameters.acquisitionMs, unit: 'ms' } : undefined;
    if (kind !== 'fid' && data.points) plot = <Plot label={labels.points} series={[{ data: data.points }]} axis={kind === '1r' ? ppm : undefined} />;
    else if (effView === 'fid' && data.fid) plot = <Plot label={labels.fid} series={[{ data: data.fid.real }, { data: data.fid.imag, second: true }]} axis={time} />;
    else if (effView === 'spectrum' && data.magnitude) plot = <Plot label={labels.spectrum} series={[{ data: data.magnitude }]} axis={ppm} />;
    else if (data.real) plot = <Plot label={labels.spectrumReal} series={[{ data: data.real }]} axis={ppm} />;

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Activity size={15} />
                <span className="vw-bar-title">{filename}</span>
                {!narrow && <span className="vw-bar-note">NMR · {kind === 'fid' ? t('preview.lifeSci.complexPoints', { count }) : t('preview.lifeSci.realPoints', { count })}</span>}
                {views.length > 1 && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={effView} onChange={setView} stretch={narrow} items={views.map(k => ({ key: k, label: labels[k] }))} />
                    </div>
                )}
                <div className="vw-bar-actions">
                    <select className="vw-field" value={eff} onChange={e => setType(e.target.value as NmrSampleType)} aria-label={t('preview.lifeSci.sampleType')} title={t('preview.lifeSci.sampleType')}>
                        {NMR_TYPES.map(k => <option key={k} value={k}>{t(`preview.lifeSci.type_${k}`)}{k === guessed ? ` (${t('preview.lifeSci.guessed')})` : ''}</option>)}
                    </select>
                </div>
            </div>
            {cur.truncated && <div className="vw-note vw-note--ruled">{t('preview.lifeSci.truncated')}</div>}
            <div className="vw-scroll">
                <div className={styles.body}>
                    {plot}
                    {kind === 'fid' && effView === 'fid' && (
                        <div className={styles.legend}>
                            <span className={styles.keyA}>{t('preview.lifeSci.nmrReal')}</span>
                            <span className={styles.keyB}>{t('preview.lifeSci.nmrImag')}</span>
                        </div>
                    )}
                    <div className="vw-note">{t(kind === '2rr' ? 'preview.lifeSci.nmr2dNote' : parameters?.axis ? 'preview.lifeSci.nmrAxisFromPars' : 'preview.lifeSci.nmrAxisNote', { nucleus: parameters?.nucleus ?? '' })}</div>
                </div>
            </div>
        </div>
    );
};

export default NmrPreview;
