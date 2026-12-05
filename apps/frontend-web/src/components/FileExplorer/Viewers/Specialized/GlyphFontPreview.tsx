import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import type { GlyphFont } from './docFont/glyphFont';
import { MAX_FONT_BYTES, openGlyphFont } from './docFont/openGlyphFont';
import styles from './GlyphFontPreview.module.css';

// Fonts the browser cannot load, drawn from their own data: Type 1 (PFA, PFB),
// BDF, PCF and Windows FNT bitmaps, Glyphs and FontForge sources, and the
// metrics of an AFM. Every glyph is an SVG path in the font's units.

interface GlyphFontPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const PAGE = 512;

const GlyphFontPreview: React.FC<GlyphFontPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [font, setFont] = useState<GlyphFont | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [shown, setShown] = useState(PAGE);

    useEffect(() => {
        const controller = new AbortController();
        setFont(null);
        setError(null);
        setShown(PAGE);
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal: controller.signal });
                if (Number(res.headers.get('content-length') ?? 0) > MAX_FONT_BYTES) throw new Error(t('preview.docFont.tooLarge'));
                const bytes = new Uint8Array(await res.arrayBuffer());
                if (bytes.length > MAX_FONT_BYTES) throw new Error(t('preview.docFont.tooLarge'));
                const result = openGlyphFont(bytes, filename);
                if (!controller.signal.aborted) setFont(result);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, filename, t]);

    const viewBox = useMemo(() => (font ? font.cell.join(' ') : ''), [font]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!font) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    const cellWidth = Math.max(3, Math.min(8, font.cell[2] / font.cell[3] * 5));
    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{font.format}</span>
            </div>
            <div className={`vw-scroll ${styles.pane}`}>
                {font.notes.map((n) => <div key={n} className="vw-note">{t(`preview.docFont.${n}`, { defaultValue: n })}</div>)}
                <div className="vw-kv">
                    {font.info.map(([k, v], i) => (
                        <React.Fragment key={i}>
                            <span className="vw-kv-key">{t(`preview.docFont.${k}`, { defaultValue: k })}</span>
                            <span className="vw-kv-value">{v}</span>
                        </React.Fragment>
                    ))}
                </div>
                {font.table && (
                    <div className={styles.tableWrap}>
                        <table className="vw-table">
                            <thead><tr>{font.table.columns.map((c) => <th key={c}>{t(`preview.docFont.${c}`, { defaultValue: c })}</th>)}</tr></thead>
                            <tbody>
                                {font.table.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}
                            </tbody>
                        </table>
                    </div>
                )}
                {font.glyphs.length > 0 && (
                    <>
                        <h3 className={styles.title}>{t('preview.docFont.glyphCount', { shown: Math.min(shown, font.glyphs.length), total: font.total })}</h3>
                        <div className={styles.grid} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(calc(var(--space-12) * ${cellWidth / 5}), 1fr))` }}>
                            {font.glyphs.slice(0, shown).map((g, i) => (
                                <figure key={i} className={`vw-card ${styles.cell}`} title={g.label}>
                                    <svg className={styles.glyph} viewBox={viewBox} role="img" aria-label={g.label} preserveAspectRatio="xMidYMid meet">
                                        <path d={g.d} transform={font.flip ? 'scale(1 -1)' : undefined} />
                                    </svg>
                                    <figcaption className={styles.label}>{g.label}</figcaption>
                                </figure>
                            ))}
                        </div>
                        {shown < font.glyphs.length && (
                            <button type="button" className="ui-secondary-action" onClick={() => setShown(shown + PAGE)}>
                                {t('preview.docFont.showMore')}
                            </button>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default GlyphFontPreview;
