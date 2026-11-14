import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useElementWidth } from '../../Common/useElementWidth';
import { drawStage, computeStageLayout, type RowDraw } from './fmDraw';
import { fitCanvas } from './canvasFit';
import { MeterTracker } from './fmMeter';
import { useFrameLoop } from './useFrameLoop';
import type { FmBlockState, FmPlayer } from './fmPlayer';
import type { FmChannelSpec, FmEngineView, FmFrameView } from './fmView';
import type { MixState } from './fmChannels';
import styles from './FmChannelStage.module.css';

// The channel list of the FM display: the mute, solo and name of each channel as buttons (a screen reader and the
// keyboard have them), and beside them one canvas with the meter, the keyboard and the numbers of every row. The
// canvas is drawn from the player's position at each animation frame, not by React (fmDraw.ts, fmMeter.ts).

interface FmChannelStageProps {
    player: FmPlayer;
    engine: FmEngineView;
    channels: readonly FmChannelSpec[];
    mix: MixState;
    /** What the engine is silencing: the muteIds a mute or a solo comes to. */
    silenced: ReadonlySet<string>;
    selectedId: string | null;
    narrow: boolean;
    reducedMotion: boolean;
    onSelect(id: string): void;
    onToggleMute(muteId: string): void;
    onToggleSolo(muteId: string): void;
    /** Optional channels, and the rhythm, that the song has used (said once each). */
    onUsed(ids: string[]): void;
}

