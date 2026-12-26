import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRight } from 'lucide-react';
import type { AnimationItem } from 'lottie-web';
import { useFileUrls } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { NARROW_BREAKPOINT, useElementWidth, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import { formatSize } from '../../../../utils/fileUtils';
import AnimControls from './animScore/AnimControls';
import { LottieError, readLottie, type LottieAnimation } from './animScore/lottieFile';
import { useFileBytes } from '../Common/useFileLoad';
import styles from './LottiePreview.module.css';

/** A Lottie file is JSON text, held whole in the page: a few MB is large, tens of MB is not an animation. */
const MAX_LOTTIE_BYTES = 48 * 1024 * 1024;

interface LottiePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

interface BodyProps {
    animations: LottieAnimation[];
    filename: string;
    sizeBytes: number;
}

const LottieBody: React.FC<BodyProps> = ({ animations, filename, sizeBytes }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const width = useElementWidth(rootRef);
    const narrow = width > 0 && width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const [index, setIndex] = useState(0);
    const [anim, setAnim] = useState<AnimationItem | null>(null);
    const [failed, setFailed] = useState(false);
    const [playing, setPlaying] = useState(true);
    const [frame, setFrame] = useState(0);
    const [loop, setLoop] = useState(true);
    const [speed, setSpeed] = useState(1);
    const current = animations[Math.min(index, animations.length - 1)];
    const info = current.info;

    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        let cancelled = false;
        let item: AnimationItem | null = null;
        (async () => {
            try {
                // `lottie_light` has no expression engine, which is the only part of Lottie that needs `eval`.
                const mod = await import('lottie-web/build/player/lottie_light');
                if (cancelled) return;
                item = mod.default.loadAnimation({
                    container: host,
                    renderer: 'svg',
                    loop: true,
                    autoplay: true,
                    // Lottie writes into the data it is given.
                    animationData: structuredClone(current.data),
                    rendererSettings: { preserveAspectRatio: 'xMidYMid meet' },
                });
                item.addEventListener('enterFrame', (e) => setFrame(Math.floor(e.currentTime)));
                item.addEventListener('complete', () => setPlaying(false));
                item.addEventListener('data_failed', () => setFailed(true));
                setFailed(false);
                setPlaying(true);
                setFrame(0);
                setAnim(item);
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
            item?.destroy();
        };
    }, [current]);

    useEffect(() => {
        if (!anim) return;
        anim.setLoop(loop);
        anim.setSpeed(speed);
    }, [anim, loop, speed]);

    const toggle = () => {
        if (!anim) return;
        if (playing) anim.pause();
        else if (!loop && frame >= info.frames - 1) anim.goToAndPlay(0, true);
        else anim.play();
        setPlaying(!playing);
    };
    const seek = (value: number) => {
        anim?.goToAndStop(value, true);
        setFrame(value);
        setPlaying(false);
    };

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{info.width}×{info.height} · {Math.round(info.fps * 100) / 100} fps</span>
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
                <div className="vw-stage vw-stage--checker">
                    <div ref={hostRef} className={styles.host} />
                    {failed && <StatusPane tone="error" overlay onMedia>{t('preview.animScore.lottieFailed')}</StatusPane>}
                </div>
                {panel.open && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.animScore.info')}</div>
                        <dl className="vw-kv">
                            <dt className="vw-kv-key">{t('preview.animScore.size')}</dt>
                            <dd className="vw-kv-value">{info.width} × {info.height}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.fps')}</dt>
                            <dd className="vw-kv-value">{Math.round(info.fps * 100) / 100}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.frames')}</dt>
                            <dd className="vw-kv-value">{info.frames}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.duration')}</dt>
                            <dd className="vw-kv-value">{t('preview.animScore.seconds', { value: (info.frames / info.fps).toFixed(2) })}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.layers')}</dt>
                            <dd className="vw-kv-value">{info.layers}</dd>
                            <dt className="vw-kv-key">{t('preview.animScore.assets')}</dt>
                            <dd className="vw-kv-value">{info.assets}</dd>
                            {info.version && <><dt className="vw-kv-key">{t('preview.animScore.version')}</dt><dd className="vw-kv-value">{info.version}</dd></>}
                            {info.name && <><dt className="vw-kv-key">{t('preview.animScore.name')}</dt><dd className="vw-kv-value">{info.name}</dd></>}
                            <dt className="vw-kv-key">{t('preview.animScore.fileSize')}</dt>
                            <dd className="vw-kv-value">{formatSize(sizeBytes)}</dd>
                        </dl>
                        {animations.length > 1 && (
                            <>
                                <div className="vw-section">{t('preview.animScore.animations')}<span>{animations.length}</span></div>
                                {animations.map((a, i) => (
                                    <div key={a.id} className="vw-row">
                                        <button
                                            type="button"
                                            className={`ui-plain-button ${styles.rowButton}`}
                                            aria-pressed={i === index}
                                            onClick={() => setIndex(i)}
                                        >
                                            <span className="vw-row-name">{a.id}</span>
                                        </button>
                                    </div>
                                ))}
                            </>
                        )}
                    </ViewerPanel>
                )}
            </div>
            <AnimControls
                playing={playing}
                onToggle={toggle}
                seek={{ value: frame, max: info.frames - 1, onChange: seek }}
                readout={`${frame} / ${info.frames - 1}`}
                loop={{ value: loop, onChange: setLoop }}
                speed={{ value: speed, onChange: setSpeed }}
            />
        </div>
    );
};

const LottiePreview: React.FC<LottiePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_LOTTIE_BYTES);
    const dotLottie = filename.toLowerCase().endsWith('.lottie');
    const parsed = useMemo(() => {
        if (file.status !== 'ready' || file.truncated) return null;
        try {
            return { animations: readLottie(file.bytes, dotLottie) };
        } catch (e) {
            return { error: e instanceof LottieError ? e.message : 'shape' };
        }
    }, [file, dotLottie]);

    if (file.status === 'loading') {
        return <StatusPane tone="loading">{t('preview.animScore.parsing')}</StatusPane>;
    }
    if (file.status === 'error' || file.truncated) {
        return <StatusPane tone="error">{file.status === 'ready' ? t('preview.animScore.tooLarge') : t('preview.animScore.loadFailed')}</StatusPane>;
    }
    if (!parsed || 'error' in parsed) {
        return <StatusPane tone="error">{t(parsed && parsed.error === 'large' ? 'preview.animScore.tooLarge' : 'preview.animScore.notLottie')}</StatusPane>;
    }
    return <LottieBody key={`${fileUuid}|${shareToken ?? ''}`} animations={parsed.animations} filename={filename} sizeBytes={file.bytes.length} />;
};

export default LottiePreview;
