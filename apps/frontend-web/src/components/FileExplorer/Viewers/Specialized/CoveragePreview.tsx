import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { useContentUrl } from '../Common/ShareContext';
import { parseCoverage, rate, type CovFile, type Coverage } from './devArtifact/coverage';
import { useParsedHead } from '../Common/useFileLoad';
import styles from './CoveragePreview.module.css';

// Coverage reports (.lcov .info .gcov .jacoco): a table of files with their
// line, function and branch rates; a file opens to the hits of its lines.

interface CoveragePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_LINES_SHOWN = 5000;

const percent = (r: number): string => (r < 0 ? '—' : `${(r * 100).toFixed(1)}%`);
const tone = (r: number): string => (r >= 0.8 ? styles.good : r >= 0.5 ? styles.fair : styles.poor);

const Meter: React.FC<{ value: number }> = ({ value }) => (
    <span className={styles.meter}>
        <span className={`${styles.meterFill} ${tone(value)}`} style={{ width: `${Math.max(0, value) * 100}%` }} />
    </span>
);

const CoveragePreview: React.FC<CoveragePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(contentUrl, MAX_BYTES, useCallback((bytes: Uint8Array) => parseCoverage(bytes), []));
    const [selected, setSelected] = useState<number | null>(null);
    const [filter, setFilter] = useState('');

    const cov: Coverage | null = state.status === 'ready' ? state.value : null;
    const totals = useMemo(() => {
        const sum = { lf: 0, lh: 0, ff: 0, fh: 0, bf: 0, bh: 0 };
        for (const f of cov?.files ?? []) {
            sum.lf += f.linesFound; sum.lh += f.linesHit; sum.ff += f.functionsFound; sum.fh += f.functionsHit; sum.bf += f.branchesFound; sum.bh += f.branchesHit;
        }
        return sum;
    }, [cov]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.devArtifact.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!cov) return null;

    const needle = filter.trim().toLowerCase();
    const shown = cov.files
        .map((f, i) => ({ f, i }))
        .filter(({ f }) => !needle || f.name.toLowerCase().includes(needle));
    const file: CovFile | null = selected !== null ? cov.files[selected] ?? null : cov.files.length === 1 ? cov.files[0] : null;

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <ShieldCheck size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">
                    {t('preview.devArtifact.covSummary', { files: cov.files.length, lines: percent(rate(totals.lh, totals.lf)), functions: percent(rate(totals.fh, totals.ff)), branches: percent(rate(totals.bh, totals.bf)) })}
                </span>
            </div>
            {cov.merged && <div className="vw-note vw-note--ruled">{t('preview.devArtifact.note.covMerged')}</div>}
            <div className={styles.split}>
                <div className={styles.files}>
                    <div className="vw-note vw-note--ruled">
                        <input
                            type="search" value={filter} onChange={e => setFilter(e.target.value)}
                            placeholder={t('preview.devArtifact.filterFiles')} className="vw-field" aria-label={t('preview.devArtifact.filterFiles')}
                        />
                    </div>
                    <table className="vw-table">
                        <thead>
                            <tr>
                                <th>{t('preview.devArtifact.col.file')}</th>
                                <th>{t('preview.devArtifact.col.lines')}</th>
                                <th />
                                <th>{t('preview.devArtifact.col.functions')}</th>
                                <th>{t('preview.devArtifact.col.branches')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map(({ f, i }) => {
                                const lr = rate(f.linesHit, f.linesFound);
                                const active = file === f;
                                return (
                                    <tr
                                        key={i}
                                        className="ui-state-row"
                                    >
                                        <td className={styles.fileName}>
                                            <button type="button" className="ui-plain-button" aria-pressed={active} onClick={() => setSelected(i)}>{f.name}</button>
                                        </td>
                                        <td className={styles.num}>{percent(lr)} <small>{f.linesHit}/{f.linesFound}</small></td>
                                        <td><Meter value={lr} /></td>
                                        <td className={styles.num}>{f.functionsFound ? `${percent(rate(f.functionsHit, f.functionsFound))} (${f.functionsHit}/${f.functionsFound})` : '—'}</td>
                                        <td className={styles.num}>{f.branchesFound ? `${percent(rate(f.branchesHit, f.branchesFound))} (${f.branchesHit}/${f.branchesFound})` : '—'}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                {file && (
                    <div className={styles.detail}>
                        <div className={styles.fnTitle}>{file.name}</div>
                        {file.functions.length > 0 && (
                            <div className="vw-note vw-note--ruled">
                                {file.functions.slice(0, 40).map(fn => `${fn.name}${fn.line ? `@${fn.line}` : ''}: ${fn.count}`).join('  ·  ')}
                            </div>
                        )}
                        <div className={`vw-scroll ${styles.detailScroll}`}>
                            {file.lines.slice(0, MAX_LINES_SHOWN).map(l => (
                                <div key={l.n} className={`${styles.line} ${l.count < 0 ? styles.noCode : l.count > 0 ? styles.hit : styles.miss}`}>
                                    <span className={styles.lineNo}>{l.n}</span>
                                    <span className={styles.lineCount}>
                                        {l.count < 0 ? '' : l.count}
                                        {l.branches ? ` ⑂${l.branches[1]}/${l.branches[0] + l.branches[1]}` : ''}
                                    </span>
                                    {l.text !== undefined && <span className={styles.lineText}>{l.text}</span>}
                                </div>
                            ))}
                            {file.lines.length > MAX_LINES_SHOWN && <div className="vw-note">{t('preview.devArtifact.rowsShown', { shown: MAX_LINES_SHOWN, total: file.lines.length })}</div>}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};

export default CoveragePreview;