const FmChannelStage: React.FC<FmChannelStageProps> = ({
    player, engine, channels, mix, silenced, selectedId, narrow, reducedMotion, onSelect, onToggleMute, onToggleSolo, onUsed,
}) => {
    const { t } = useTranslation();
    const hostRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const width = useElementWidth(hostRef);
    const listRef = useRef<HTMLUListElement>(null);
    const [tracker] = useState(() => new MeterTracker());
    const layout = computeStageLayout(width, channels.length, narrow);

    // what the loop reads: set in effects, read at each frame
    const live = useRef({ layout, channels, silenced, selectedId, engine, player, reducedMotion, onUsed });
    const dirty = useRef(true);
    const lastBlock = useRef<FmBlockState | null>(null);
    const decoded = useRef(new WeakMap<FmBlockState, FmFrameView>());
    const used = useRef(new Set<string>());
    useEffect(() => {
        live.current = { layout, channels, silenced, selectedId, engine, player, reducedMotion, onUsed };
        dirty.current = true;
    }, [layout, channels, silenced, selectedId, engine, player, reducedMotion, onUsed]);

    // A tab stop for the list, not one for each of its 33 buttons: the buttons of the row of the open channel are in the tab order
    // (M, S, the name), and Up and Down (the keys that choose the channel) move the open channel, and the focus with it, to the
    // same button in the next row. With no channel open (a song's tone is), the first row is the one.
    const entryId = selectedId ?? channels[0]?.id ?? null;
    useEffect(() => {
        const list = listRef.current;
        const held = document.activeElement;
        if (!list || !(held instanceof HTMLElement) || !list.contains(held)) return;
        const row = held.dataset.fmRow;
        const column = held.dataset.fmColumn;
        if (!row || !column || !selectedId || row === selectedId) return;
        list.querySelector<HTMLElement>(`[data-fm-row="${selectedId}"][data-fm-column="${column}"]`)?.focus({ preventScroll: true });
    }, [selectedId]);

    useFrameLoop((_now, dt) => {
        const canvas = canvasRef.current;
        const state = live.current;
        if (!canvas || state.layout.width <= 0) return;
        // one pixel per device pixel, now (the ratio can change while the layout does not); a canvas that was set is blank
        const fitted = fitCanvas(canvas, state.layout.width, state.layout.height, window.devicePixelRatio);
        if (fitted.resized) dirty.current = true;
        const snapshot = state.player.getSnapshot();
        const playing = snapshot.status === 'playing';
        const meta = snapshot.engine;
        const waiting = snapshot.status === 'idle' || snapshot.status === 'loading';
        const block = waiting || !meta ? null : state.player.frameState();
        let view: FmFrameView | null = null;
        if (block && meta) {
            view = decoded.current.get(block) ?? null;
            if (!view) {
                view = state.engine.decode(block, meta);
                decoded.current.set(block, view);
            }
        }
        if (view) {
            const fresh = state.channels.concat(state.engine.channels.filter((spec) => !state.channels.includes(spec)))
                .filter((spec) => (spec.optional || spec.group === 'rhythm') && view.channels[spec.id]?.active && !used.current.has(spec.id))
                .map((spec) => spec.id);
            if (fresh.length > 0) {
                for (const id of fresh) used.current.add(id);
                state.onUsed(fresh);
            }
        }
        if (!dirty.current && !playing && block === lastBlock.current && !tracker.moving()) return;
        lastBlock.current = block;
        dirty.current = false;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(fitted.dpr, 0, 0, fitted.dpr, 0, 0);
        const rows: RowDraw[] = state.channels.map((spec) => {
            const frame = view?.channels[spec.id] ?? null;
            const reading = tracker.step(spec.id, playing && frame ? frame.level : 0, dt, state.reducedMotion);
            return { spec, frame, bar: reading.bar, peak: reading.peak, silenced: state.silenced.has(spec.muteId), selected: spec.id === state.selectedId };
        });
        drawStage(ctx, state.layout, rows);
    }, reducedMotion);

    const rowStyle = { '--fm-row-h': `${layout.rowH}px`, '--fm-head-h': `${layout.headH}px`, '--fm-switch': `${layout.rowH - 4}px` };

    return (
        <div className={styles.stage} style={rowStyle}>
            <div className={styles.controls}>
                <div className={styles.head} />
                <ul ref={listRef} className={styles.list} aria-label={t('preview.fmMusic.channels')}>
                    {channels.map((spec) => {
                        const muted = mix.muted.has(spec.muteId);
                        const solo = mix.solo.has(spec.muteId);
                        const silent = silenced.has(spec.muteId);
                        const tabIndex = spec.id === entryId ? 0 : -1;
                        return (
                            <li key={spec.id} className={`${styles.row} ${silent ? styles.rowSilenced : ''}`}>
                                <button
                                    type="button"
                                    data-fm-row={spec.id}
                                    data-fm-column="mute"
                                    tabIndex={tabIndex}
                                    aria-pressed={muted}
                                    aria-label={t('preview.fmMusic.mute', { channel: spec.label })}
                                    title={t('preview.fmMusic.mute', { channel: spec.label })}
                                    onClick={() => onToggleMute(spec.muteId)}
                                    className={`${styles.switch} ${muted ? styles.switchOn : ''}`}
                                >
                                    M
                                </button>
                                <button
                                    type="button"
                                    data-fm-row={spec.id}
                                    data-fm-column="solo"
                                    tabIndex={tabIndex}
                                    aria-pressed={solo}
                                    aria-label={t('preview.fmMusic.solo', { channel: spec.label })}
                                    title={t('preview.fmMusic.solo', { channel: spec.label })}
                                    onClick={() => onToggleSolo(spec.muteId)}
                                    className={`${styles.switch} ${solo ? styles.switchSolo : ''}`}
                                >
                                    S
                                </button>
                                <button
                                    type="button"
                                    data-fm-row={spec.id}
                                    data-fm-column="name"
                                    tabIndex={tabIndex}
                                    aria-pressed={spec.id === selectedId}
                                    aria-label={t('preview.fmMusic.selectChannel', { channel: spec.label })}
                                    title={t('preview.fmMusic.selectChannel', { channel: spec.label })}
                                    onClick={() => onSelect(spec.id)}
                                    className={`${styles.name} ${spec.id === selectedId ? styles.nameSelected : ''}`}
                                >
                                    {spec.label}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </div>
            <div ref={hostRef} className={styles.canvasHost}>
                {/* The numbers and the meters are the canvas's; each channel's controls are the buttons beside it. */}
                <canvas ref={canvasRef} aria-hidden="true" className={styles.canvas} style={{ width: `${layout.width}px`, height: `${layout.height}px` }} />
            </div>
        </div>
    );
};

export default FmChannelStage;
