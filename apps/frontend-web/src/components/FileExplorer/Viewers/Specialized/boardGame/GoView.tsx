import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Hash } from 'lucide-react';
import GoBoard from './GoBoard';
import Stepper, { InfoTable } from './Stepper';
import { buildGoFrames, goEntries, type GoRecord } from './go';
import styles from './GoView.module.css';

const GoView: React.FC<{ rec: GoRecord; labelOf: (key: string) => string }> = ({ rec, labelOf }) => {
    const { t } = useTranslation();
    const [index, setIndex] = useState(0);
    const [numbers, setNumbers] = useState(false);
    const frames = useMemo(() => buildGoFrames(rec), [rec]);
    const entries = useMemo(() => goEntries(rec, t('preview.boardGame.go.pass')), [rec, t]);
    const frame = frames[Math.min(index, frames.length - 1)];
    const move = index > 0 ? rec.moves[index - 1] : undefined;
    const next = rec.moves[index];
    const side = (
        <>
            <InfoTable rows={rec.info} labelOf={labelOf} />
            {rec.comment && index === 0 && <div className={styles.noteBox}>{rec.comment}</div>}
            {rec.hasBranches && <div className={styles.captured}>{t('preview.boardGame.go.hasBranches')}</div>}
        </>
    );
    return (
        <Stepper
            entries={entries}
            index={index}
            onIndex={setIndex}
            startLabel={t('preview.boardGame.start')}
            extraTitle={t('preview.boardGame.go.branches')}
            side={side}
            caption={
                <div className={styles.toggleRow}>
                    <span className={styles.captured}>{t('preview.boardGame.go.captured', { black: frame.captured[0], white: frame.captured[1] })}</span>
                    <button type="button" className={`ui-tab-btn${numbers ? ' is-active' : ''}`} aria-pressed={numbers}
                        aria-label={t('preview.boardGame.go.numbers')} title={t('preview.boardGame.go.numbers')} onClick={() => setNumbers((v) => !v)}>
                        <Hash size={14} />
                    </button>
                </div>
            }
            board={<GoBoard frame={frame} showNumbers={numbers} move={move} nextBranches={next?.branches} label={t('preview.boardGame.go.board')} />}
        />
    );
};

export default GoView;
