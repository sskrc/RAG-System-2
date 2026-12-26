import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import {
    MassSpecError, fillTic, parseMgf, parseMzml, parseMzxml, type MsFile, type Peaks, type Spectrum,
} from './lifeSci/massSpec';
import { PLOT_H, PLOT_W, compact, extent, linePath, stickPath } from './lifeSci/seriesPath';
import styles from './MassSpecPreview.module.css';

// Mass spectrometry (mzML, mzXML, MGF): the spectra as a list, the total ion
// chromatogram over retention time (click to pick a scan) and the selected
// spectrum as sticks.

interface MassSpecPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const LIST_STEP = 500;

type Tab = 'view' | 'raw';
type Loaded = { key: string; file?: MsFile; raw?: string; error?: string };

const rtText = (s: number | null) => (s === null ? '-' : s >= 120 ? `${(s / 60).toFixed(2)} min` : `${s.toFixed(2)} s`);

const Tic: React.FC<{ spectra: Spectrum[]; selected: number; onPick: (index: number) => void }> = ({ spectra, selected, onPick }) => {
    const { t } = useTranslation();
    const pts = useMemo(() => spectra.filter(s => s.tic !== null), [spectra]);
    const hasRt = pts.some(s => s.rt !== null);
    const xs = useMemo(() => pts.map((s, i) => (hasRt ? s.rt ?? 0 : i)), [pts, hasRt]);
    const ys = useMemo(() => pts.map(s => s.tic ?? 0), [pts]);
    const [x0, x1] = extent(xs);
    const [, y1] = extent(ys);
    const d = useMemo(() => linePath(xs, ys, x0, x1, 0, y1 || 1), [xs, ys, x0, x1, y1]);
    if (pts.length < 2) return <div className="vw-note">{t('preview.lifeSci.noTic')}</div>;
    const sel = pts.findIndex(s => s.index === selected);
    const marker = sel >= 0 ? ((xs[sel] - x0) / (x1 - x0 || 1)) * PLOT_W : -1;
    const pickAt = (clientX: number, rect: DOMRect) => {
        const x = x0 + ((clientX - rect.left) / Math.max(1, rect.width)) * (x1 - x0);
        let best = 0;
        for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
        onPick(pts[best].index);
    };
    const step = (dir: number) => {
        const at = Math.max(0, sel) + dir;
        if (at >= 0 && at < pts.length) onPick(pts[at].index);
    };
    return (
        <div className={styles.plotBox}>
            <div className={styles.plotTitle}>{t('preview.lifeSci.tic')}</div>
            <button
                type="button" className={styles.plotButton} aria-label={t('preview.lifeSci.ticPick')} title={t('preview.lifeSci.ticPick')}
                onClick={e => pickAt(e.clientX, e.currentTarget.getBoundingClientRect())}
                onKeyDown={e => {
                    if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
                }}
            >
                <svg className={styles.plot} viewBox={`0 0 ${PLOT_W} ${PLOT_H}`} preserveAspectRatio="none" aria-hidden="true">
                    <path className={styles.line} d={d} />
                    {marker >= 0 && <path className={styles.marker} d={`M${marker} 0V${PLOT_H}`} />}
                </svg>
            </button>
            <div className={styles.axis}><span>{hasRt ? rtText(x0) : '#1'}</span><span>{compact(y1)}</span><span>{hasRt ? rtText(x1) : `#${pts.length}`}</span></div>
        </div>
    );
};

