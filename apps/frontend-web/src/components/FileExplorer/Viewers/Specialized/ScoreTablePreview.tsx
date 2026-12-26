import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { parseKern, type KernFile, type KernRow } from './chartScore/kern';
import { parseMml, type MmlFile } from './chartScore/mml';
import { VOICE_COLORS } from './chartScore/palette';
import { drawRoll, rollSize, type Roll } from './chartScore/roll';
import { decodeBytes, extOf } from './chartScore/text';
import { useContentUrl } from '../Common/ShareContext';
import { useFileBytes } from '../Common/useFileLoad';
import { TEXT_LIMIT } from './chartScore/limits';
import styles from './ScoreTablePreview.module.css';

// Scores that come as text and are not engraved here: Humdrum **kern as the grid of its spines,
// and MML as its channels; both with the notes lifted into a piano roll.

interface ScoreTablePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Tab = 'table' | 'roll' | 'source';

/** Rows of the kern grid painted at once. */
const VISIBLE_ROWS = 3000;
const ZOOM = [6, 10, 16, 24, 40, 64];

const CELL_CLASS: Record<KernRow['kind'], string> = {
    data: '', bar: styles.cellBar, interp: styles.cellInterp, comment: styles.cellComment, global: styles.cellComment,
};

const RollCanvas: React.FC<{ roll: Roll }> = ({ roll }) => {
    const { t } = useTranslation();
    const [zoom, setZoom] = useState(2);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const size = useMemo(() => rollSize(roll, ZOOM[zoom]), [roll, zoom]);
    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext('2d');
        if (!canvas || !ctx) return;
        canvas.width = size.width;
        canvas.height = size.height;
        drawRoll(ctx, roll, size.scale, size.width, size.height);
    }, [roll, size]);
    return (
        <>
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-note">{t('preview.chartScore.rollNotes', { count: roll.notes.length })}</span>
                <span className={styles.legend}>
                    {roll.voices.map((v, i) => (
                        <span key={i} className={styles.legendItem}>
                            <span className="vw-swatch" style={{ background: VOICE_COLORS[i % VOICE_COLORS.length] }} />
                            {v}
                        </span>
                    ))}
                </span>
                <div className="vw-bar-actions">
                    <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.zoomOut')} title={t('preview.chartScore.zoomOut')} onClick={() => setZoom(z => Math.max(0, z - 1))}><Minus size={13} /></button>
                    <button type="button" className="ui-tab-btn" aria-label={t('preview.chartScore.zoomIn')} title={t('preview.chartScore.zoomIn')} onClick={() => setZoom(z => Math.min(ZOOM.length - 1, z + 1))}><Plus size={13} /></button>
                </div>
            </div>
            <div className={`vw-scroll ${styles.rollScroll}`}>
                {roll.notes.length === 0
                    ? <div className={styles.empty}>{t('preview.chartScore.noNotes')}</div>
                    : <canvas ref={canvasRef} className={styles.rollCanvas} role="img" aria-label={t('preview.chartScore.rollAlt', { count: roll.notes.length })} />}
            </div>
        </>
    );
};

