import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Palette, Rows3, ZoomIn, ZoomOut } from 'lucide-react';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { NARROW_BREAKPOINT, useElementSize, useElementWidth } from '../Common/useElementWidth';
import { STAGE } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { fetchHead } from '../../../../lib/rangeBuffer';
import {
    AlignmentError, columnStats, parseClustal, parseMaf, parseMsf, parseStockholm, type Alignment, type AlignmentFile,
} from './genomics/alignment';
import { ALIGN } from './genomics/palette';
import { residueKeys, residueLegend, residueTint } from './sequence/palette';
import { niceStep } from './genomics/trackDraw';
import styles from './AlignmentPreview.module.css';

// Multiple sequence alignments: Clustal, Stockholm, GCG MSF and MAF (and the
// matrix of a NEXUS file, through `AlignmentView`). Rows of residues on a
// canvas with the names pinned left, a conservation bar and a consensus row on
// top. Only the cells in view are painted.

interface AlignmentPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const ROW_H = 17;
const RULER_H = 18;
const BAR_H = 34;
const NAME_W = 170;
const CELL_WIDTHS = [4, 7, 10, 13, 18];
const FONT = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
const NAME_FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';

type Tab = 'alignment' | 'raw';

export const AlignmentView: React.FC<{ file: AlignmentFile }> = ({ file }) => {
    const { t } = useTranslation();
    const [blockPref, setBlock] = useState(0);
    const block = Math.min(blockPref, file.alignments.length - 1);
    const aln: Alignment = file.alignments[block];
    const [zoom, setZoom] = useState(2);
    const [colour, setColour] = useState(true);
    const [diffs, setDiffs] = useState(false);
    const [pointer, setPointer] = useState<string>('');
    const box = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const size = useElementSize(box);
    const [scroll, setScroll] = useState({ left: 0, top: 0 });
    const cw = CELL_WIDTHS[zoom];
    const alphabet = aln.protein ? 'protein' : 'dna';
    const stats = useMemo(() => columnStats(aln), [aln]);
    const headerH = RULER_H + BAR_H + ROW_H * (1 + aln.annotations.length) + 6;
    const contentW = NAME_W + aln.length * cw;
    const contentH = headerH + aln.seqs.length * ROW_H;

    useEffect(() => {
        const canvas = canvasRef.current;
        const w = Math.floor(size.width);
        const h = Math.floor(size.height);
        if (!canvas || w <= 0 || h <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, w, h);
        const keys = residueKeys(alphabet);
        const firstCol = Math.max(0, Math.floor(scroll.left / cw));
        const lastCol = Math.min(aln.length, Math.ceil((scroll.left + w - NAME_W) / cw));
        const x0 = NAME_W - scroll.left;
        const letters = cw >= 9;
        // Rows
        const firstRow = Math.max(0, Math.floor(scroll.top / ROW_H));
        const lastRow = Math.min(aln.seqs.length, Math.ceil((scroll.top + h - headerH) / ROW_H) + 1);
        ctx.font = FONT;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        for (let r = firstRow; r < lastRow; r++) {
            const y = headerH - scroll.top + r * ROW_H;
            if (y + ROW_H < headerH || y > h) continue;
            const seq = aln.seqs[r].seq;
            for (let c = firstCol; c < lastCol; c++) {
                const ch = seq.charCodeAt(c);
                const x = x0 + c * cw;
                const isGap = ch === 45 || ch === 46;
                const same = diffs && !isGap && (ch & 0xdf) === (stats.consensus.charCodeAt(c) & 0xdf);
                if (colour && !isGap && !same) {
                    const tint = residueTint(alphabet, keys[ch & 0xff]);
                    if (tint) { ctx.fillStyle = tint; ctx.fillRect(x, y, cw, ROW_H); }
                }
                if (letters) {
                    ctx.fillStyle = isGap || same ? ALIGN.gapInk : STAGE.ink;
                    ctx.fillText(same ? '.' : seq[c], x + cw / 2, y + ROW_H / 2);
                }
            }
        }
        // Header (over the rows)
        ctx.textAlign = 'left';
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, w, headerH);
        ctx.strokeStyle = ALIGN.ruler;
        ctx.fillStyle = ALIGN.ruler;
        ctx.font = NAME_FONT;
        ctx.beginPath();
        const step = Math.max(1, Math.round(niceStep(80 / cw, 1)));
        for (let c = Math.max(0, Math.floor(firstCol / step) * step); c < lastCol; c += step) {
            const x = Math.round(x0 + c * cw + cw / 2) + 0.5;
            if (x < NAME_W) continue;
            ctx.moveTo(x, RULER_H - 5);
            ctx.lineTo(x, RULER_H - 1);
            ctx.fillText(String(c + 1), x + 2, 3);
        }
        ctx.stroke();
        for (let c = firstCol; c < lastCol; c++) {
            const v = stats.identity[c];
            const bh = Math.max(1, v * (BAR_H - 4));
            ctx.fillStyle = v >= 0.999 ? ALIGN.conservationHigh : ALIGN.conservation;
            ctx.fillRect(x0 + c * cw, RULER_H + BAR_H - 2 - bh, Math.max(1, cw - 1), bh);
        }
        ctx.font = FONT;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'center';
        const textRows: [string, string][] = [['consensus', stats.consensus], ...aln.annotations];
        textRows.forEach(([, text], i) => {
            const y = RULER_H + BAR_H + i * ROW_H;
            for (let c = firstCol; c < lastCol; c++) {
                const ch = text[c];
                if (!letters && i === 0) {
                    const tint = ch && ch !== '-' ? residueTint(alphabet, keys[ch.charCodeAt(0) & 0xff]) : undefined;
                    if (tint) { ctx.fillStyle = tint; ctx.fillRect(x0 + c * cw, y, cw, ROW_H); }
                } else if (letters && ch && ch !== ' ') {
                    ctx.fillStyle = i === 0 ? ALIGN.consensusInk : ALIGN.ruler;
                    ctx.fillText(ch, x0 + c * cw + cw / 2, y + ROW_H / 2);
                }
            }
        });
        // Names, pinned.
        ctx.textAlign = 'left';
        ctx.font = NAME_FONT;
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, NAME_W, h);
        ctx.fillStyle = STAGE.ink;
        for (let r = firstRow; r < lastRow; r++) {
            const y = headerH - scroll.top + r * ROW_H;
            if (y + ROW_H < headerH || y > h) continue;
            const name = aln.seqs[r].name;
            ctx.fillText(name.length > 24 ? `${name.slice(0, 23)}…` : name, 6, y + ROW_H / 2);
        }
        ctx.fillStyle = STAGE.ground;
        ctx.fillRect(0, 0, NAME_W, headerH);
        ctx.fillStyle = ALIGN.ruler;
        ctx.fillText(`${aln.seqs.length} × ${aln.length}`, 6, RULER_H / 2);
        textRows.forEach(([label], i) => ctx.fillText(label, 6, RULER_H + BAR_H + i * ROW_H + ROW_H / 2));
    }, [size, scroll, aln, cw, colour, diffs, alphabet, stats, headerH]);

    const onMove = (e: React.PointerEvent) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const col = Math.floor((x - NAME_W + scroll.left) / cw);
        const row = Math.floor((y - headerH + scroll.top) / ROW_H);
        if (col < 0 || col >= aln.length || row < 0 || row >= aln.seqs.length) { setPointer(''); return; }
        const s = aln.seqs[row];
        let residue = 0;
        for (let i = 0; i <= col; i++) { const ch = s.seq[i]; if (ch !== '-' && ch !== '.') residue++; }
        const at = s.start !== undefined ? s.start + residue : residue;
        setPointer(`${s.name} · ${t('preview.genomics.column')} ${col + 1} · ${t('preview.genomics.residue')} ${at} (${s.seq[col]}) · ${t('preview.genomics.identity')} ${Math.round(stats.identity[col] * 100)}%`);
    };

    const legend = residueLegend(alphabet);

    return (
        <>
            <div className="vw-bar vw-bar--wrap">
                {file.alignments.length > 1 && (
                    <select className="vw-field" value={block} onChange={e => { setBlock(Number(e.target.value)); setScroll({ left: 0, top: 0 }); }} aria-label={t('preview.genomics.block')}>
                        {file.alignments.slice(0, 2000).map((a, i) => <option key={i} value={i}>{a.title} ({a.seqs.length} × {a.length})</option>)}
                    </select>
                )}
                <button type="button" className={`ui-tab-btn${colour ? ' is-active' : ''}`} aria-pressed={colour} onClick={() => setColour(c => !c)} title={t('preview.genomics.colour')}><Palette size={13} /> {t('preview.genomics.colour')}</button>
                <button type="button" className={`ui-tab-btn${diffs ? ' is-active' : ''}`} aria-pressed={diffs} onClick={() => setDiffs(d => !d)} title={t('preview.genomics.diffs')}><Rows3 size={13} /> {t('preview.genomics.diffs')}</button>
                <div className="vw-bar-actions">
                    <button type="button" className="ui-tab-btn" disabled={zoom === 0} onClick={() => setZoom(z => Math.max(0, z - 1))} aria-label={t('preview.genomics.zoomOut')} title={t('preview.genomics.zoomOut')}><ZoomOut size={13} /></button>
                    <button type="button" className="ui-tab-btn" disabled={zoom === CELL_WIDTHS.length - 1} onClick={() => setZoom(z => Math.min(CELL_WIDTHS.length - 1, z + 1))} aria-label={t('preview.genomics.zoomIn')} title={t('preview.genomics.zoomIn')}><ZoomIn size={13} /></button>
                </div>
            </div>
            {colour && (
                <div className={`vw-note vw-note--ruled ${styles.legend}`}>
                    {legend.map(([k, c]) => <span key={k} className={styles.legendItem}><span className="vw-swatch" style={{ background: c }} />{k}</span>)}
                </div>
            )}
            <div
                ref={box} className={styles.scroller}
                onScroll={e => setScroll({ left: e.currentTarget.scrollLeft, top: e.currentTarget.scrollTop })}
                onPointerMove={onMove} onPointerLeave={() => setPointer('')}
            >
                <div className={styles.pin}><canvas ref={canvasRef} className={styles.canvas} style={{ width: size.width, height: size.height }} role="img" aria-label={t('preview.genomics.alignmentLabel')} /></div>
                <div style={{ width: contentW, height: contentH }} />
            </div>
            <div className={`vw-note vw-note--ruled-top ui-text-ellipsis`}>{pointer || aln.info.map(([k, v]) => `${k}: ${v}`).join(' · ') || ' '}</div>
        </>
    );
};