const SpectrumPlot: React.FC<{ spectrum: Spectrum }> = ({ spectrum }) => {
    const { t } = useTranslation();
    const state = useMemo<{ peaks: Peaks | null; error: boolean }>(() => {
        try { return { peaks: spectrum.decode(), error: false }; } catch { return { peaks: null, error: true }; }
    }, [spectrum]);
    const { peaks } = state;
    const view = useMemo(() => {
        if (!peaks || peaks.mz.length === 0) return null;
        const [x0, x1] = extent(peaks.mz);
        const [, ymax] = extent(peaks.intensity);
        const pad = (x1 - x0) * 0.02 || 1;
        const lo = x0 - pad;
        const hi = x1 + pad;
        const profile = spectrum.centroid === false && peaks.mz.length > 200;
        const d = profile ? linePath(peaks.mz, peaks.intensity, lo, hi, 0, ymax || 1) : stickPath(peaks.mz, peaks.intensity, lo, hi, ymax || 1);
        const idx = Array.from(peaks.intensity.keys()).sort((a, b) => peaks.intensity[b] - peaks.intensity[a]).slice(0, 10);
        return { lo, hi, ymax, d, profile, top: idx.map(i => [peaks.mz[i], peaks.intensity[i]] as const) };
    }, [peaks, spectrum.centroid]);
    if (state.error) return <div className="vw-note">{t('preview.lifeSci.msDecodeFailed')}</div>;
    if (!view || !peaks) return <div className="vw-note">{t('preview.lifeSci.noPeaks')}</div>;
    return (
        <div className={styles.plotBox}>
            <div className={styles.plotTitle}>{t('preview.lifeSci.spectrum')} · {t('preview.lifeSci.peaksCount', { count: peaks.mz.length })}{view.profile ? ` · ${t('preview.lifeSci.profile')}` : ''}</div>
            <svg className={styles.plot} viewBox={`0 0 ${PLOT_W} ${PLOT_H}`} preserveAspectRatio="none" role="img" aria-label={t('preview.lifeSci.spectrum')}>
                <path className={view.profile ? styles.line : styles.stick} d={view.d} />
            </svg>
            <div className={styles.axis}><span>m/z {compact(view.lo)}</span><span>{t('preview.lifeSci.maxIntensity')} {compact(view.ymax)}</span><span>m/z {compact(view.hi)}</span></div>
            <table className="vw-table">
                <thead><tr><th>m/z</th><th>{t('preview.lifeSci.intensity')}</th></tr></thead>
                <tbody>{view.top.map(([mz, it]) => <tr key={mz} className="vw-row"><td>{mz.toFixed(4)}</td><td>{compact(it)}</td></tr>)}</tbody>
            </table>
        </div>
    );
};

