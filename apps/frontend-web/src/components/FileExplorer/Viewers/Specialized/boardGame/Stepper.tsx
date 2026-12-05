import React, { memo, useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useShortcutScope, useShortcuts } from '../../../../../shortcuts';
import { NARROW_BREAKPOINT, useElementWidth } from '../../Common/useElementWidth';
import type { InfoRows, PlyEntry } from './types';
import styles from './Stepper.module.css';

/**
 * The part every game shares: a board, first / previous / next / last
 * buttons, a clickable list of moves, the comment of the current move.
 *
 * The left / right arrows step through the game only while focus is inside
 * the viewer. They ride on the overlay's own preview.prev / preview.next
 * bindings (a second `preview` scope, the way ComicViewer turns pages), and
 * decline when the focus is elsewhere so the arrows still step between files.
 */

interface MoveChipProps {
    index: number;
    label: string;
    active: boolean;
    marked: boolean;
    onPick: (index: number) => void;
}

const MoveChip = memo(function MoveChip({ index, label, active, marked, onPick }: MoveChipProps) {
    return (
        <button
            type="button"
            className={`vw-row ${styles.chip}${active ? ` is-active ${styles.chipActive}` : ''}${marked ? ` ${styles.chipMarked}` : ''}`}
            aria-current={active ? 'step' : undefined}
            data-active={active ? 'true' : undefined}
            onClick={() => onPick(index)}
        >
            {label}
        </button>
    );
});

export interface InfoTableProps { rows: InfoRows; labelOf: (key: string) => string }

export const InfoTable: React.FC<InfoTableProps> = ({ rows, labelOf }) => (
    rows.length === 0 ? null : (
        <div className={styles.infoTable}>
            {rows.map(([k, v], i) => (
                <React.Fragment key={`${k}-${i}`}>
                    <span className={styles.infoKey}>{labelOf(k)}</span>
                    <span className={styles.infoValue}>{v}</span>
                </React.Fragment>
            ))}
        </div>
    )
);

interface StepperProps {
    /** One entry per step after the start. Step `index` shows entries[index - 1]; 0 is the start. */
    entries: PlyEntry[];
    index: number;
    onIndex: (index: number) => void;
    startLabel: string;
    board: React.ReactNode;
    /** Shown above the move list in the side panel. */
    side?: React.ReactNode;
    /** Shown under the board, above the buttons. */
    caption?: React.ReactNode;
    /** Shown in the side panel under the list, for the current step. */
    footer?: React.ReactNode;
    /** Lines the board does not follow (variations, branches) of the current step. */
    extraTitle?: string;
}

const Stepper: React.FC<StepperProps> = ({ entries, index, onIndex, startLabel, board, side, caption, footer, extraTitle }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const last = entries.length;
    const go = useCallback((i: number) => onIndex(Math.min(last, Math.max(0, i))), [onIndex, last]);

    const scope = useShortcutScope('preview');
    const owns = () => !!rootRef.current && rootRef.current.contains(document.activeElement);
    useShortcuts(scope, {
        'preview.prev': ({ event }) => {
            if (!owns()) return false;
            event.preventDefault();
            go(index - 1);
        },
        'preview.next': ({ event }) => {
            if (!owns()) return false;
            event.preventDefault();
            go(index + 1);
        },
    });

    // Keep the current move visible without scrolling anything but the list itself.
    useEffect(() => {
        const list = listRef.current;
        const el = list?.querySelector<HTMLElement>('[data-active="true"]');
        if (!list || !el) { if (list) list.scrollTop = 0; return; }
        const top = el.offsetTop - list.offsetTop;
        if (top < list.scrollTop) list.scrollTop = top - 4;
        else if (top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + el.offsetHeight - list.clientHeight + 4;
    }, [index, entries]);

    const cur = index > 0 ? entries[index - 1] : undefined;
    return (
        <div ref={rootRef} className={`${styles.layout}${narrow ? ` ${styles.layoutNarrow}` : ''}`}>
            <div
                className={`${styles.boardArea} no-preview-key-nav`}
                tabIndex={0}
                onPointerDown={(e) => {
                    const target = e.target as Element;
                    if (!target.closest('button, a, input, select, textarea')) e.currentTarget.focus();
                }}
            >
                <div className={styles.boardBox}>{board}</div>
                {caption}
                <div className={styles.controls}>
                    <button type="button" className="ui-tab-btn" disabled={index <= 0} onClick={() => go(0)}
                        aria-label={t('preview.boardGame.first')} title={t('preview.boardGame.first')}><ChevronsLeft size={15} /></button>
                    <button type="button" className="ui-tab-btn" disabled={index <= 0} onClick={() => go(index - 1)}
                        aria-label={t('preview.boardGame.prev')} title={t('preview.boardGame.prev')}><ChevronLeft size={15} /></button>
                    <span className={styles.position} aria-live="polite">{index} / {last}</span>
                    <button type="button" className="ui-tab-btn" disabled={index >= last} onClick={() => go(index + 1)}
                        aria-label={t('preview.boardGame.next')} title={t('preview.boardGame.next')}><ChevronRight size={15} /></button>
                    <button type="button" className="ui-tab-btn" disabled={index >= last} onClick={() => go(last)}
                        aria-label={t('preview.boardGame.last')} title={t('preview.boardGame.last')}><ChevronsRight size={15} /></button>
                </div>
            </div>
            <div className={`${styles.panel}${narrow ? ` ${styles.panelNarrow}` : ''}`}>
                <div className={styles.panelScroll}>
                    {side}
                    <div ref={listRef} className={styles.moveList} role="group" aria-label={t('preview.boardGame.moves')}>
                        <MoveChip index={0} label={startLabel} active={index === 0} marked={false} onPick={go} />
                        {entries.map((e, i) => (
                            <MoveChip key={i} index={i + 1} label={e.label} active={index === i + 1} marked={!!(e.note || e.extra?.length)} onPick={go} />
                        ))}
                    </div>
                    {cur?.note && <div className={styles.noteBox}>{cur.note}</div>}
                    {cur?.extra && cur.extra.length > 0 && (
                        <div className={styles.noteExtra}>
                            <div className={styles.sectionTitle}>{extraTitle ?? t('preview.boardGame.variations')}</div>
                            {cur.extra.map((x, i) => <div key={i} className={styles.noteBox}>{x}</div>)}
                        </div>
                    )}
                    {footer}
                </div>
            </div>
        </div>
    );
};

export default Stepper;
