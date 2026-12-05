import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react';
import CrosswordGrid from './CrosswordGrid';
import { InfoTable } from './Stepper';
import type { Crossword, CwClue } from './crossword';
import { NARROW_BREAKPOINT, useElementWidth } from '../../Common/useElementWidth';
import styles from './CrosswordView.module.css';

const CrosswordView: React.FC<{ cw: Crossword; labelOf: (key: string) => string }> = ({ cw, labelOf }) => {
    const { t } = useTranslation();
    const [showAnswers, setShowAnswers] = useState(false);
    const [pick, setPick] = useState<{ dir: 'across' | 'down'; i: number } | null>(null);
    const [selected, setSelected] = useState(-1);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const list = pick ? (pick.dir === 'across' ? cw.across : cw.down)[pick.i] : undefined;
    const word = useMemo(() => new Set(list?.cells ?? []), [list]);
    const answerOf = (c: CwClue) => c.cells.map((i) => cw.cells[i]?.answer || '·').join('');
    const onCell = (cell: number) => {
        setSelected(cell);
        // Choose the across entry through the cell when there is one, otherwise the down one; a second press on the same cell switches.
        const find = (dir: 'across' | 'down') => (dir === 'across' ? cw.across : cw.down).findIndex((c) => c.cells.includes(cell));
        const a = find('across'), d = find('down');
        if (pick && pick.dir === 'across' && selected === cell && d >= 0) setPick({ dir: 'down', i: d });
        else if (a >= 0) setPick({ dir: 'across', i: a });
        else if (d >= 0) setPick({ dir: 'down', i: d });
        else setPick(null);
    };
    const clueList = (dir: 'across' | 'down', clues: CwClue[]) => (
        <>
            <div className={styles.sectionTitle}>{t(`preview.boardGame.crossword.${dir}`)}</div>
            {clues.map((c, i) => (
                <button
                    key={`${dir}${i}`} type="button"
                    className={`vw-row ${styles.clueRow}${pick?.dir === dir && pick.i === i ? ' is-active' : ''}`}
                    aria-current={pick?.dir === dir && pick.i === i ? 'true' : undefined}
                    onClick={() => { setPick({ dir, i }); setSelected(c.cells[0] ?? -1); }}
                >
                    <span className={styles.clueNumber}>{c.number}</span>
                    <span>{c.text}</span>
                    {showAnswers && c.cells.length > 0 && <span className={styles.clueAnswer}>{answerOf(c)}</span>}
                </button>
            ))}
        </>
    );
    return (
        <div ref={rootRef} className={`${styles.cwBody}${narrow ? ` ${styles.bodyNarrow}` : ''}`}>
            <div className={styles.boardArea}>
                <div className={styles.boardBox}>
                    <CrosswordGrid cw={cw} showAnswers={showAnswers} word={word} selected={selected} onPick={onCell} label={t('preview.boardGame.crossword.grid')} />
                </div>
                <div className={styles.toggleRow}>
                    <span className={styles.captured}>{cw.width} × {cw.height}</span>
                    <button
                        type="button" className={`ui-tab-btn${showAnswers ? ' is-active' : ''}`} aria-pressed={showAnswers}
                        disabled={!cw.hasAnswers}
                        aria-label={t('preview.boardGame.crossword.answers')} title={t('preview.boardGame.crossword.answers')}
                        onClick={() => setShowAnswers((v) => !v)}
                    >
                        <Eye size={14} /> {!narrow && t('preview.boardGame.crossword.answers')}
                    </button>
                </div>
            </div>
            <div className={`${styles.cwClues}${narrow ? ` ${styles.cwCluesNarrow}` : ''}`}>
                <InfoTable rows={cw.info} labelOf={labelOf} />
                {cw.notes && <div className={styles.noteBox}>{cw.notes}</div>}
                {clueList('across', cw.across)}
                {clueList('down', cw.down)}
                {cw.across.length === 0 && cw.down.length === 0 && <div className={styles.captured}>{t('preview.boardGame.crossword.noClues')}</div>}
            </div>
        </div>
    );
};

export default CrosswordView;
