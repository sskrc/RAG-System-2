import React from 'react';
import { CROSSWORD } from './palette';
import type { Crossword } from './crossword';
import styles from './CrosswordGrid.module.css';

const S = 34;

interface CrosswordGridProps {
    cw: Crossword;
    showAnswers: boolean;
    /** Cells of the selected entry. */
    word: ReadonlySet<number>;
    selected: number;
    onPick: (cell: number) => void;
    label: string;
}

const CrosswordGrid: React.FC<CrosswordGridProps> = ({ cw, showAnswers, word, selected, onPick, label }) => {
    const { width, height, cells } = cw;
    const W = width * S + 2, H = height * S + 2;
    return (
        <svg className={styles.svg} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
            <rect x={0} y={0} width={W} height={H} fill={CROSSWORD.block} />
            {cells.map((c, i) => {
                const x = (i % width) * S + 1, y = Math.floor(i / width) * S + 1;
                if (c.block) return null;
                const fill = i === selected ? CROSSWORD.cellHighlight : word.has(i) ? CROSSWORD.wordHighlight : CROSSWORD.cell;
                return (
                    <g
                        key={i} className={styles.cwCell} role="button" aria-label={String(c.number > 0 ? c.number : i + 1)}
                        tabIndex={i === selected ? 0 : -1}
                        onClick={() => onPick(i)}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(i); } }}
                    >
                        <rect x={x} y={y} width={S} height={S} fill={fill} stroke={CROSSWORD.line} strokeWidth={0.8} />
                        {c.circled && <circle cx={x + S / 2} cy={y + S / 2} r={S / 2 - 2} fill="none" stroke={CROSSWORD.circle} strokeWidth={0.8} />}
                        {c.number > 0 && <text x={x + 2} y={y + 9} fontSize={8.5} fill={CROSSWORD.number}>{c.number}</text>}
                        {showAnswers && c.answer && (
                            <text x={x + S / 2} y={y + S / 2 + 4} textAnchor="middle" dominantBaseline="central" fontSize={c.answer.length > 2 ? 9 : c.answer.length > 1 ? 13 : 19} fontWeight={600} fill={CROSSWORD.letter}>
                                {c.answer}
                            </text>
                        )}
                    </g>
                );
            })}
        </svg>
    );
};

export default CrosswordGrid;
