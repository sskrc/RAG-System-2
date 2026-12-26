import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRight } from 'lucide-react';
import { useFileUrls } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { NARROW_BREAKPOINT, useElementSize, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { formatSize } from '../../../../utils/fileUtils';
import AnimControls from './animScore/AnimControls';
import { decodeSvga, SvgaError, svgaInfo, type SvgaMovie } from './animScore/svgaDecode';
import { useFileBytes } from '../Common/useFileLoad';
import styles from './SvgaPreview.module.css';

const MAX_SVGA_BYTES = 32 * 1024 * 1024;

/** The parts of the player library this viewer uses (its own typings declare a `Parser.load` of URLs only). */
interface SvgaPlayer {
    loops: number;
    setVideoItem: (item: unknown) => void;
    setContentMode: (mode: 'AspectFit') => void;
    startAnimation: () => void;
    pauseAnimation: () => void;
    stopAnimation: (clear?: boolean) => void;
    stepToFrame: (frame: number, andPlay?: boolean) => void;
    onFrame: (callback: (frame: number) => void) => void;
    onFinished: (callback: () => void) => void;
}
interface SvgaLibrary {
    Player: new (container: HTMLElement) => SvgaPlayer;
    Parser: new () => { load: (source: SvgaMovie, ok: (item: unknown) => void, fail?: (error: unknown) => void) => void };
}

/** 0 loops forever. The library reads the count when playback starts. */
const setLoops = (player: SvgaPlayer, loops: number): void => {
    player.loops = loops;
};

let libraryPromise: Promise<SvgaLibrary> | null = null;

/**
 * The player library, once per page. It is the vendored copy in public/libs/svga (README.md there): a classic
 * script, so that its `new Function("return this")` is not reached, with the one `eval` of protobufjs's
 * `inquire` taken out. It sets `window.SVGA`.
 */
function loadSvgaLibrary(): Promise<SvgaLibrary> {
    if (!libraryPromise) {
        libraryPromise = new Promise<SvgaLibrary>((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/libs/svga/svga.min.js';
            script.async = true;
            script.onload = () => {
                const lib = (window as unknown as { SVGA?: SvgaLibrary }).SVGA;
                if (lib) resolve(lib);
                else reject(new Error('SVGA global missing'));
            };
            script.onerror = () => reject(new Error('SVGA script failed'));
            document.head.appendChild(script);
        });
        libraryPromise.catch(() => { libraryPromise = null; });
    }
    return libraryPromise;
}

interface SvgaPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const SvgaBody: React.FC<{ movie: SvgaMovie; filename: string; sizeBytes: number }> = ({ movie, filename, sizeBytes }) => {
    const { t } = useTranslation();
    const info = useMemo(() => svgaInfo(movie), [movie]);
    const rootRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const rootSize = useElementSize(rootRef);
    const stageSize = useElementSize(stageRef);
    const narrow = rootSize.width > 0 && rootSize.width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const [player, setPlayer] = useState<SvgaPlayer | null>(null);
    const [failed, setFailed] = useState(false);
    const [playing, setPlaying] = useState(true);
    const [frame, setFrame] = useState(0);
    const [loop, setLoop] = useState(true);

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let cancelled = false;
        let created: SvgaPlayer | null = null;
        (async () => {
            try {
                const lib = await loadSvgaLibrary();
                if (cancelled) return;
                const p = new lib.Player(host);
                created = p;
                setLoops(p, 0);
                p.setContentMode('AspectFit');
                p.onFrame((f) => { if (!cancelled) setFrame(f); });
                p.onFinished(() => { if (!cancelled) setPlaying(false); });
                new lib.Parser().load(movie, (item) => {
                    if (cancelled) return;
                    p.setVideoItem(item);
                    p.startAnimation();
                    setPlayer(p);
                }, () => { if (!cancelled) setFailed(true); });
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
            created?.stopAnimation(true);
            host.replaceChildren();
        };
    }, [movie]);

    useEffect(() => {
        // The player sizes its canvas from its container when it draws; a paused frame is drawn again for the new size.
        player?.setContentMode('AspectFit');
    }, [player, stageSize.width, stageSize.height]);

    const toggle = () => {
        if (!player) return;
        if (playing) player.pauseAnimation();
        else player.stepToFrame(!loop && frame >= info.frames - 1 ? 0 : frame, true);
        setPlaying(!playing);
    };
    const seek = (value: number) => {
        player?.stepToFrame(value, false);
        setFrame(value);
        setPlaying(false);
    };
    const changeLoop = (value: boolean) => {
        setLoop(value);
        if (!player) return;
        setLoops(player, value ? 0 : 1);
        // The loop count is read when playback starts: carry on from this frame with the new count.
        if (playing) player.stepToFrame(frame, true);
    };

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{info.width}×{info.height} · {info.fps} fps</span>
                <div className="vw-bar-actions">
                    <button
                        type="button"
                        className={`ui-tab-btn${panel.open ? ' is-active' : ''}`}
                        onClick={panel.toggle}
                        aria-expanded={panel.open}
                        aria-label={t('preview.animScore.togglePanel')}
                        title={t('preview.animScore.togglePanel')}
                    >
                        <PanelRight size={14} />
                    </button>
                </div>
            </div>
            <div className={styles.body}>
                <div ref={stageRef} className="vw-stage vw-stage--checker">
                    <div ref={hostRef} className={styles.host} />
                    {failed && <StatusPane tone="error" overlay onMedia>{t('preview.animScore.svgaFailed')}</StatusPane>}
                </div>
                {panel.open && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.animScore.info')}</div>
                        <dl className="vw-kv">
                            <dt className="vw-kv-key">{t('preview.animScore.size')}</dt>
                            <dd className="vw-kv-value">{info.width} × {info.height}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.fps')}</dt>
                            <dd className="vw-kv-value">{info.fps}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.frames')}</dt>
                            <dd className="vw-kv-value">{info.frames}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.duration')}</dt>
                            <dd className="vw-kv-value">{t('preview.animScore.seconds', { value: (info.frames / info.fps).toFixed(2) })}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.sprites')}</dt>
                            <dd className="vw-kv-value">{info.sprites}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.images')}</dt>
                            <dd className="vw-kv-value">{info.images}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.version')}</dt>
                            <dd className="vw-kv-value">{info.version}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.fileSize')}</dt>
                            <dd className="vw-kv-value">{formatSize(sizeBytes)}</dd>
                        </dl>
                    </ViewerPanel>
                )}
            </div>
            <AnimControls
                playing={playing}
                onToggle={toggle}
                seek={{ value: frame, max: info.frames - 1, onChange: seek }}
                readout={`${frame} / ${info.frames - 1}`}
                loop={{ value: loop, onChange: changeLoop }}
            />
        </div>
    );
};

const SvgaPreview: React.FC<SvgaPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_SVGA_BYTES);
    const decoded = useMemo(() => {
        if (file.status !== 'ready' || file.truncated) return null;
        try {
            return { movie: decodeSvga(file.bytes) };
        } catch (e) {
            return { error: e instanceof SvgaError ? e.message : 'format' };
        }
    }, [file]);

    if (file.status === 'loading') {
        return <StatusPane tone="loading">{t('preview.animScore.parsing')}</StatusPane>;
    }
    if (file.status === 'error' || file.truncated) {
        return <StatusPane tone="error">{file.status === 'ready' ? t('preview.animScore.tooLarge') : t('preview.animScore.loadFailed')}</StatusPane>;
    }
    if (!decoded || 'error' in decoded) {
        return <StatusPane tone="error">{t(decoded && decoded.error === 'large' ? 'preview.animScore.tooLarge' : 'preview.animScore.notSvga')}</StatusPane>;
    }
    return <SvgaBody key={`${fileUuid}|${shareToken ?? ''}`} movie={decoded.movie} filename={filename} sizeBytes={file.bytes.length} />;
};

export default SvgaPreview;
