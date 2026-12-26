import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Blocks, ChevronLeft, ChevronRight, Maximize2 } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementWidth } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { useFileUrls } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import LegoScene, { type Marker } from './LegoScene';
import { LegoArchiveError, openLxf, openStudio } from './lego/archive';
import { LdrawError, parseLdraw } from './lego/ldraw';
import { LxfmlError, parseLxfml } from './lego/lxf';
import { flatten, inventory, submodelTree, type InventoryRow, type LegoModel } from './lego/model';
import { describeColor } from './lego/palette';
import styles from './LegoPreview.module.css';

// LEGO models: LDraw (.ldr, .mpd), LEGO Digital Designer (.lxf, .lxfml) and BrickLink Studio (.io).
// The parts list (part x colour x count), the submodel tree, the build steps, and where each part
// sits as a coloured box. The shapes of the parts are not drawn: they are LDraw's part library.

interface LegoPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'parts' | 'steps' | 'model' | 'image' | 'source';

/** Larger than any model file: the bytes are all read before they are parsed. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_ROWS = 1500;
const MAX_SOURCE_CHARS = 400_000;

interface Loaded {
    key: string;
    model?: LegoModel;
    error?: string;
}

async function openModel(filename: string, bytes: Uint8Array): Promise<LegoModel> {
    const ext = (filename.split('.').pop() ?? '').toLowerCase();
    if (ext === 'io') return openStudio(bytes, filename);
    if (ext === 'lxf') return openLxf(bytes, filename);
    const text = new TextDecoder('utf-8').decode(bytes);
    return ext === 'lxfml' ? parseLxfml(text, null, filename) : parseLdraw(text, filename);
}

const LegoPreview: React.FC<LegoPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const contentUrl = urls.contentUrl(fileUuid);
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;

    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;

    const [result, setResult] = useState<Loaded | null>(null);
    const current = result?.key === loadKey ? result : null;
    const model = current?.model ?? null;

    const [pick, setPick] = useState<{ key: string; tab: Tab } | null>(null);
    const [scopeIndex, setScopeIndex] = useState<{ key: string; index: number } | null>(null);
    const [stepPick, setStepPick] = useState<{ key: string; step: number } | null>(null);
    const [query, setQuery] = useState('');
    const [fitToken, setFitToken] = useState(0);
    const [pictureUrl, setPictureUrl] = useState<{ key: string; url: string } | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(contentUrl, MAX_FILE_BYTES, { signal });
                if (head.truncated) throw new LegoArchiveError('NO_MODEL');
                const opened = await openModel(filename, head.bytes);
                if (!signal.aborted) setResult({ key: loadKey, model: opened });
            } catch (e) {
                if (signal.aborted) return;
                const code = e instanceof LegoArchiveError || e instanceof LdrawError || e instanceof LxfmlError ? e.code : e instanceof Error ? e.message : String(e);
                setResult({ key: loadKey, error: code });
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, loadKey]);

    // The picture the file carries, as an object URL that is given back when it goes.
    useEffect(() => {
        const bytes = model?.picture;
        if (!bytes) return;
        const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'image/png' }));
        const timer = setTimeout(() => setPictureUrl({ key: loadKey, url }), 0);
        return () => {
            clearTimeout(timer);
            URL.revokeObjectURL(url);
        };
    }, [model, loadKey]);

    const tabs: Tab[] = useMemo(() => {
        const out: Tab[] = [];
        if (model?.picture) out.push('image');
        out.push('parts', 'steps', 'model');
        if (model?.source !== null && model?.source !== undefined) out.push('source');
        return out;
    }, [model]);
    const tab: Tab = pick?.key === loadKey && tabs.includes(pick.tab) ? pick.tab : tabs[0];

    const subs = useMemo(() => model?.subs ?? [], [model]);
    const scope = subs[scopeIndex?.key === loadKey ? Math.min(scopeIndex.index, subs.length - 1) : 0] ?? null;
    const flat = useMemo(() => (scope ? flatten(scope) : null), [scope]);
    const rows = useMemo(() => (flat ? inventory(flat.placed) : []), [flat]);
    const tree = useMemo(() => (subs[0] ? submodelTree(subs[0]) : []), [subs]);
    const stepCount = flat?.stepCount ?? 0;
    const step = stepCount === 0 ? 0 : Math.min(stepPick?.key === `${loadKey}|${scope?.name}` ? stepPick.step : stepCount - 1, stepCount - 1);
    const setStep = (s: number) => setStepPick({ key: `${loadKey}|${scope?.name}`, step: Math.max(0, Math.min(stepCount - 1, s)) });

    const markers: readonly Marker[] = useMemo(() => {
        if (!flat || !model) return [];
        const cache = new Map<number, string | null>();
        const hexOf = (code: number) => {
            if (!cache.has(code)) cache.set(code, describeColor(model.colorSpace, code).hex);
            return cache.get(code) ?? null;
        };
        return flat.placed.map((p) => ({ x: p.x, y: p.y, z: p.z, step: p.step, hex: hexOf(p.color) }));
    }, [flat, model]);

    const stepRows = useMemo(() => (flat ? inventory(flat.placed.filter((p) => p.step === step)) : []), [flat, step]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q || !model) return rows;
        return rows.filter((r) => r.part.toLowerCase().includes(q) || describeColor(model.colorSpace, r.color).name.toLowerCase().includes(q));
    }, [rows, query, model]);

    const errorText = (code: string): string => {
        if (code === 'NOT_LDRAW') return t('preview.lego.notLdraw');
        if (code === 'NOT_LXFML') return t('preview.lego.notLxfml');
        if (code === 'NOT_ZIP') return t('preview.lego.notZip');
        if (code === 'ENCRYPTED') return t('preview.lego.encrypted');
        if (code === 'NO_MODEL') return t('preview.lego.noModel');
        return t('preview.lego.failed', { message: code });
    };

    const partRow = (r: InventoryRow) => {
        const info = model ? describeColor(model.colorSpace, r.color) : { hex: null, name: '' };
        return (
            <tr key={`${r.part}|${r.color}`}>
                <td><span className={styles.colorCell}><span className="vw-swatch" style={info.hex ? { background: info.hex } : undefined} />{info.name}</span></td>
                <td className={styles.partCell}>{r.part}</td>
                <td className={styles.countColumn}>{r.count.toLocaleString()}</td>
            </tr>
        );
    };

    const tableOf = (list: InventoryRow[]) => (
        <table className="vw-table vw-table--numeric">
            <thead>
                <tr>
                    <th>{t('preview.lego.color')}</th>
                    <th>{t('preview.lego.partNo')}</th>
                    <th className={styles.countColumn}>{t('preview.lego.count')}</th>
                </tr>
            </thead>
            <tbody>{list.slice(0, MAX_ROWS).map(partRow)}</tbody>
        </table>
    );

    const scopeNote = scope && subs.length > 1 ? <span>{t('preview.lego.scope', { name: scope.title || scope.name })}</span> : null;
    const tabItems = tabs.map((k) => ({ key: k, label: t(`preview.lego.tab_${k}`) }));

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Blocks size={15} />
                <span className="vw-bar-title">{filename}</span>
                {model && flat && !narrow && (
                    <span className="vw-bar-note ui-text-ellipsis">
                        {model.title} · {t('preview.lego.pieces', { count: flat.placed.length })} · {t('preview.lego.kinds', { count: rows.length })}
                    </span>
                )}
                {model && (
                    <div className="vw-bar-tabs">
                        <ViewModeTabs active={tab} items={tabItems} onChange={(k) => setPick({ key: loadKey, tab: k })} stretch={narrow} />
                    </div>
                )}
                {model && tab === 'steps' && (
                    <div className="vw-bar-actions">
                        <button type="button" className="ui-tab-btn" onClick={() => setFitToken((n) => n + 1)} title={t('preview.fitToScreen')} aria-label={t('preview.fitToScreen')}>
                            <Maximize2 size={13} />
                        </button>
                    </div>
                )}
            </div>

            <div className={`${styles.body} ${tab === 'steps' ? (narrow ? styles.stepsColumn : styles.stepsRow) : ''}`}>
                {!current && <StatusPane tone="loading">{t('preview.lego.loading')}</StatusPane>}
                {current?.error && <StatusPane tone="error">{errorText(current.error)}</StatusPane>}

                {model && flat && tab === 'parts' && (
                    <div className={styles.pane}>
                        <div className={`vw-note vw-note--ruled ${styles.toolbar}`}>
                            <input
                                type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                                placeholder={t('preview.lego.search')} className={`vw-field ${styles.search}`} aria-label={t('preview.lego.search')}
                            />
                            <span>{t('preview.lego.pieces', { count: flat.placed.length })} · {t('preview.lego.kinds', { count: rows.length })}</span>
                            {scopeNote}
                        </div>
                        {model.notes.includes('noLibrary') && <div className="vw-note vw-note--ruled">{t('preview.lego.noLibrary')}</div>}
                        {flat.truncated && <div className="vw-note vw-note--ruled">{t('preview.lego.truncated')}</div>}
                        <div className={`vw-scroll ${styles.scroll}`}>
                            {filtered.length === 0 ? <StatusPane filled={false}>{t('preview.lego.noMatch')}</StatusPane> : tableOf(filtered)}
                            {filtered.length > MAX_ROWS && <div className="vw-note">{t('preview.lego.rowsCapped', { count: MAX_ROWS })}</div>}
                        </div>
                    </div>
                )}

                {model && flat && tab === 'steps' && (
                    <>
                        <div className="vw-stage vw-stage--grab">
                            <LegoScene markers={markers} step={stepCount > 1 ? step : Number.MAX_SAFE_INTEGER} fitToken={fitToken} />
                            {markers.length > 0 && <div className="vw-plate vw-plate--top-left vw-hint">{t('preview.lego.markersNote')}</div>}
                            {stepCount > 1 && (
                                <div className="vw-plate vw-plate--bottom">
                                    <button type="button" className="vw-media-btn" onClick={() => setStep(step - 1)} disabled={step === 0} title={t('preview.lego.prevStep')} aria-label={t('preview.lego.prevStep')}><ChevronLeft size={14} /></button>
                                    <button type="button" className="vw-media-btn" onClick={() => setStep(step + 1)} disabled={step >= stepCount - 1} title={t('preview.lego.nextStep')} aria-label={t('preview.lego.nextStep')}><ChevronRight size={14} /></button>
                                    <input
                                        type="range" min={0} max={stepCount - 1} step={1} value={step}
                                        onChange={(e) => setStep(+e.target.value)}
                                        className={`${styles.slider} ${narrow ? styles.sliderNarrow : styles.sliderWide}`} aria-label={t('preview.lego.step')}
                                    />
                                    <span>{step + 1} / {stepCount}</span>
                                </div>
                            )}
                        </div>
                        <div className={`vw-scroll ${styles.stepList} ${styles.padded} ${narrow ? styles.stepListNarrow : ''}`}>
                            <div className="vw-section">
                                {stepCount > 1 ? t('preview.lego.stepOf', { step: step + 1, total: stepCount }) : t('preview.lego.allParts')}
                            </div>
                            {scopeNote && <div className="vw-note">{scopeNote}</div>}
                            {model.notes.includes('noSteps') && <div className="vw-note">{t('preview.lego.noSteps')}</div>}
                            {stepRows.length === 0 ? <StatusPane filled={false}>{t('preview.lego.emptyStep')}</StatusPane> : tableOf(stepRows)}
                        </div>
                    </>
                )}

                {model && tab === 'model' && (
                    <div className={`vw-scroll ${styles.scroll} ${styles.padded}`}>
                        <div className="vw-section">{t('preview.lego.info')}</div>
                        <div className="vw-kv">
                            <span className="vw-kv-key">{t('preview.lego.label_Title')}</span>
                            <span className="vw-kv-value">{model.title}</span>
                            {model.meta.map(([k, v]) => (
                                <React.Fragment key={k}>
                                    <span className="vw-kv-key">{t(`preview.lego.label_${k}`, { defaultValue: k })}</span>
                                    <span className="vw-kv-value">{v}</span>
                                </React.Fragment>
                            ))}
                        </div>
                        <div className="vw-section">{t('preview.lego.submodels')}<span className="vw-row-count">{subs.length}</span></div>
                        {tree.map(({ sub, depth, times }, i) => {
                            const index = subs.indexOf(sub);
                            const own = sub.steps.reduce((n, s) => n + s.refs.length, 0);
                            return (
                                <button
                                    key={`${i}|${sub.name}`} type="button" aria-pressed={sub === scope}
                                    className={`vw-row ${styles.treeRow}${sub === scope ? ' is-active' : ''}`}
                                    style={{ paddingInlineStart: `calc(var(--space-4) + ${depth} * var(--space-5))` }}
                                    onClick={() => { setScopeIndex({ key: loadKey, index }); setPick({ key: loadKey, tab: 'parts' }); }}
                                >
                                    <span className="vw-row-name" title={sub.name}>{sub.title || sub.name}{times > 1 ? ` ×${times}` : ''}</span>
                                    <span className="vw-row-count">{t('preview.lego.refsAndSteps', { refs: own, steps: sub.steps.length })}</span>
                                </button>
                            );
                        })}
                        {model.notes.includes('noLibrary') && <div className="vw-note">{t('preview.lego.noLibrary')}</div>}
                    </div>
                )}

                {model && tab === 'image' && (
                    <div className="vw-stage vw-stage--checker">
                        {pictureUrl?.key === loadKey && <img src={pictureUrl.url} alt={t('preview.lego.pictureAlt')} className={styles.picture} />}
                    </div>
                )}

                {model?.source != null && tab === 'source' && (
                    <div className={`vw-scroll ${styles.scroll}`}>
                        <pre className={`vw-code ${styles.source}`}>{model.source.slice(0, MAX_SOURCE_CHARS)}</pre>
                        {model.source.length > MAX_SOURCE_CHARS && <div className="vw-note">{t('preview.lego.sourceCapped', { count: MAX_SOURCE_CHARS })}</div>}
                    </div>
                )}
            </div>
        </div>
    );
};

export default LegoPreview;
