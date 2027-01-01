import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Music, PanelRight } from 'lucide-react';
import { focusMediaPlayerRoot, MEDIA_SHORTCUT_ROOT_PROPS, usePlayerShortcuts } from '../../Common/mediaShortcuts';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../../Common/useElementWidth';
import ViewerPanel from '../../Common/ViewerPanel';
import StatusPane from '../../../../common/StatusPane';
import FmAbout from './FmAbout';
import FmChannelStage from './FmChannelStage';
import FmNotices from './FmNotices';
import FmSongHeader from './FmSongHeader';
import FmSpectrum from './FmSpectrum';
import FmTonePanel, { type ToneFocus } from './FmTonePanel';
import FmTransport from './FmTransport';
import { channelOfDigit, clearMix, invertMutes, listedChannels, muteIdsOf, NO_MIX, silencedIds, toggleMute, toggleSolo, type MixState } from './fmChannels';
import { FmSupersededError, type FmPlayer } from './fmPlayer';
import { useFmShortcuts } from './fmShortcuts';
import { usePrefersReducedMotion } from './useFrameLoop';
import { useFmPlayer } from './useFmPlayer';
import { useRhythmChoice } from './useRhythmChoice';
import type { CompanionProblem } from './companions';
import type { FmFile, FmSongInfo } from './engine-protocol';
import type { FmEngineView } from './fmView';
import styles from './FmMusicViewer.module.css';

// The FM music viewer: a song of a chip-music format played in the page, shown as FMDSP shows it (a meter, a
// keyboard and the numbers for each channel), with the tones it uses laid open beside it. The viewer knows no
// format: it is given the engine's view (which channels, how a block's state becomes a frame; fmView.ts), the
// song's bytes and the files the song names, and draws what the player says.
//
// Nothing starts by itself. The sound is started by the person (the play button, or Space and K), and the two
// ways of starting it, a click and a key, are the only callers of `player.play()` (the browser lets a context start
// only for such a gesture). Where there is no sound (plain HTTP as dev is, or no Worklet), the same button runs the
// song silently, and the screen says so.

interface FmMusicViewerProps {
    engine: FmEngineView;
    song: Uint8Array;
    filename: string;
    /**
     * The files the song names, loaded. A new array is a new song (it is loaded again), so the caller keeps the same
     * array for the same files.
     */
    files?: FmFile[];
    /**
     * A rhythm ROM the person put next to the song (`ym2608_adpcm_rom.bin`). It is used when it is a ROM (8192 bytes, not one value
     * all through); when it is not, the screen says so and the bundle's substitute is used. Absent: the substitute. The song is
     * always loaded with an image the engine will take, or with none (rhythmRom.ts).
     */
    rhythmRom?: Uint8Array | null;
    /** The engine's name in the bundle's notices (the registry row's `noticesId`); the view's own id where the caller has no row. */
    noticesId?: string;
    /**
     * Told each time a song has been loaded, with what the engine says it names (`info.companions`). The caller that finds the files
     * the song needs gives them back as `files`, which loads the song again with them.
     */
    onSongInfo?: (info: FmSongInfo) => void;
    /** Files the song names that were not taken, and why (the notices say it; a file that is only not there is the engine's own notice). */
    companionProblems?: readonly CompanionProblem[];
    /** The files the song names are being looked for. */
    companionsPending?: boolean;
}

const NO_FILES: FmFile[] = [];
const NO_PROBLEMS: readonly CompanionProblem[] = [];

/** The root takes the player's keys while focus is in it (mediaShortcuts.ts); its class goes with the viewer's own. */
const { className: ROOT_KEYS_CLASS, ...ROOT_KEYS_PROPS } = MEDIA_SHORTCUT_ROOT_PROPS;

/** Seconds a j or l key moves the song (the player's keys: the arrows are the preview's). */
const JUMP_SEC = 10;