const MsView: React.FC<{ file: MsFile; filename: string; narrow: boolean }> = ({ file, filename, narrow }) => {
    const { t } = useTranslation();
    const [selected, setSelected] = useState(0);
    const [level, setLevel] = useState(0);
    const [shown, setShown] = useState(LIST_STEP);
    const levels = useMemo(() => [...new Set(file.spectra.map(s => s.msLevel))].sort((a, b) => a - b), [file]);
    const list = useMemo(() => (level === 0 ? file.spectra : file.spectra.filter(s => s.msLevel === level)), [file, level]);
    const spectrum = file.spectra[Math.min(selected, file.spectra.length - 1)];
    const [rtLo, rtHi] = extent(file.spectra.map(s => s.rt ?? 0));
    const hasRt = file.spectra.some(s => s.rt !== null);
    return (
        <div className={narrow ? styles.mainNarrow : styles.main}>
            <div className={styles.list}>
                <div className={styles.listHead}>
                    <select className="vw-field" value={level} onChange={e => { setLevel(Number(e.target.value)); setShown(LIST_STEP); }} aria-label={t('preview.lifeSci.msLevel')}>
                        <option value={0}>{t('preview.lifeSci.allLevels')}</option>
                        {levels.map(l => <option key={l} value={l}>MS{l}</option>)}
                    </select>
                    <span className="vw-note">{t('preview.lifeSci.spectraCount', { count: list.length })}</span>
                </div>
                <div className={`vw-scroll ${styles.listBody}`}>
                    {list.slice(0, shown).map(s => (
                        <button key={s.index} type="button" className={`vw-row${s.index === spectrum.index ? ' is-active' : ''}`} onClick={() => setSelected(s.index)}>
                            <span className="vw-row-name ui-text-ellipsis" title={s.id}>#{s.index + 1} MS{s.msLevel}{s.precursorMz !== null ? ` → ${s.precursorMz.toFixed(2)}` : ''}</span>
                            <span className="vw-row-count">{rtText(s.rt)}</span>
                        </button>
                    ))}
                    {list.length > shown && (
                        <button type="button" className="ui-tab-btn" onClick={() => setShown(n => n + LIST_STEP)}>{t('preview.lifeSci.showMore', { count: list.length - shown })}</button>
                    )}
                </div>
            </div>
            <div className={`vw-scroll ${styles.detail}`}>
                <div className="vw-kv">
                    <span className="vw-kv-key">{t('preview.lifeSci.format')}</span><span className="vw-kv-value">{file.format === 'mzml' ? 'mzML' : file.format === 'mzxml' ? 'mzXML' : 'MGF'} · {filename}</span>
                    <span className="vw-kv-key">{t('preview.lifeSci.spectra')}</span>
                    <span className="vw-kv-value">{file.spectra.length.toLocaleString()} ({levels.map(l => `MS${l}: ${file.spectra.filter(s => s.msLevel === l).length}`).join(', ')})</span>
                    {hasRt && <><span className="vw-kv-key">{t('preview.lifeSci.rtRange')}</span><span className="vw-kv-value">{rtText(rtLo)} – {rtText(rtHi)}</span></>}
                    {file.info.map(([k, v]) => <React.Fragment key={k}><span className="vw-kv-key">{t(`preview.lifeSci.info_${k}`)}</span><span className="vw-kv-value">{v}</span></React.Fragment>)}
                </div>
                <Tic spectra={file.spectra} selected={spectrum.index} onPick={setSelected} />
                <div className="vw-section">#{spectrum.index + 1} · {spectrum.id}</div>
                <div className="vw-kv">
                    <span className="vw-kv-key">{t('preview.lifeSci.msLevel')}</span><span className="vw-kv-value">MS{spectrum.msLevel}{spectrum.polarity ? ` (${spectrum.polarity})` : ''}</span>
                    <span className="vw-kv-key">{t('preview.lifeSci.rt')}</span><span className="vw-kv-value">{rtText(spectrum.rt)}</span>
                    {spectrum.precursorMz !== null && <><span className="vw-kv-key">{t('preview.lifeSci.precursor')}</span><span className="vw-kv-value">{spectrum.precursorMz.toFixed(4)}{spectrum.charge ? ` (${spectrum.charge}+)` : ''}</span></>}
                    {spectrum.tic !== null && <><span className="vw-kv-key">TIC</span><span className="vw-kv-value">{compact(spectrum.tic)}</span></>}
                    {spectrum.basePeakMz !== null && <><span className="vw-kv-key">{t('preview.lifeSci.basePeak')}</span><span className="vw-kv-value">{spectrum.basePeakMz.toFixed(4)}{spectrum.basePeakIntensity !== null ? ` (${compact(spectrum.basePeakIntensity)})` : ''}</span></>}
                </div>
                <SpectrumPlot key={spectrum.index} spectrum={spectrum} />
            </div>
        </div>
    );
};

const MassSpecPreview: React.FC<MassSpecPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const [load, setLoad] = useState<Loaded | null>(null);
    const [tab, setTab] = useState<Tab>('view');

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                await new Promise(r => setTimeout(r, 0));
                const text = new TextDecoder().decode(head.bytes);
                const n = filename.toLowerCase();
                const file = n.endsWith('.mzxml') ? parseMzxml(text, head.truncated) : n.endsWith('.mgf') ? parseMgf(text, head.truncated) : parseMzml(text, head.truncated);
                fillTic(file);
                if (!signal.aborted) setLoad({ key: loadKey, file, raw: text.slice(0, 256 * 1024) });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof MassSpecError ? e.code : (e instanceof Error ? e.message : String(e)) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const cur = load && load.key === loadKey ? load : null;
    if (!cur) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.lifeSci.parsing')}</StatusPane></div>;
    if (cur.error || !cur.file) {
        const known = cur.error === 'notMs' || cur.error === 'empty';
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{known ? t(`preview.lifeSci.err_${cur.error}`) : t('preview.lifeSci.errOther', { message: cur.error ?? '' })}</StatusPane></div>;
    }
    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Activity size={15} />
                <span className="vw-bar-title">{filename}</span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} onChange={setTab} stretch={narrow} items={[{ key: 'view', label: t('preview.lifeSci.tabSpectra') }, { key: 'raw', label: t('preview.lifeSci.tabRaw') }]} />
                </div>
            </div>
            {cur.file.truncated && <div className="vw-note vw-note--ruled">{t('preview.lifeSci.truncated')}</div>}
            {tab === 'view' ? <MsView file={cur.file} filename={filename} narrow={narrow} /> : <div className="vw-scroll"><pre className={styles.pre}>{cur.raw}</pre></div>}
        </div>
    );
};

export default MassSpecPreview;
