import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Minus, Pause, Play, Plus, Square } from 'lucide-react';
import { formatMediaTime } from '../../../../../utils/fileUtils';
import type { FmPlayer, FmSnapshot } from './fmPlayer';
import styles from './FmTransport.module.css';

// The player's controls: play and pause, stop, the position (a slider that seeks), the loop count. `onPlay` is
// the screen's handler for a click or the key: it is where `player.play()` is called, because the browser starts
// the sound only for a gesture of the person.

interface FmTransportProps {
    player: FmPlayer;
    snapshot: FmSnapshot;
    /** play() has been called and the browser has not yet let the sound start. */
    resuming: boolean;
    onPlay(): void;
    onPause(): void;
    onStop(): void;
    onLoops(loops: number): void;
    /** The tracks of a file that holds several (GME: an NSF's songs); absent: one song. `current` counts from 0. */
    tracks?: { count: number; current: number };
    onTrack?(track: number): void;
}

const POSITION_INTERVAL_MS = 200;
const LOOPS_MAX = 99;

const FmTransport: React.FC<FmTransportProps> = ({ player, snapshot, resuming, onPlay, onPause, onStop, onLoops, tracks, onTrack }) => {
    const { t } = useTranslation();
    const [position, setPosition] = useState(0);
    // while the slider is held, it shows where it is held and nothing else moves it
    const [dragging, setDragging] = useState<number | null>(null);

    useEffect(() => {
        const read = () => setPosition(player.positionSec());
        read();
        const timer = setInterval(read, POSITION_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [player]);

    const { status, durationSec, mode } = snapshot;
    const ready = status === 'ready' || status === 'playing' || status === 'paused' || status === 'ended';
    const playing = status === 'playing';
    const seekable = ready && durationSec !== null;
    const shown = dragging ?? Math.min(position, durationSec ?? position);
    const playLabel = playing ? t('preview.pause') : mode === 'silent' ? t('preview.fmMusic.playSilent') : t('preview.play');

    return (
        <div className={styles.transport}>
            <div className={styles.buttons}>
                <button
                    type="button"
                    onClick={playing ? onPause : onPlay}
                    disabled={!ready}
                    aria-label={playLabel}
                    title={playLabel}
                    className={`ui-playback-toggle ${styles.play}`}
                >
                    {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" className={styles.playIcon} />}
                </button>
                <button
                    type="button"
                    onClick={onStop}
                    disabled={!ready}
                    aria-label={t('preview.stop')}
                    title={t('preview.stop')}
                    className="ui-icon-button ui-icon-button--round"
                >
                    <Square size={16} />
                </button>
            </div>
            <div className={styles.position}>
                <input
                    type="range"
                    min={0}
                    max={Math.max(durationSec ?? 0, 0.1)}
                    step={0.1}
                    value={shown}
                    disabled={!seekable}
                    aria-label={t('preview.fmMusic.position')}
                    aria-valuetext={`${formatMediaTime(shown)}${durationSec !== null ? ` / ${formatMediaTime(durationSec)}` : ''}`}
                    className={styles.slider}
                    onPointerDown={() => setDragging(position)}
                    onPointerUp={() => {
                        if (dragging !== null) player.seek(dragging);
                        setDragging(null);
                    }}
                    onPointerCancel={() => setDragging(null)}
                    onChange={(event) => {
                        const value = Number(event.target.value);
                        // a drag is committed when the pointer is released; the keys of a focused slider seek at once
                        if (dragging !== null) setDragging(value);
                        else player.seek(value);
                    }}
                />
                <div className={styles.times}>
                    <span>{formatMediaTime(shown)}</span>
                    {snapshot.seeking && <span className={styles.seeking}>{t('preview.fmMusic.seeking')}</span>}
                    <span>{durationSec !== null ? formatMediaTime(durationSec) : '--:--'}</span>
                </div>
            </div>
            {tracks && tracks.count > 1 && onTrack && (
                <div className={styles.loops}>
                    <span className={styles.loopsLabel}>{t('preview.fmMusic.track')}</span>
                    <button
                        type="button"
                        onClick={() => onTrack(tracks.current - 1)}
                        disabled={tracks.current <= 0}
                        aria-label={t('preview.fmMusic.trackPrevious')}
                        title={t('preview.fmMusic.trackPrevious')}
                        className="ui-icon-button"
                    >
                        <ChevronLeft size={13} />
                    </button>
                    <output className={styles.loopsValue} aria-label={t('preview.fmMusic.track')}>{`${tracks.current + 1} / ${tracks.count}`}</output>
                    <button
                        type="button"
                        onClick={() => onTrack(tracks.current + 1)}
                        disabled={tracks.current >= tracks.count - 1}
                        aria-label={t('preview.fmMusic.trackNext')}
                        title={t('preview.fmMusic.trackNext')}
                        className="ui-icon-button"
                    >
                        <ChevronRight size={13} />
                    </button>
                </div>
            )}
            <div className={styles.loops}>
                <span className={styles.loopsLabel}>{t('preview.fmMusic.loops')}</span>
                <button
                    type="button"
                    className="ui-icon-button"
                    onClick={() => onLoops(snapshot.loops - 1)}
                    disabled={snapshot.loops <= 1}
                    aria-label={t('preview.fmMusic.loopsDown')}
                    title={t('preview.fmMusic.loopsDown')}
                >
                    <Minus size={14} />
                </button>
                <output className={styles.loopsValue} aria-label={t('preview.fmMusic.loops')}>{snapshot.loops}</output>
                <button
                    type="button"
                    className="ui-icon-button"
                    onClick={() => onLoops(snapshot.loops + 1)}
                    disabled={snapshot.loops >= LOOPS_MAX}
                    aria-label={t('preview.fmMusic.loopsUp')}
                    title={t('preview.fmMusic.loopsUp')}
                >
                    <Plus size={14} />
                </button>
            </div>
            {resuming && <span className={styles.resuming} role="status">{t('preview.fmMusic.resuming')}</span>}
        </div>
    );
};

export default FmTransport;