const FmMusicViewer: React.FC<FmMusicViewerProps> = ({ engine, song, filename, files = NO_FILES, rhythmRom, noticesId, onSongInfo, companionProblems = NO_PROBLEMS, companionsPending = false }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const reducedMotion = usePrefersReducedMotion();
    const { player, snapshot } = useFmPlayer(engine.createEnvironment);
    const rhythm = useRhythmChoice(engine, rhythmRom);

    // what is the person's: which channels are muted or soloed, which channel's tone is open
    const [mix, setMix] = useState<MixState>(NO_MIX);
    const [focus, setFocus] = useState<ToneFocus>({ kind: 'channel', id: engine.channels[0]?.id ?? '' });
    const [used, setUsed] = useState<ReadonlySet<string>>(new Set());
    const [resuming, setResuming] = useState(false);
    // a song of its own: what was chosen for the last one is not carried to it
    const [songSeen, setSongSeen] = useState<{ song: Uint8Array; engine: FmEngineView } | null>(null);
    const [songKey, setSongKey] = useState(0);
    // the track of a file that holds several (GME), the person's; absent: the first
    const [track, setTrack] = useState<number | undefined>(undefined);
    if (songSeen === null || songSeen.song !== song || songSeen.engine !== engine) {
        setSongSeen({ song, engine });
        if (songSeen !== null) {
            setTrack(undefined);
            setSongKey(songKey + 1);
            setMix(NO_MIX);
            setFocus({ kind: 'channel', id: engine.channels[0]?.id ?? '' });
            setUsed(new Set());
        }
    }

    // load the song when there is a player to load it; a player that is ended in the middle (a screen that is
    // unmounted, or React's second pass) has its load refused as superseded, which is not a failure
    useEffect(() => {
        // not before the rhythm image is known: the engine takes it when the song is loaded. What is given is an image or `null`,
        // never `undefined` (it would keep the last song's) and never an empty array (it would take the image away).
        if (!player || !rhythm) return;
        player.load(song, files, { ...(engine.features.rhythmRom ? { rhythmRom: rhythm.rom } : {}), ...(track === undefined ? {} : { track }) }).catch((error: unknown) => {
            if (error instanceof FmSupersededError) return;
            // any other refusal is in the player's snapshot (`error`), which the notices show
        });
    }, [player, song, files, engine, rhythm, track]);

    const info = snapshot?.info ?? null;
    // a song may name its own channels (GME's voices); the specs are the engine's, so a copy with the song's label is what is listed
    const labels = useMemo(() => (info ? engine.channelLabels?.(info) ?? null : null), [engine, info]);
    const channels = useMemo(
        () => listedChannels(engine.channels, used).map((spec) => (labels?.[spec.id] ? { ...spec, label: labels[spec.id] } : spec)),
        [engine, used, labels],
    );
    const allMuteIds = useMemo(() => muteIdsOf(engine.channels), [engine]);
    const silenced = useMemo(() => silencedIds(allMuteIds, mix), [allMuteIds, mix]);

    // the caller is told what the song names, once the engine has said it
    useEffect(() => {
        if (info) onSongInfo?.(info);
    }, [info, onSongInfo]);

    // the engine is told what is silenced: whenever it changes and whenever a song has been loaded (a new Worker has no mask)
    useEffect(() => {
        if (player && info) player.setMask(engine.maskFor(silenced));
    }, [player, engine, silenced, info]);

    const text = useMemo(() => (info ? engine.songText(info) : null), [engine, info]);
    const songTones = useMemo(() => (info ? engine.songTones(info) : []), [engine, info]);

    // ── the person's actions
    // `play()` is called here, from a click or a key and from nowhere else
    const start = (target: FmPlayer) => {
        setResuming(true);
        void target.play().finally(() => setResuming(false));
    };
    const onPlay = () => player && start(player);
    const onPause = () => player?.pause();
    const onStop = () => {
        if (!player) return;
        player.pause();
        player.seek(0);
    };
    const togglePlay = () => {
        if (!player || !snapshot) return;
        if (snapshot.status === 'playing') player.pause();
        else start(player);
    };

    const muteByKey = (code: string, key: string): boolean => {
        const spec = channelOfDigit(engine.channels, code, key);
        if (!spec) return false;
        setMix(toggleMute(mix, spec.muteId));
        return true;
    };
    const soloByKey = (code: string, key: string): boolean => {
        const spec = channelOfDigit(engine.channels, code, key);
        if (!spec) return false;
        setMix(toggleSolo(mix, spec.muteId));
        return true;
    };
    const selectChannel = (direction: -1 | 1) => {
        const index = focus.kind === 'channel' ? channels.findIndex((spec) => spec.id === focus.id) : -1;
        const target = index < 0 ? (direction > 0 ? 0 : channels.length - 1) : Math.min(channels.length - 1, Math.max(0, index + direction));
        const next = channels[target];
        if (next) setFocus({ kind: 'channel', id: next.id });
    };

    usePlayerShortcuts(
        {
            togglePlay,
            seekBy: (delta) => player?.seek(Math.max(0, player.positionSec() + (delta > 0 ? JUMP_SEC : -JUMP_SEC))),
            seekToFraction: (fraction) => {
                const duration = snapshot?.durationSec;
                if (player && duration) player.seek(fraction >= 1 ? duration : duration * fraction);
            },
        },
        { root: rootRef },
    );
    useFmShortcuts(
        {
            muteByKey,
            soloByKey,
            invertMutes: () => setMix(invertMutes(allMuteIds, mix)),
            clearMutes: () => setMix(clearMix()),
            selectChannel,
            togglePanel: panel.toggle,
        },
        { root: rootRef },
    );

    // the viewer takes the keys when it opens (as the other players do), unless the person is typing somewhere
    useEffect(() => focusMediaPlayerRoot(rootRef.current), []);

    const onUsed = useCallback((ids: string[]) => setUsed((previous) => new Set([...previous, ...ids])), []);
    const chosenChannel = focus.kind === 'channel' ? focus.id : null;
    const rhythmUsed = used.has('rhythm');

    if (!player || !snapshot) {
        return <div ref={rootRef} className={`vw-shell ${ROOT_KEYS_CLASS}`} {...ROOT_KEYS_PROPS} />;
    }

    return (
        <div ref={rootRef} className={`vw-shell ${ROOT_KEYS_CLASS}`} {...ROOT_KEYS_PROPS}>
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <Music size={15} />
                <span className="vw-bar-title">{filename}</span>
                <div className="vw-bar-actions">
                    <button
                        type="button"
                        onClick={panel.toggle}
                        aria-pressed={panel.open}
                        aria-label={t('preview.fmMusic.togglePanel')}
                        title={t('preview.fmMusic.togglePanel')}
                        className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}
                    >
                        <PanelRight size={13} />
                    </button>
                </div>
            </div>
            <FmSongHeader engine={engine} snapshot={snapshot} text={text} filename={filename} />
            <FmNotices
                snapshot={snapshot}
                rhythm={rhythm?.source ?? 'none'}
                rhythmRefused={rhythm?.refused ?? null}
                rhythmUsed={rhythmUsed && engine.features.rhythmRom}
                companionProblems={companionProblems}
                companionsPending={companionsPending}
            />
            <FmTransport
                player={player}
                snapshot={snapshot}
                resuming={resuming}
                onPlay={onPlay}
                onPause={onPause}
                onStop={onStop}
                onLoops={(loops) => player.setLoops(loops)}
                tracks={info?.tracks}
                onTrack={(next) => setTrack(next)}
            />
            <div className={styles.body}>
                <div className={styles.main}>
                    <div className={`vw-scroll ${styles.stageScroll}`}>
                        {snapshot.status === 'loading' || snapshot.status === 'idle' ? (
                            <StatusPane tone="loading" onMedia>{t('preview.fmMusic.loading')}</StatusPane>
                        ) : (
                            <FmChannelStage
                                key={songKey}
                                player={player}
                                engine={engine}
                                channels={channels}
                                mix={mix}
                                silenced={silenced}
                                selectedId={chosenChannel}
                                narrow={narrow}
                                reducedMotion={reducedMotion}
                                onSelect={(id) => setFocus({ kind: 'channel', id })}
                                onToggleMute={(muteId) => setMix(toggleMute(mix, muteId))}
                                onToggleSolo={(muteId) => setMix(toggleSolo(mix, muteId))}
                                onUsed={onUsed}
                            />
                        )}
                    </div>
                    <FmSpectrum player={player} silent={snapshot.mode === 'silent'} reducedMotion={reducedMotion} />
                </div>
                {panel.open && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} wide className="vw-scroll">
                        <FmTonePanel
                            player={player}
                            engine={engine}
                            channels={channels}
                            songTones={songTones}
                            focus={focus}
                            filename={filename}
                            onFocusSong={(index) => setFocus({ kind: 'song', index })}
                            onCopied={() => focusMediaPlayerRoot(rootRef.current)}
                        />
                        <FmAbout engineId={noticesId ?? engine.id} />
                    </ViewerPanel>
                )}
            </div>
        </div>
    );
};

export default FmMusicViewer;
