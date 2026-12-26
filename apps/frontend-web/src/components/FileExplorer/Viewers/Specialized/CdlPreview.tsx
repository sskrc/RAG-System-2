import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { applyCdl, parseCdl, type CdlCorrection, type CdlFile, type Rgb } from './cdl/parse';
import styles from './CdlPreview.module.css';

// ASC CDL (.cdl, .ccc): the Slope / Offset / Power / Saturation of each colour
// correction as a table, and a test card (grey ramp, hue sweep, colour bars)
// drawn before and after the correction is applied to it.

interface CdlPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const CARD_W = 320;
const CARD_H = 96;
const ROW_H = CARD_H / 3;
const BARS: Rgb[] = [[0.75, 0.75, 0.75], [0.75, 0.75, 0], [0, 0.75, 0.75], [0, 0.75, 0], [0.75, 0, 0.75], [0.75, 0, 0], [0, 0, 0.75], [0.1, 0.1, 0.1]];
const MAX_BYTES = 16 * 1024 * 1024;

function hsv(h: number): Rgb {
    const s = 0.85;
    const v = 0.85;
    const f = (n: number) => {
        const k = (n + h * 6) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)];
}

function cardColor(x: number, y: number): Rgb {
    if (y < ROW_H) return [x / (CARD_W - 1), x / (CARD_W - 1), x / (CARD_W - 1)];
    if (y < 2 * ROW_H) return hsv(x / CARD_W);
    return BARS[Math.min(BARS.length - 1, Math.floor((x / CARD_W) * BARS.length))];
}

function paint(canvas: HTMLCanvasElement, c: CdlCorrection | null): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(CARD_W, CARD_H);
    for (let y = 0; y < CARD_H; y++) {
        for (let x = 0; x < CARD_W; x++) {
            const base = cardColor(x, y);
            const out = c ? applyCdl(c, base) : base;
            const o = (y * CARD_W + x) * 4;
            img.data[o] = Math.round(out[0] * 255);
            img.data[o + 1] = Math.round(out[1] * 255);
            img.data[o + 2] = Math.round(out[2] * 255);
            img.data[o + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
}

const fmt = (v: number) => (Math.round(v * 1e6) / 1e6).toString();

const CdlCard: React.FC<{ c: CdlCorrection; index: number }> = ({ c, index }) => {
    const { t } = useTranslation();
    const beforeRef = useRef<HTMLCanvasElement>(null);
    const afterRef = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        if (beforeRef.current) paint(beforeRef.current, null);
        if (afterRef.current) paint(afterRef.current, c);
    }, [c]);
    const rows: [string, Rgb][] = [
        [t('preview.cdl.slope'), c.slope],
        [t('preview.cdl.offset'), c.offset],
        [t('preview.cdl.power'), c.power],
    ];
    return (
        <section className="vw-card">
            <div className={styles.cardTitle}>{c.id || t('preview.cdl.untitled', { n: index + 1 })}</div>
            {c.descriptions.map((d, i) => <div key={i} className={styles.description}>{d}</div>)}
            <table className={`vw-table vw-table--numeric ${styles.sopTable}`}>
                <thead><tr><th />{['R', 'G', 'B'].map((ch) => <th key={ch}>{ch}</th>)}</tr></thead>
                <tbody>
                    {rows.map(([label, v]) => (
                        <tr key={label}><th>{label}</th>{v.map((x, i) => <td key={i}>{fmt(x)}</td>)}</tr>
                    ))}
                    <tr><th>{t('preview.cdl.saturation')}</th><td colSpan={3}>{fmt(c.saturation)}</td></tr>
                </tbody>
            </table>
            <div className={styles.cards}>
                <figure className={styles.figure}>
                    <canvas ref={beforeRef} className={styles.canvas} width={CARD_W} height={CARD_H} role="img" aria-label={t('preview.cdl.before')} />
                    <figcaption className={styles.caption}>{t('preview.cdl.before')}</figcaption>
                </figure>
                <figure className={styles.figure}>
                    <canvas ref={afterRef} className={styles.canvas} width={CARD_W} height={CARD_H} role="img" aria-label={t('preview.cdl.after')} />
                    <figcaption className={styles.caption}>{t('preview.cdl.after')}</figcaption>
                </figure>
            </div>
        </section>
    );
};

const CdlPreview: React.FC<CdlPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const [text, setText] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<'cdl' | 'source'>('cdl');
    const [file, setFile] = useState<CdlFile | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        setText(null);
        setFile(null);
        setError(null);
        void (async () => {
            try {
                const res = await apiFetch(contentUrl, { signal });
                const buf = await res.arrayBuffer();
                if (buf.byteLength > MAX_BYTES) throw new Error(t('preview.cdl.tooLarge'));
                const decoded = new TextDecoder('utf-8').decode(buf);
                const parsed = parseCdl(decoded);
                if (signal.aborted) return;
                setText(decoded);
                setFile(parsed);
            } catch (e) {
                if (!signal.aborted) setError(e instanceof Error ? e.message : String(e));
            }
        })();
        return () => controller.abort();
    }, [contentUrl, t]);

    if (error) return <StatusPane tone="error">{error}</StatusPane>;
    if (!file || text === null) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t('preview.cdl.summary', { kind: file.kind, count: file.corrections.length })}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[{ key: 'cdl', label: t('preview.cdl.corrections') }, { key: 'source', label: t('preview.cdl.source') }]}
                    />
                </div>
            </div>
            {tab === 'cdl' ? (
                <div className={`vw-scroll ${styles.list}`}>
                    {file.corrections.length === 0 && <div className={styles.description}>{t('preview.cdl.none')}</div>}
                    {file.corrections.map((c, i) => <CdlCard key={i} c={c} index={i} />)}
                </div>
            ) : (
                <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{text}</pre>
            )}
        </div>
    );
};

export default CdlPreview;