const KernTable: React.FC<{ kern: KernFile }> = ({ kern }) => {
    const { t } = useTranslation();
    const rows = kern.rows.slice(0, VISIBLE_ROWS);
    const width = Math.max(1, ...kern.rows.map(r => r.cells.length));
    return (
        <div className={`vw-scroll ${styles.tableScroll}`}>
            {kern.references.length > 0 && (
                <div className={styles.references}>
                    {kern.references.map(([k, v], i) => <div key={i}><span className={styles.refKey}>{k}</span> {v}</div>)}
                </div>
            )}
            <table className="vw-table">
                <thead>
                    <tr>{kern.spines.map((s, i) => <th key={i} className={styles.cell}>{s}</th>)}</tr>
                </thead>
                <tbody>
                    {rows.map((row, i) => {
                        const tone = CELL_CLASS[row.kind];
                        if (row.kind === 'global') return <tr key={i}><td colSpan={width} className={`${styles.cell} ${tone}`}>{row.cells[0]}</td></tr>;
                        return (
                            <tr key={i}>
                                {row.cells.map((c, j) => <td key={j} className={`${styles.cell} ${tone}`}>{c}</td>)}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {kern.rows.length > rows.length && <div className={styles.more}>{t('preview.chartScore.moreRows', { shown: rows.length, total: kern.rows.length })}</div>}
        </div>
    );
};

const MmlTable: React.FC<{ mml: MmlFile }> = ({ mml }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-scroll ${styles.tableScroll}`}>
            {mml.directives.length > 0 && (
                <table className={`vw-table ${styles.directives}`}>
                    <tbody>{mml.directives.map(([k, v], i) => <tr key={i}><th>{k}</th><td>{v}</td></tr>)}</tbody>
                </table>
            )}
            <table className="vw-table">
                <thead>
                    <tr>
                        <th>{t('preview.chartScore.channel')}</th>
                        <th>{t('preview.chartScore.statNotes')}</th>
                        <th>{t('preview.chartScore.tempo')}</th>
                        <th>MML</th>
                    </tr>
                </thead>
                <tbody>
                    {mml.channels.map((c, i) => (
                        <tr key={c.name}>
                            <th className={styles.channelName} style={{ color: VOICE_COLORS[i % VOICE_COLORS.length] }}>{c.name}</th>
                            <td>{c.notes}</td>
                            <td>{c.tempos.join(', ')}</td>
                            <td className={styles.mml}>{c.mml}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

const ScoreTablePreview: React.FC<ScoreTablePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const file = useFileBytes(contentUrl, TEXT_LIMIT);
    const bytes = file.status === 'ready' ? file.bytes : null;
    const [tab, setTab] = useState<Tab>('table');
    const ext = extOf(filename);
    const parsed = useMemo(() => {
        if (!bytes) return null;
        const text = decodeBytes(bytes, ext === 'mml' ? 'shift_jis' : 'windows-1252');
        return ext === 'mml'
            ? { text, mml: parseMml(text), kern: null }
            : { text, mml: null, kern: parseKern(text) };
    }, [bytes, ext]);

    if (file.status === 'error') return <StatusPane tone="error">{file.message}</StatusPane>;
    if (file.status === 'loading' || !parsed) return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    const roll = (parsed.kern ?? parsed.mml)?.roll as Roll;
    const note = parsed.kern
        ? t('preview.chartScore.kernSummary', { spines: parsed.kern.spines.length, rows: parsed.kern.rows.length })
        : t('preview.chartScore.mmlSummary', { channels: parsed.mml?.channels.length ?? 0 });

    return (
        <div className="vw-shell">
            <div className="vw-bar vw-bar--wrap">
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{note}</span>
                <div className="vw-bar-actions">
                    <ViewModeTabs
                        active={tab}
                        onChange={setTab}
                        items={[
                            { key: 'table', label: t('preview.chartScore.tabTable') },
                            { key: 'roll', label: t('preview.chartScore.tabRoll') },
                            { key: 'source', label: t('preview.chartScore.tabSource') },
                        ]}
                    />
                </div>
            </div>
            {tab === 'table' && parsed.kern && <KernTable kern={parsed.kern} />}
            {tab === 'table' && parsed.mml && <MmlTable mml={parsed.mml} />}
            {tab === 'roll' && <RollCanvas roll={roll} />}
            {tab === 'source' && <pre className={`vw-code vw-code--pane vw-scroll ${styles.source}`}>{parsed.text.slice(0, 2_000_000)}</pre>}
            {file.truncated && <div className="vw-notice-bar">{t('preview.chartScore.truncated')}</div>}
        </div>
    );
};

export default ScoreTablePreview;
