import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRight } from 'lucide-react';
import type { Rive } from '@rive-app/canvas';
import { useFileUrls } from '../Common/ShareContext';
import ViewerPanel from '../Common/ViewerPanel';
import { NARROW_BREAKPOINT, useElementSize, usePanelOpen } from '../Common/useElementWidth';
import StatusPane from '../../../common/StatusPane';
import AnimControls from './animScore/AnimControls';
import { useFileBytes } from '../Common/useFileLoad';
import styles from './RivePreview.module.css';

const MAX_RIVE_BYTES = 64 * 1024 * 1024;

interface ArtboardInfo {
    name: string;
    animations: string[];
    stateMachines: { name: string; inputs: string[] }[];
}

/** What plays: the file's own default, one animation, or one state machine. */
type Pick = { kind: 'default' } | { kind: 'animation' | 'machine'; name: string };

interface RivePreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const RiveBody: React.FC<{ bytes: Uint8Array; filename: string }> = ({ bytes, filename }) => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const rootSize = useElementSize(rootRef);
    const stageSize = useElementSize(stageRef);
    const narrow = rootSize.width > 0 && rootSize.width < NARROW_BREAKPOINT;
    const panel = usePanelOpen(narrow);
    const [artboardName, setArtboardName] = useState<string | undefined>(undefined);
    const [pick, setPick] = useState<Pick>({ kind: 'default' });
    const [artboards, setArtboards] = useState<ArtboardInfo[]>([]);
    const [active, setActive] = useState('');
    const [inst, setInst] = useState<Rive | null>(null);
    const [playing, setPlaying] = useState(true);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        let cancelled = false;
        let created: Rive | null = null;
        (async () => {
            try {
                const rive = await import('@rive-app/canvas');
                if (cancelled) return;
                // The runtime fetches its wasm from unpkg / jsdelivr unless told where it is.
                rive.RuntimeLoader.setWasmUrl('/libs/rive/rive.wasm');
                rive.RuntimeLoader.setWasmFallbackUrl('/libs/rive/rive_fallback.wasm');
                const r: Rive = new rive.Rive({
                    // A copy: the runtime may take the buffer, and the next choice builds it again.
                    buffer: bytes.slice().buffer,
                    canvas,
                    autoplay: true,
                    artboard: artboardName,
                    animations: pick.kind === 'animation' ? pick.name : undefined,
                    stateMachine: pick.kind === 'machine' ? pick.name : undefined,
                    onLoad: () => {
                        if (cancelled) return;
                        r.resizeDrawingSurfaceToCanvas();
                        setArtboards((r.contents.artboards ?? []).map((a) => ({
                            name: a.name,
                            animations: a.animations,
                            stateMachines: a.stateMachines.map((m) => ({ name: m.name, inputs: m.inputs.map((i) => i.name) })),
                        })));
                        setActive(r.activeArtboard);
                        setFailed(false);
                        setPlaying(true);
                        setInst(r);
                    },
                    onLoadError: () => { if (!cancelled) setFailed(true); },
                    onPlay: () => { if (!cancelled) setPlaying(true); },
                    onPause: () => { if (!cancelled) setPlaying(false); },
                    onStop: () => { if (!cancelled) setPlaying(false); },
                });
                created = r;
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
            created?.cleanup();
        };
    }, [bytes, artboardName, pick]);

    useEffect(() => {
        inst?.resizeDrawingSurfaceToCanvas();
    }, [inst, stageSize.width, stageSize.height]);

    const toggle = () => {
        if (!inst) return;
        if (inst.isPlaying) inst.pause();
        else inst.play();
    };
    const board = artboards.find((a) => a.name === active);

    return (
        <div ref={rootRef} className="vw-shell">
            <div className={narrow ? 'vw-bar vw-bar--wrap' : 'vw-bar'}>
                <span className="vw-bar-title">{filename}</span>
                {active && <span className="vw-bar-note">{active}</span>}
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
                    <canvas ref={canvasRef} className={styles.canvas} />
                    {failed && <StatusPane tone="error" overlay onMedia>{t('preview.animScore.riveFailed')}</StatusPane>}
                </div>
                {panel.open && (
                    <ViewerPanel drawer={narrow} onClose={panel.close} className="vw-scroll">
                        <div className="vw-section">{t('preview.animScore.artboards')}<span>{artboards.length}</span></div>
                        {artboards.map((a) => (
                            <div key={a.name} className="vw-row">
                                <button
                                    type="button"
                                    className={`ui-plain-button ${styles.rowButton}`}
                                    aria-pressed={a.name === active}
                                    onClick={() => {
                                        setArtboardName(a.name);
                                        setPick({ kind: 'default' });
                                    }}
                                >
                                    <span className="vw-row-name">{a.name}</span>
                                </button>
                            </div>
                        ))}
                        {board && (
                            <>
                                <div className="vw-section">{t('preview.animScore.stateMachines')}<span>{board.stateMachines.length}</span></div>
                                {board.stateMachines.map((m) => (
                                    <React.Fragment key={m.name}>
                                        <div className="vw-row">
                                            <button
                                                type="button"
                                                className={`ui-plain-button ${styles.rowButton}`}
                                                aria-pressed={pick.kind === 'machine' && pick.name === m.name}
                                                onClick={() => setPick({ kind: 'machine', name: m.name })}
                                            >
                                                <span className="vw-row-name">{m.name}</span>
                                            </button>
                                        </div>
                                        {m.inputs.length > 0 && (
                                            <div className={styles.inputs}>{t('preview.animScore.inputs')}: {m.inputs.join(', ')}</div>
                                        )}
                                    </React.Fragment>
                                ))}
                                <div className="vw-section">{t('preview.animScore.animations')}<span>{board.animations.length}</span></div>
                                {board.animations.map((name) => (
                                    <div key={name} className="vw-row">
                                        <button
                                            type="button"
                                            className={`ui-plain-button ${styles.rowButton}`}
                                            aria-pressed={pick.kind === 'animation' && pick.name === name}
                                            onClick={() => setPick({ kind: 'animation', name })}
                                        >
                                            <span className="vw-row-name">{name}</span>
                                        </button>
                                    </div>
                                ))}
                            </>
                        )}
                    </ViewerPanel>
                )}
            </div>
            <AnimControls playing={playing} onToggle={toggle} />
        </div>
    );
};

const RivePreview: React.FC<RivePreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const urls = useFileUrls({ shareToken });
    const file = useFileBytes(urls.contentUrl(fileUuid), MAX_RIVE_BYTES);
    if (file.status === 'loading') return <StatusPane tone="loading">{t('preview.animScore.parsing')}</StatusPane>;
    if (file.status === 'error' || file.truncated) {
        return <StatusPane tone="error">{file.status === 'ready' ? t('preview.animScore.tooLarge') : t('preview.animScore.loadFailed')}</StatusPane>;
    }
    return <RiveBody key={`${fileUuid}|${shareToken ?? ''}`} bytes={file.bytes} filename={filename} />;
};

export default RivePreview;
