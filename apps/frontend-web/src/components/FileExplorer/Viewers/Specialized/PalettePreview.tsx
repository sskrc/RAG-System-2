import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Palette } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useFileUrls } from '../Common/ShareContext';
import { copyTextToClipboard } from '../../../../utils/clipboard';
import { useFileBytes } from './imageExtra/useFileBytes';
import { rgbToCmyk, rgbToLab, toHex } from './palette/color';
import { parsePalette, type Swatch } from './palette/parse';
import styles from './PalettePreview.module.css';

// Colour palettes (.aco .gpl .act .ase .pal): a grid of swatches and a table, with
// the value of each colour in HEX, RGB, CMYK and Lab and a button that copies it.

interface PalettePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type View = 'grid' | 'list';

const MAX_BYTES = 8 * 1024 * 1024;
const LIST_LIMIT = 2000;

const rgbText = (s: Swatch) => s.rgb.map((v) => Math.round(v)).join(', ');
const cmykText = (s: Swatch) => rgbToCmyk(s.rgb).map((v) => Math.round(v * 100)).join(', ');
const labText = (s: Swatch) => rgbToLab(s.rgb).map((v) => v.toFixed(1)).join(', ');
const nativeText = (s: Swatch) => `${s.model} ${s.values.map((v) => Math.round(v * 100) / 100).join(', ')}`;

const CopyButton: React.FC<{ text: string; label: string }> = ({ text, label }) => {
    const [done, setDone] = useState(false);
    return (
        <button
            type="button"
            className="ui-icon-button"
            aria-label={label}
            title={label}
            onClick={() => { void copyTextToClipboard(text).then((ok) => { setDone(ok); window.setTimeout(() => setDone(false), 1200); }); }}
        >
            {done ? <Check size={14} /> : <Copy size={14} />}
        </button>
    );
};

const PalettePreview: React.FC<PalettePreviewProps> = ({ fileUuid, filename, shareToken, shareParentUuid }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken, shareParentUuid });
    const state = useFileBytes(urls.contentUrl(fileUuid), MAX_BYTES);
    const [view, setView] = useState<View>('grid');
    const [picked, setPicked] = useState<Swatch | null>(null);
    const parsed = useMemo(() => {
        if (state.status !== 'ready') return null;
        try { return { palette: parsePalette(state.bytes, filename) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    }, [state, filename]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('common.loading')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{state.message}</StatusPane>;
    if (!parsed) return null;
    if ('error' in parsed) return <StatusPane tone="error">{t('preview.imageExtra.palette.unreadable', { reason: parsed.error })}</StatusPane>;
    const { palette } = parsed;
    const total = palette.groups.reduce((a, g) => a + g.swatches.length, 0);
    if (total === 0) return <StatusPane tone="info">{t('preview.imageExtra.palette.empty')}</StatusPane>;
    const flat = palette.groups.flatMap((g) => g.swatches);
    const shown = picked ?? flat[0];

    return (
        <div className="vw-shell">
            <div className={`vw-bar ${styles.header}`}>
                <span className={styles.chip}><Palette size={13} />{palette.format}</span>
                {palette.name && <span className="vw-bar-title">{palette.name}</span>}
                <span className={styles.chip}>{t('preview.imageExtra.palette.count', { count: total })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={view}
                        onChange={setView}
                        items={[
                            { key: 'grid', label: t('preview.imageExtra.palette.grid') },
                            { key: 'list', label: t('preview.imageExtra.palette.list') },
                        ]}
                    />
                </div>
            </div>
            <div className={`vw-ground vw-scroll ${styles.body}`}>
                {view === 'grid' ? (
                    <>
                        {palette.groups.map((g, gi) => (
                            <section key={gi} className={styles.group}>
                                {g.name && <h3 className="vw-section">{g.name}</h3>}
                                <div className={styles.grid}>
                                    {g.swatches.map((s, i) => (
                                        <button
                                            key={i}
                                            type="button"
                                            className={`${styles.swatch}${s === shown ? ` ${styles.isPicked}` : ''}`}
                                            style={{ background: toHex(s.rgb) }}
                                            aria-label={`${s.name || toHex(s.rgb)} ${toHex(s.rgb)}`}
                                            aria-pressed={s === shown}
                                            title={`${s.name ? `${s.name} ` : ''}${toHex(s.rgb)}`}
                                            onClick={() => setPicked(s)}
                                        />
                                    ))}
                                </div>
                            </section>
                        ))}
                    </>
                ) : (
                    <table className="vw-table">
                        <thead>
                            <tr>
                                <th className={styles.headCell} />
                                <th className={styles.headCell}>{t('preview.imageExtra.palette.name')}</th>
                                <th className={styles.headCell}>HEX</th><th className={styles.headCell}>RGB</th><th className={styles.headCell}>CMYK %</th><th className={styles.headCell}>Lab</th><th className={styles.headCell} />
                            </tr>
                        </thead>
                        <tbody>
                            {flat.slice(0, LIST_LIMIT).map((s, i) => (
                                <tr key={i}>
                                    <td className={styles.cell}><span className={styles.dot} style={{ background: toHex(s.rgb) }} /></td>
                                    <td className={styles.cell}>{s.name}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{toHex(s.rgb)}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{rgbText(s)}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{cmykText(s)}</td>
                                    <td className={`${styles.cell} ${styles.mono}`}>{labText(s)}</td>
                                    <td className={styles.cell}><CopyButton text={toHex(s.rgb)} label={t('preview.imageExtra.palette.copyHex', { hex: toHex(s.rgb) })} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
                {view === 'list' && flat.length > LIST_LIMIT && <p className="vw-note">{t('preview.imageExtra.palette.listLimit', { count: LIST_LIMIT })}</p>}
                {palette.truncated && <p className="vw-note">{t('preview.imageExtra.palette.truncated')}</p>}
            </div>
            {view === 'grid' && shown && (
                <div className={`vw-bar vw-bar--bottom ${styles.detail}`}>
                    <span className={styles.big} style={{ background: toHex(shown.rgb) }} />
                    <div className={styles.facts}>
                        <strong>{shown.name || toHex(shown.rgb)}</strong>
                        <span className={styles.mono}>{toHex(shown.rgb)} · RGB {rgbText(shown)} · CMYK {cmykText(shown)} · Lab {labText(shown)}</span>
                        {shown.model !== 'RGB' && <span className={styles.mono}>{t('preview.imageExtra.palette.stored', { value: nativeText(shown) })}</span>}
                    </div>
                    <CopyButton text={toHex(shown.rgb)} label={t('preview.imageExtra.palette.copyHex', { hex: toHex(shown.rgb) })} />
                </div>
            )}
        </div>
    );
};

export default PalettePreview;
