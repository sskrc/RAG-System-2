import React, { useEffect, useRef, useState, useCallback, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
// @ts-expect-error vendored three.js MMD loader, JavaScript only
import { MMDLoader } from '../../../../libs/mmd/loaders/MMDLoader.js';
// @ts-expect-error vendored three.js MMD helper, JavaScript only
import { MMDAnimationHelper } from '../../../../libs/mmd/animation/MMDAnimationHelper.js';
import { Loader2, Play, Pause, Square, Volume2, VolumeX } from 'lucide-react';
import { isVmdFile, isVpdFile, formatMediaTime } from '../../../../utils/fileUtils';
import { useFileUrls } from '../Common/ShareContext';
import { ASSET_REFERENCE_BASE, createAssetResolver } from '../Common/siblings';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import { disposeThreeScene } from '../Common/disposeThreeScene';

let ammoPromise: Promise<void> | null = null;

/**
 * Ammo.js (the physics), once for the page. The script sets `window.Ammo` to a
 * factory, and the factory's promise replaces it with the instance once the
 * wasm is ready - so in between, `window.Ammo` is there but not usable, and a
 * model opened then failed with "btDefaultCollisionConfiguration is not a
 * constructor" (or, while the script was still loading, added a second one).
 * Every model waits on the one load instead.
 */
const loadAmmo = (): Promise<void> => {
    if (!ammoPromise) {
        ammoPromise = new Promise<void>((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/libs/ammo/ammo.wasm.js';
            script.async = true;
            script.onload = () => {
                (window as any).Ammo().then((Ammo: any) => {
                    (window as any).Ammo = Ammo;
                    resolve();
                });
            };
            script.onerror = () => reject(new Error('Failed to load Ammo.js'));
            document.head.appendChild(script);
        });
        ammoPromise.catch(() => { ammoPromise = null; });
    }
    return ammoPromise;
};

interface MMDPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

const MMDPreview: React.FC<MMDPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    // The registry does not pass a token to this viewer: it comes from the
    // share context, so the resolver must read the resolved one.
    const { contentUrl, shareToken: activeShareToken } = useFileUrls({ shareToken });
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const helperRef = useRef<MMDAnimationHelper | null>(null);
    const meshRef = useRef<THREE.SkinnedMesh | null>(null);
    const audioRef = useRef<THREE.Audio | null>(null);
    const audioListenerRef = useRef<THREE.AudioListener | null>(null);
    const clockRef = useRef(new THREE.Clock());
    const frameRef = useRef<number>(0);

    const [loading, setLoading] = useState(true);
    const [loadingProgress, setLoadingProgress] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const isPlayingRef = useRef(false);
    const loopRef = useRef(true);

    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [loop, setLoop] = useState(true);
    const [volume, setVolume] = useState(0.5);
    const [physicsEnabled, setPhysicsEnabled] = useState(true);

    // Sync refs for the animation loop
    useEffect(() => { isPlayingRef.current = isPlaying; }, [isPlaying]);
    useEffect(() => { loopRef.current = loop; }, [loop]);

    const lastProgressUpdateRef = useRef(0);

    const getMixer = useCallback(() => {
        if (!helperRef.current || !meshRef.current) return null;
        const objects = (helperRef.current as any).objects;
        if (!objects || !objects.get) return null;
        return objects.get(meshRef.current)?.mixer || null;
    }, []);

    const handleDrop = useCallback(async (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();

        const files = Array.from(e.dataTransfer.files);
        if (files.length === 0 || !meshRef.current || !helperRef.current) return;

        const file = files[0];
        const url = URL.createObjectURL(file);
        const loader = new MMDLoader();

        try {
            if (isVmdFile(file.name)) {
                loader.loadAnimation(url, meshRef.current, (vmd: any) => {
                    const clip = vmd as THREE.AnimationClip;
                    if (helperRef.current && meshRef.current) {
                        try {
                            helperRef.current.remove(meshRef.current);
                        } catch { /* no-op */ }
                    }
                    helperRef.current?.add(meshRef.current!, {
                        animation: clip,
                        physics: physicsEnabled
                    });

                    // Set duration from the loaded clip
                    const d = clip.duration;
                    console.log(`Loaded VMD: ${file.name}, duration: ${d}s, tracks: ${clip.tracks.length}`);
                    setDuration(d);
                    URL.revokeObjectURL(url);
                }, (xhr: ProgressEvent) => {
                    console.log((xhr.loaded / xhr.total * 100) + '% loaded');
                }, (err: ErrorEvent) => {
                    console.error('Failed to load VMD', err);
                    URL.revokeObjectURL(url);
                });
            } else if (isVpdFile(file.name)) {
                loader.loadVPD(url, false, (vpd: object) => {
                    loader.pourVpdIntoModel(meshRef.current!, vpd as any);
                    URL.revokeObjectURL(url);
                }, undefined, (err: ErrorEvent) => {
                    console.error('Failed to load VPD', err);
                    URL.revokeObjectURL(url);
                });
            } else if (file.type.startsWith('audio/') || file.name.endsWith('.wav')) {
                if (audioRef.current) {
                    helperRef.current.remove(audioRef.current);
                    audioRef.current.stop();
                }
                const audioLoader = new THREE.AudioLoader();
                audioLoader.load(url, (buffer) => {
                    URL.revokeObjectURL(url);
                    // Closed while the file decoded: nothing to play it into.
                    if (!audioListenerRef.current || !helperRef.current) return;
                    const audio = new THREE.Audio(audioListenerRef.current);
                    audio.setBuffer(buffer);
                    audio.setLoop(loop);
                    audio.setVolume(volume);
                    audioRef.current = audio;
                    helperRef.current.add(audio, { delayTime: 0 });
                });
            }
        } catch (err) {
            console.error('Drop error:', err);
            URL.revokeObjectURL(url);
        }
    }, [physicsEnabled, loop, volume]);

    // The scene setup effect below builds the whole WebGL scene (renderer,
    // Ammo physics, model load) once per model, so it must only re-run when the
    // model identity changes. The physics flag is read through an Effect Event:
    // toggles after load are applied live by the helper.enable effect further
    // down.
    const readPhysicsEnabled = useEffectEvent(() => physicsEnabled);
    // A PMX names its textures as relative paths (`tex\body.png`, sometimes
    // `..\tex\body.png`), resolved against the directory holding the model.
    // This used to be a recursive directory listing capped at depth 3, which a
    // share link could not recurse at all
    // (viewer-relative-asset-resolution-2026-09-21.md).
    const resolveAsset = useEffectEvent((requested: string) =>
        createAssetResolver({ baseFileUuid: fileUuid, shareToken: activeShareToken })(requested));

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let isDisposed = false;
        // `setup` is async, so the listener it adds cannot be removed through
        // a function it returns (the effect only ever saw the Promise): the
        // old renderer stayed reachable from `window` after close (PA-232).
        let removeResize: (() => void) | null = null;

        const setup = async () => {
            try {
                setLoading(true);
                setError(null);

                await loadAmmo();

                if (isDisposed) return;

                // Scene
                const scene = new THREE.Scene();
                // The same ground `.vw-stage` paints behind the canvas. A
                // THREE.Color cannot read a custom property, which is what
                // `viewerPalette` exists for; it is fixed across themes because
                // a model, like an image, is judged against a constant. This
                // file and ThreeDPreview each picked their own near-black
                // before, and the wrapper below picked a third (#000).
                scene.background = new THREE.Color(hexToInt(STAGE.ground));
                sceneRef.current = scene;

                // Camera
                const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 1, 2000);
                camera.position.set(0, 20, 30);
                cameraRef.current = camera;

                // Renderer
                const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
                renderer.setSize(container.clientWidth, container.clientHeight);
                renderer.setPixelRatio(window.devicePixelRatio);
                renderer.shadowMap.enabled = true;
                renderer.toneMapping = THREE.ReinhardToneMapping;
                container.appendChild(renderer.domElement);
                rendererRef.current = renderer;

                // Audio
                const listener = new THREE.AudioListener();
                camera.add(listener);
                audioListenerRef.current = listener;

                // Controls
                const controls = new OrbitControls(camera, renderer.domElement);
                controls.target.set(0, 10, 0);
                controls.update();
                controlsRef.current = controls;

                // Lights. An MMD model is authored to be lit this way - a soft
                // ambient, a violet key, a white spot - so the rig is part of
                // how the file is rendered, i.e. drawing data, and none of it
                // follows the app's theme.
                const ambient = new THREE.AmbientLight(0x666666, 0.8);
                scene.add(ambient);

                const directionalLight = new THREE.DirectionalLight(0x8877ff, 1.0);
                directionalLight.position.set(-1, 1, 1).normalize();
                directionalLight.castShadow = true;
                scene.add(directionalLight);

                const spotLight = new THREE.SpotLight(0xffffff, 1.0);
                spotLight.position.set(10, 20, 10);
                spotLight.angle = Math.PI / 4;
                spotLight.penumbra = 0.05;
                spotLight.decay = 2;
                spotLight.distance = 200;
                spotLight.castShadow = true;
                scene.add(spotLight);

                // Helper
                const helper = new MMDAnimationHelper();
                helperRef.current = helper;

                // Loader
                const loader = new MMDLoader();

                // Texture resolver. The sentinel resource path is what makes
                // the URL the manager sees be the reference as written, rather
                // than the model's own URL with the reference glued on.
                loader.setResourcePath(ASSET_REFERENCE_BASE);
                (loader as any).manager.setURLModifier((url: string) => resolveAsset(url));

                loader.load(
                    contentUrl(fileUuid),
                    (mmd: THREE.SkinnedMesh) => {
                        if (isDisposed) return;
                        const mesh = mmd;
                        mesh.castShadow = true;
                        mesh.receiveShadow = true;
                        scene.add(mesh);
                        meshRef.current = mesh;

                        helper.add(mesh, {
                            animation: mesh.animations,
                            physics: readPhysicsEnabled()
                        });

                        setLoading(false);
                    },
                    (xhr: ProgressEvent) => {
                        if (xhr.lengthComputable) {
                            setLoadingProgress(Math.floor(xhr.loaded / xhr.total * 100));
                        }
                    },
                    (err: ErrorEvent) => {
                        setError(`Failed to load MMD model: ${err}`);
                        setLoading(false);
                    }
                );

                const animate = () => {
                    if (isDisposed) return;
                    frameRef.current = requestAnimationFrame(animate);

                    if (isPlayingRef.current && helperRef.current) {
                        const delta = clockRef.current.getDelta();
                        helperRef.current.update(delta);
                        const mixer = getMixer();
                        if (mixer) {
                            const now = Date.now();
                            // Throttle UI updates to 10fps for performance
                            if (now - lastProgressUpdateRef.current > 100) {
                                setCurrentTime(mixer.time);
                                lastProgressUpdateRef.current = now;
                            }
                        }
                    } else {
                        // Keep clock updated even when paused to avoid huge delta when resuming
                        clockRef.current.getDelta();
                    }

                    controls.update();
                    renderer.render(scene, camera);
                };
                animate();

                const handleResize = () => {
                    if (!container || !camera || !renderer) return;
                    camera.aspect = container.clientWidth / container.clientHeight;
                    camera.updateProjectionMatrix();
                    renderer.setSize(container.clientWidth, container.clientHeight);
                };
                window.addEventListener('resize', handleResize);
                removeResize = () => window.removeEventListener('resize', handleResize);

            } catch (err) {
                setError(`Initialization error: ${err}`);
                setLoading(false);
            }
        };

        setup();

        return () => {
            isDisposed = true;
            cancelAnimationFrame(frameRef.current);
            removeResize?.();
            // A dropped track loops until stopped; the AudioContext is three's
            // shared one, so the nodes are disconnected rather than closed.
            const audio = audioRef.current;
            if (audio) {
                if (audio.source) audio.stop();
                audio.disconnect();
                audio.gain.disconnect();
                audioRef.current = null;
            }
            audioListenerRef.current?.gain.disconnect();
            audioListenerRef.current = null;
            helperRef.current = null;
            meshRef.current = null;
            // Textures included (the toon and sphere maps live in material
            // uniforms), and the WebGL context (disposeThreeScene.ts).
            disposeThreeScene(sceneRef.current, rendererRef.current, controlsRef.current);
            sceneRef.current = null;
            rendererRef.current = null;
            controlsRef.current = null;
        };
    }, [fileUuid, contentUrl, getMixer]);

    // Handle physics toggle without recreating the scene
    useEffect(() => {
        if (helperRef.current) {
            helperRef.current.enable('physics', physicsEnabled);
        }
    }, [physicsEnabled]);

    const togglePlay = () => {
        const nextPlaying = !isPlaying;
        setIsPlaying(nextPlaying);
        if (nextPlaying) {
            // Resume AudioContext on user gesture
            if (audioListenerRef.current && audioListenerRef.current.context.state === 'suspended') {
                audioListenerRef.current.context.resume();
            }
            if (audioRef.current && !audioRef.current.isPlaying) {
                audioRef.current.play();
            }
            // Use start() if not running, or getDelta() will handle continuity if it was already running
            if (!clockRef.current.running) {
                clockRef.current.start();
            }
        } else {
            if (audioRef.current && audioRef.current.isPlaying) {
                audioRef.current.pause();
            }
            // Don't stop the clock, just let it keep running so getDelta() works in the loop
        }
    };

    const handleStop = () => {
        setIsPlaying(false);
        clockRef.current.stop();
        const mesh: any = meshRef.current;
        if (mesh && mesh.mixer) {
            mesh.mixer.setTime(0);
            setCurrentTime(0);
        }
        if (audioRef.current) {
            audioRef.current.stop();
        }
    };

    const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const v = parseFloat(e.target.value);
        setVolume(v);
        if (audioRef.current) {
            audioRef.current.setVolume(v);
        }
    };

    const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
        const time = parseFloat(e.target.value);
        setCurrentTime(time);

        const mixer = getMixer();
        if (mixer) {
            mixer.setTime(time);

            // Sync audio if present
            if (audioRef.current) {
                const wasPlaying = audioRef.current.isPlaying;
                audioRef.current.stop();
                if (wasPlaying || isPlayingRef.current) {
                    audioRef.current.play(time);
                } else {
                    // Just update the internal offset if not playing? 
                    // THREE.Audio is a bit limited here.
                }
            }

            // Reset physics to avoid explosions when teleporting
            if (physicsEnabled && helperRef.current) {
                const physics = (helperRef.current as any).objects.get(meshRef.current)?.physics;
                if (physics) physics.reset();
            }
        }
    };

    return (
        /* One media stage: what fills it is the model's own render, so the
           ground is fixed across themes and everything floating on it - the
           transport, the drop hint - is on-media rather than chrome. */
        <div
            className="vw-stage"
            style={{ width: '100%', height: '100%' }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
        >
            <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

            {/* `.status-pane` rather than the <StatusPane> component for these
                two: the drop hint at the bottom of this file is a later sibling
                and would otherwise paint over the pane, which is what the
                z-index the hand-written version carried was preventing. */}
            {loading && (
                <div className="status-pane status-pane--on-media status-pane--overlay status-pane--stacked" style={{ zIndex: 10 }}>
                    <Loader2 size={48} className="animate-spin" />
                    <p>{t('preview.specialized.loadingMmd')} {loadingProgress}%</p>
                </div>
            )}

            {error && (
                <div className="status-pane status-pane--on-media status-pane--overlay status-pane--stacked status-pane--padded status-pane--error" style={{ zIndex: 10 }}>
                    <p style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)' }}>{t('common.error')}</p>
                    <p>{error}</p>
                    <button onClick={() => window.location.reload()} className="ui-secondary-action">{t('preview.specialized.retry')}</button>
                </div>
            )}

            {!loading && !error && (
                <div className="vw-media-scrim" style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: 'var(--space-7)', pointerEvents: 'none' }}>
                    <div style={{ maxWidth: '800px', margin: '0 auto', pointerEvents: 'auto' }}>
                        {/* Progress Bar (Seek Bar) */}
                        <div style={{ marginBottom: 'var(--space-6)', position: 'relative' }}>
                            <input
                                type="range"
                                min="0"
                                max={duration || 0}
                                step="0.01"
                                value={currentTime}
                                onChange={handleSeek}
                                style={{
                                    width: '100%',
                                    height: '4px',
                                    appearance: 'none',
                                    // The two halves of the track are painted by
                                    // hand here rather than left to `accentColor`,
                                    // so both take on-media tokens: the fill is
                                    // `--on-media-accent` because `--accent-primary`
                                    // inverts to a dark indigo the scrim swallows,
                                    // and the remainder is `--on-media-track`.
                                    background: `linear-gradient(to right, var(--on-media-accent) ${(currentTime / (duration || 1)) * 100}%, var(--on-media-track) ${(currentTime / (duration || 1)) * 100}%)`,
                                    borderRadius: 'var(--radius-1)',
                                    cursor: 'pointer',
                                }}
                            />
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-6)' }}>
                                {/* `.vw-media-btn` is the transport glyph: it
                                    carries the transparent ground, the on-media
                                    ink and - new here - a hover these two never
                                    had. The icon fills follow that ink through
                                    `currentColor` instead of naming white. */}
                                <button onClick={togglePlay} className="vw-media-btn">
                                    {isPlaying ? <Pause size={24} /> : <Play size={24} fill="currentColor" />}
                                </button>
                                <button onClick={handleStop} className="vw-media-btn">
                                    <Square size={20} fill="currentColor" />
                                </button>
                                <span style={{ color: 'var(--on-media-text)', fontSize: 'var(--text-3)', fontFamily: 'monospace' }}>
                                    {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
                                </span>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-8)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--on-media-text)' }}>
                                    {/* Muted keeps its dimmer glyph - that was
                                        the state signal, and `--on-media-text-muted`
                                        is the same relationship in a token. The
                                        unmuted icon just inherits the row's ink. */}
                                    {volume === 0 ? <VolumeX size={18} color="var(--on-media-text-muted)" /> : <Volume2 size={18} />}
                                    <input
                                        type="range"
                                        min="0" max="1" step="0.01"
                                        value={volume}
                                        onChange={handleVolumeChange}
                                        style={{ width: '80px', accentColor: 'var(--on-media-accent)' }}
                                    />
                                </div>

                                {/* Both toggles keep "on is lit, off is not",
                                    but as the class's accent-on-a-fill rather
                                    than an indigo-vs-grey pair of inline
                                    backgrounds - which would now outrank
                                    `.vw-media-btn`'s hover. Framed so an
                                    unlit one still reads as a button against
                                    the render behind the scrim. */}
                                <button
                                    onClick={() => setPhysicsEnabled(!physicsEnabled)}
                                    className={`vw-media-btn vw-media-btn--framed${physicsEnabled ? ' is-active' : ''}`}
                                    style={{ padding: 'var(--space-2) var(--space-5)', fontSize: 'var(--text-2)' }}
                                >
                                    {t('preview.specialized.physics')}: {physicsEnabled ? 'ON' : 'OFF'}
                                </button>

                                <button
                                    onClick={() => setLoop(!loop)}
                                    className={`vw-media-btn vw-media-btn--framed${loop ? ' is-active' : ''}`}
                                    style={{ padding: 'var(--space-2) var(--space-5)', fontSize: 'var(--text-2)' }}
                                >
                                    {t('preview.specialized.loop')}: {loop ? 'ON' : 'OFF'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* The filename and the drop hint are printed ON the render, so
                they take a plate and `.vw-hint`'s on-media ink: bare
                `rgba(255,255,255,0.4)` text vanished over a pale model, and
                `--text-muted` would invert to near-black over a dark one. The
                block plate is the multi-line form - this is two lines, one of
                them a filename that has to be allowed to wrap. */}
            <div className="vw-plate vw-plate--block vw-plate--top-left vw-hint">
                <p>{t('preview.specialized.mmdPreview')}: {filename}</p>
                <p>{t('preview.specialized.mmdDropHint')}</p>
            </div>
        </div>
    );
};

export default MMDPreview;