const AlignmentPreview: React.FC<AlignmentPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const url = useContentUrl(fileUuid, { shareToken });
    const loadKey = `${fileUuid}|${shareToken ?? ''}`;
    const rootRef = useRef<HTMLDivElement>(null);
    const narrow = useElementWidth(rootRef) < NARROW_BREAKPOINT;
    const [load, setLoad] = useState<{ key: string; file?: AlignmentFile; raw?: string; error?: string } | null>(null);
    const [tab, setTab] = useState<Tab>('alignment');

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        (async () => {
            try {
                const head = await fetchHead(url, MAX_BYTES, { signal });
                await new Promise(r => setTimeout(r, 0));
                const text = new TextDecoder().decode(head.bytes);
                const n = filename.toLowerCase();
                const file = /\.(sto|stockholm)$/.test(n) ? parseStockholm(text, head.truncated)
                    : n.endsWith('.msf') ? parseMsf(text, head.truncated)
                        : n.endsWith('.maf') ? parseMaf(text, head.truncated)
                            : parseClustal(text, head.truncated);
                if (!signal.aborted) setLoad({ key: loadKey, file, raw: text.slice(0, 256 * 1024) });
            } catch (e) {
                if (!signal.aborted) setLoad({ key: loadKey, error: e instanceof AlignmentError ? e.code : e instanceof Error ? e.message : String(e) });
            }
        })();
        return () => controller.abort();
    }, [url, filename, loadKey]);

    const current = load && load.key === loadKey ? load : null;
    if (!current) return <div ref={rootRef} className="vw-shell"><StatusPane tone="loading">{t('preview.genomics.parsing')}</StatusPane></div>;
    if (current.error || !current.file) {
        const code = current.error ?? '';
        const text = ['EMPTY', 'NOT_ALIGNMENT', 'MAF_MUTATION'].includes(code) ? t(`preview.genomics.err_${code}`) : t('preview.genomics.errOther', { message: code });
        return <div ref={rootRef} className="vw-shell"><StatusPane tone="error">{text}</StatusPane></div>;
    }
    const file = current.file;
    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{filename}</span>
                {!narrow && <span className="vw-bar-note">{file.format.toUpperCase()} · {t('preview.genomics.sumAlignments', { count: file.alignments.length })}</span>}
                <div className="vw-bar-tabs">
                    <ViewModeTabs active={tab} onChange={setTab} stretch={narrow} items={[{ key: 'alignment', label: t('preview.genomics.tabAlignment') }, { key: 'raw', label: t('preview.genomics.tabRaw') }]} />
                </div>
            </div>
            {file.truncated && <div className="vw-note vw-note--ruled">{t('preview.genomics.truncated')}</div>}
            {tab === 'alignment' ? <AlignmentView file={file} /> : <div className="vw-scroll"><pre className={styles.pre}>{current.raw}</pre></div>}
        </div>
    );
};

export default AlignmentPreview;
