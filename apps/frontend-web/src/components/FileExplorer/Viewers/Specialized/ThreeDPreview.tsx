import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsType } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, RotateCcw } from 'lucide-react';
import { buildContentUrl, buildThumbnailUrl } from '../Common/fileUrls';
import { ASSET_REFERENCE_BASE, createAssetResolver, referenceDirectoryBase } from '../Common/siblings';
import { fbxReferenceRemap, fbxRelativeTexturePaths } from './fbxTextureRefs';
import { apiFetch } from '../../../../lib/api';
import { STAGE, hexToInt } from '../Common/viewerPalette';
import StatusPane from '../../../common/StatusPane';

interface ThreeDPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    shareToken?: string;
    shareSubPath?: string;
    storageMode?: 'Object' | 'FileSystem' | 'GoogleDrive';
}

const DEBUG_3D = false;

// ── 3MF helpers ──────────────────────────────────────────────────────────────

/** 
 * Strip all XML namespace prefixes and declarations, but PRESERVE attribute values.
 * e.g. <p:object p:pid="1"> -> <object pid="1">
 */
const strip3mfNamespaces = (xml: string) => xml
    .replace(/<([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)/g, '<$2')
    .replace(/<\/([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)/g, '</$2')
    .replace(/\s+xmlns(?::[a-zA-Z0-9_-]+)?="[^"]*"/g, '') // remove xmlns
    .replace(/\s+([a-zA-Z0-9_-]+):([a-zA-Z0-9_-]+)=/g, ' $2='); // remove prefix from attributes (e.g. p:pid -> pid)

/** Parse 3MF 4×3 row-major transform string with Y/Z swap for Three.js */
const parse3mfTransform = (s: string): THREE.Matrix4 => {
    const v = s.trim().split(/\s+/).map(Number);
    if (v.length !== 12) return new THREE.Matrix4();
    // 3MF row-major: [m00 m01 m02 | m10 m11 m12 | m20 v21 m22 | tx ty tz]
    // Three.js column-major with Y↔Z swap:
    const m = new THREE.Matrix4();
    m.set(
        v[0], v[6], v[3], v[9],   // X row
        v[2], v[8], v[5], v[11],  // Y row (was Z)
        v[1], v[7], v[4], v[10],  // Z row (was Y)
        0, 0, 0, 1
    );
    return m;
};

/** Parse "#RRGGBB" or "#RRGGBBAA" to THREE.Color */
const parse3mfColor = (s: string): THREE.Color => new THREE.Color(s.substring(0, 7));

// Types for collected 3MF data
interface Mat3MF { id: string; colors: THREE.Color[] }
interface Obj3MF {
    id: string;
    pid?: string;
    pindex?: number;
    mesh?: { verts: Element[]; tris: Element[] };
    components: { objectid: string; transform?: string }[];
}
interface BuildItem3MF { objectid: string; transform?: string }

// ── Component ────────────────────────────────────────────────────────────────

const ThreeDPreview: React.FC<ThreeDPreviewProps> = ({ fileUuid, filename, compact = false, shareToken, storageMode }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControlsType | null>(null);
    const modelRef = useRef<THREE.Object3D | null>(null);
    const skeletonHelperRef = useRef<THREE.SkeletonHelper | null>(null);
    const mixerRef = useRef<THREE.AnimationMixer | null>(null);
    const clockRef = useRef<THREE.Clock>(new THREE.Clock());
    const frameRef = useRef<number>(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [info, setInfo] = useState<{ vertices: number; faces: number; points: number; lines: number } | null>(null);
    const [fallbackThumbnail, setFallbackThumbnail] = useState(false);
    const [fallbackMessage, setFallbackMessage] = useState<string>('USDZ preview fallback (thumbnail)');

    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    // The WebGL scene below is torn down and rebuilt only when the file itself
    // changes. The share token and the parent-directory identity are needed
    // solely to build URLs, so they are read through Effect Events: a parent
    // that resolves late (SharedView fills `parentUuid` from the share info)
    // must not dispose the renderer and re-download the model.
    const resolveUrl = useEffectEvent((uuid: string) => buildContentUrl(uuid, shareToken));
    // Every external reference below - a texture, an `mtllib`, a glTF's `.bin` -
    // goes through this: the reference as written, resolved against the
    // directory holding the model, in one request. The loaders are handed
    // `ASSET_REFERENCE_BASE` as their resource path so that what reaches the
    // `LoadingManager` is the reference itself rather than the model's URL with
    // the reference glued on (viewer-relative-asset-resolution-2026-09-21.md).
    const resolveAsset = useEffectEvent((
        requested: string,
        remapReference?: (relativePath: string) => string | null
    ) => createAssetResolver({ baseFileUuid: fileUuid, shareToken, remapReference })(requested));

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        // Scene
        const scene = new THREE.Scene();
        // The same ground `.vw-stage` paints behind the canvas. A THREE.Color
        // cannot read a custom property, which is what `viewerPalette` exists
        // for; the value is fixed across themes because a model, like an image,
        // is judged against a constant rather than against the app's chrome.
        scene.background = new THREE.Color(hexToInt(STAGE.ground));
        sceneRef.current = scene;

        // Camera
        const camera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.01, 1000);
        camera.position.set(3, 2, 3);
        cameraRef.current = camera;

        // Renderer
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(container.clientWidth, container.clientHeight);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.2;
        container.appendChild(renderer.domElement);
        rendererRef.current = renderer;

        // Controls
        let controls: OrbitControlsType | null = null;
        const initControls = async () => {
            const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
            controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.08;
            controls.rotateSpeed = 0.8;
            controls.zoomSpeed = 1.2;
            controls.autoRotate = true;
            controls.autoRotateSpeed = 1.0;
            controlsRef.current = controls;
        };
        initControls();

        // Lighting. The rig - a white key, an indigo fill, a blue/olive
        // sky-and-ground bounce - is how the model is rendered rather than
        // chrome around it, so these literals are drawing data and stay.
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
        scene.add(ambientLight);

        const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.0);
        dirLight1.position.set(5, 8, 5);
        dirLight1.castShadow = true;
        scene.add(dirLight1);

        const dirLight2 = new THREE.DirectionalLight(0x6366f1, 0.4);
        dirLight2.position.set(-3, 4, -3);
        scene.add(dirLight2);

        const hemiLight = new THREE.HemisphereLight(0x8888ff, 0x444422, 0.4);
        scene.add(hemiLight);

        // Grid. Scene furniture rather than part of the model, so it takes the
        // shared pair from `viewerPalette` instead of a fifth hand-picked one -
        // this file and MMDPreview each had their own near-black before.
        const gridHelper = new THREE.GridHelper(10, 20, hexToInt(STAGE.gridMajor), hexToInt(STAGE.gridMinor));
        scene.add(gridHelper);

        // Load model
        const url = resolveUrl(fileUuid);
        const ext = filename.split('.').pop()?.toLowerCase() || '';
        let disposed = false;

        const disposeObject3D = (object: THREE.Object3D | null) => {
            if (!object) return;
            object.traverse((child) => {
                const anyChild = child as any;
                if (anyChild.isMesh || anyChild.isLine || anyChild.isPoints) {
                    anyChild.geometry?.dispose();
                    if (Array.isArray(anyChild.material)) {
                        anyChild.material.forEach((m: any) => m.dispose());
                    } else if (anyChild.material) {
                        anyChild.material.dispose();
                    }
                }
            });
        };

        const clearLoadedContent = () => {
            if (modelRef.current) {
                scene.remove(modelRef.current);
                disposeObject3D(modelRef.current);
                modelRef.current = null;
            }
            if (skeletonHelperRef.current) {
                scene.remove(skeletonHelperRef.current);
                disposeObject3D(skeletonHelperRef.current);
                skeletonHelperRef.current = null;
            }
            if (mixerRef.current) {
                mixerRef.current.stopAllAction();
                mixerRef.current = null;
            }
        };

        /** A manager that rewrites every reference the loader asks for. */
        const assetManager = (remapReference?: (relativePath: string) => string | null) => {
            const manager = new THREE.LoadingManager();
            manager.setURLModifier((requested) => resolveAsset(requested, remapReference));
            return manager;
        };

        const normalizeColladaPolygons = (xmlText: string) => {
            try {
                const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
                if (doc.querySelector('parsererror')) return xmlText;

                const polygonsList = Array.from(doc.getElementsByTagName('polygons'));
                if (polygonsList.length === 0) return xmlText;

                for (const polygonsEl of polygonsList) {
                    const inputEls = Array.from(polygonsEl.getElementsByTagName('input'))
                        .filter((input) => input.parentElement === polygonsEl);
                    const maxOffset = inputEls.reduce((acc, input) => {
                        const o = parseInt(input.getAttribute('offset') || '0', 10);
                        return Math.max(acc, Number.isFinite(o) ? o : 0);
                    }, 0);
                    const stride = Math.max(1, maxOffset + 1);

                    const pEls = Array.from(polygonsEl.getElementsByTagName('p'))
                        .filter((p) => p.parentElement === polygonsEl);

                    const flatIndices: number[] = [];
                    const vcount: number[] = [];
                    for (const pEl of pEls) {
                        const nums = (pEl.textContent || '')
                            .trim()
                            .split(/\s+/)
                            .map((v) => parseInt(v, 10))
                            .filter((v) => Number.isFinite(v));
                        const polyVertices = Math.floor(nums.length / stride);
                        if (polyVertices >= 3) {
                            vcount.push(polyVertices);
                            flatIndices.push(...nums);
                        }
                    }

                    if (vcount.length === 0 || flatIndices.length === 0) {
                        continue;
                    }

                    const ns = polygonsEl.namespaceURI || undefined;
                    const polylistEl = ns ? doc.createElementNS(ns, 'polylist') : doc.createElement('polylist');

                    for (const attr of Array.from(polygonsEl.attributes)) {
                        if (attr.name === 'count') continue;
                        polylistEl.setAttribute(attr.name, attr.value);
                    }
                    polylistEl.setAttribute('count', String(vcount.length));

                    for (const input of inputEls) {
                        polylistEl.appendChild(input.cloneNode(true));
                    }

                    const vcountEl = ns ? doc.createElementNS(ns, 'vcount') : doc.createElement('vcount');
                    vcountEl.textContent = vcount.join(' ');
                    polylistEl.appendChild(vcountEl);

                    const pEl = ns ? doc.createElementNS(ns, 'p') : doc.createElement('p');
                    pEl.textContent = flatIndices.join(' ');
                    polylistEl.appendChild(pEl);

                    polygonsEl.parentNode?.replaceChild(polylistEl, polygonsEl);
                }

                return new XMLSerializer().serializeToString(doc);
            } catch {
                return xmlText;
            }
        };

        const onModelLoaded = (object: THREE.Object3D, animations?: THREE.AnimationClip[]) => {
            if (disposed) return;
            clearLoadedContent();

            if (DEBUG_3D) console.log('[ThreeDPreview] onModelLoaded called with:', object);
            if (object.children) {
                if (DEBUG_3D) console.log(`[ThreeDPreview] Object has ${object.children.length} direct children`);
            }

            let vertices = 0;
            let faces = 0;
            let lines = 0;
            let points = 0;
            let meshCount = 0;
            let hasBones = false;
            object.traverse((child) => {
                if (DEBUG_3D) console.log(`[ThreeDPreview] Traversed child: name="${child.name}", type="${child.type}", isMesh=${(child as any).isMesh}`);
                const anyChild = child as any;
                if (anyChild.isBone) {
                    hasBones = true;
                }
                if (anyChild.isMesh || anyChild.isLine || anyChild.isPoints) {
                    const geo = anyChild.geometry;
                    const pos = geo?.attributes?.position;
                    if (!geo || !pos) return;

                    meshCount += 1;
                    vertices += pos.count;
                    if (anyChild.isMesh) {
                        if (geo.index?.count) {
                            faces += geo.index.count / 3;
                        } else {
                            faces += pos.count / 3;
                        }
                    } else if (anyChild.isLine || anyChild.isLineSegments || anyChild.isLineLoop) {
                        if (geo.index?.count) {
                            lines += geo.index.count / 2;
                        } else {
                            lines += Math.max(0, pos.count - 1);
                        }
                    } else if (anyChild.isPoints) {
                        points += pos.count;
                    }
                }
            });
            if (DEBUG_3D) console.log(`[ThreeDPreview] Final stats for ${filename}: vertices=${vertices}, faces=${faces}, lines=${lines}, points=${points}`);

            if ((meshCount === 0 || vertices === 0) && ext === 'usdz') {
                // Some USDZ files (especially USDC-only) parse to an empty group in current Three.js.
                // Fall back to generated thumbnail instead of showing a blank canvas.
                setFallbackThumbnail(true);
                setFallbackMessage(
                    ext === 'usdz'
                        ? 'USDZ geometry is not supported in this browser loader. Showing thumbnail.'
                        : 'Preview fallback (thumbnail)'
                );
                setInfo(null);
                setLoading(false);
                return;
            }

            const useSkeletonHelper = ext === 'fbx' && meshCount === 0 && hasBones;
            const skeletonHelper = useSkeletonHelper ? new THREE.SkeletonHelper(object) : null;
            if (skeletonHelper) {
                const helperMaterial = skeletonHelper.material as THREE.LineBasicMaterial;
                // The cyan is content: these lines ARE the file - an FBX with
                // bones and no mesh - drawn in a hue that stays legible against
                // whatever the rest of the scene turns out to be.
                helperMaterial.color.set(0x38bdf8);
                helperMaterial.transparent = true;
                helperMaterial.opacity = 0.95;
                helperMaterial.depthTest = false;
            }

            object.updateMatrixWorld(true);
            if (skeletonHelper) {
                skeletonHelper.updateMatrixWorld(true);
            }

            const boundsTarget = skeletonHelper ?? object;
            const box = new THREE.Box3().setFromObject(boundsTarget);
            const size = box.getSize(new THREE.Vector3());
            const maxDim = Math.max(size.x, size.y, size.z);

            if (maxDim > 0) {
                const scale = 2.5 / maxDim;
                object.scale.multiplyScalar(scale);
                object.updateMatrixWorld(true);
                if (skeletonHelper) skeletonHelper.updateMatrixWorld(true);
                const newBox = new THREE.Box3().setFromObject(boundsTarget);
                const newCenter = newBox.getCenter(new THREE.Vector3());
                object.position.x -= newCenter.x;
                object.position.z -= newCenter.z;
                object.position.y -= newBox.min.y;
                object.updateMatrixWorld(true);
                if (skeletonHelper) skeletonHelper.updateMatrixWorld(true);
            }

            setFallbackThumbnail(false);
            setFallbackMessage('USDZ preview fallback (thumbnail)');
            setInfo({
                vertices,
                faces: Math.floor(faces),
                lines: Math.floor(lines) + (skeletonHelper
                    ? Math.floor(((skeletonHelper.geometry as THREE.BufferGeometry).attributes.position?.count || 0) / 2)
                    : 0),
                points: Math.floor(points),
            });

            scene.add(object);
            modelRef.current = object;
            if (skeletonHelper) {
                scene.add(skeletonHelper);
            }
            skeletonHelperRef.current = skeletonHelper;

            const finalBox = new THREE.Box3().setFromObject(boundsTarget);
            const finalSize = finalBox.getSize(new THREE.Vector3());
            camera.position.set(3, 2, 3);
            if (controls) {
                controls.target.set(0, finalSize.y * 0.4, 0);
                controls.update();
            }

            if (animations && animations.length > 0) {
                const mixer = new THREE.AnimationMixer(object);
                animations.forEach((clip) => {
                    mixer.clipAction(clip).play();
                });
                mixerRef.current = mixer;
            }

            setLoading(false);
        };

        const onError = (err: unknown) => {
            if (disposed) return;
            console.error('Failed to load 3D model:', err);
            setError(`Failed to load: ${err instanceof Error ? err.message : 'Unknown error'}`);
            setLoading(false);
        };

        try {
            if (ext === 'glb' || ext === 'gltf') {
                import('three/examples/jsm/loaders/GLTFLoader.js').then(({ GLTFLoader }) => {
                    // A `.glb` carries everything inside it, but a `.gltf` names
                    // its `.bin` and its textures as relative paths - without
                    // this they were fetched from `/api/fs/files/<path>` and the
                    // model did not appear at all.
                    const loader = new GLTFLoader(assetManager());
                    loader.setResourcePath(ASSET_REFERENCE_BASE);
                    loader.load(url, (gltf) => onModelLoaded(gltf.scene, gltf.animations), undefined, onError);
                }).catch(onError);
            } else if (ext === 'dae') {
                (async () => {
                    try {
                        const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
                        const loader = new ColladaLoader(assetManager());
                        loader.setResourcePath(ASSET_REFERENCE_BASE);
                        const res = await apiFetch(url);
                        const raw = await res.text();
                        const normalized = normalizeColladaPolygons(raw);
                        const collada: any = loader.parse(normalized, '');
                        onModelLoaded(collada.scene, collada.scene?.animations || collada.animations);
                    } catch (err) {
                        onError(err);
                    }
                })();
            } else if (ext === 'obj') {
                import('three/examples/jsm/loaders/OBJLoader.js').then(async ({ OBJLoader }) => {
                    const loader = new OBJLoader(assetManager());
                    const loadObjOnly = () => {
                        loader.load(url, (obj) => onModelLoaded(obj), undefined, onError);
                    };

                    try {
                        const objResp = await apiFetch(url);
                        if (!objResp.ok) {
                            loadObjOnly();
                            return;
                        }
                        const objText = await objResp.text();
                        // The path is kept as written (`mtllib mats/body.mtl`):
                        // it used to be cut down to a basename because the
                        // sibling listing only knew the one folder.
                        const mtllibRefs = [...objText.matchAll(/^\s*mtllib\s+(.+?)\s*$/gim)]
                            .map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''))
                            .filter((m) => m.length > 0);
                        if (mtllibRefs.length === 0) {
                            loadObjOnly();
                            return;
                        }

                        const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js');
                        // An OBJ may name several material libraries and only
                        // ship one, so they are tried in order; the textures
                        // *inside* the MTL go through the same manager, which is
                        // what used to be missing (the MTL resolved, its
                        // `map_Kd` did not).
                        for (const ref of mtllibRefs) {
                            const mtlUrl = resolveAsset(ref);
                            if (mtlUrl === ref) continue;
                            try {
                                const mtlLoader = new MTLLoader(assetManager());
                                // `map_Kd ../textures/body.png` inside
                                // `mats/model.mtl` is relative to `mats/`, so
                                // the base carries that folder.
                                mtlLoader.setResourcePath(referenceDirectoryBase(ref));
                                const materials = await new Promise<any>((resolve, reject) => {
                                    mtlLoader.load(mtlUrl, resolve, undefined, reject);
                                });
                                if (disposed) return;
                                materials.preload();
                                loader.setMaterials(materials);
                                break;
                            } catch {
                                // Try the next `mtllib`, then draw untextured.
                            }
                        }
                        loadObjOnly();
                    } catch {
                        loadObjOnly();
                    }
                }).catch(onError);
            } else if (ext === 'fbx') {
                (async () => {
                    try {
                        const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
                        // Fetched here rather than by the loader, because the
                        // bytes are also what say where the textures are: three
                        // cuts an FBX's `RelativeFilename` down to a basename,
                        // so `texture/body.png` arrives as `body.png` and the
                        // folder has to be read back out of the file
                        // (fbxTextureRefs.ts). Same single download either way.
                        const res = await apiFetch(url);
                        const buffer = await res.arrayBuffer();
                        if (disposed) return;
                        const remap = fbxReferenceRemap(fbxRelativeTexturePaths(buffer));
                        const loader = new FBXLoader(assetManager(remap));
                        loader.setResourcePath(ASSET_REFERENCE_BASE);
                        const fbx = loader.parse(buffer, ASSET_REFERENCE_BASE);
                        onModelLoaded(fbx, fbx.animations);
                    } catch (err) {
                        onError(err);
                    }
                })();
            } else if (ext === 'stl') {
                import('three/examples/jsm/loaders/STLLoader.js').then(({ STLLoader }) => {
                    const loader = new STLLoader();
                    loader.load(url, (geometry) => {
                        geometry.computeVertexNormals();
                        // 0x8888cc is the stand-in material for the formats
                        // that carry no colour of their own (STL, PLY, XYZ,
                        // VTK, and the 3MF defaults further down). It is what
                        // the model is drawn IN, i.e. content, so it is not
                        // tokenized and does not follow the theme.
                        const material = new THREE.MeshStandardMaterial({
                            color: 0x8888cc,
                            metalness: 0.3,
                            roughness: 0.5,
                        });
                        onModelLoaded(new THREE.Mesh(geometry, material));
                    }, undefined, onError);
                }).catch(onError);
            } else if (ext === 'ply') {
                import('three/examples/jsm/loaders/PLYLoader.js').then(({ PLYLoader }) => {
                    const loader = new PLYLoader();
                    loader.load(url, (geometry) => {
                        geometry.computeVertexNormals();
                        const hasColors = !!geometry.attributes.color;

                        // If there are no indices, it might be a point cloud
                        if (!geometry.index && geometry.attributes.position) {
                            const material = new THREE.PointsMaterial({
                                size: 0.02,
                                vertexColors: hasColors,
                                color: hasColors ? 0xffffff : 0x8888cc,
                            });
                            onModelLoaded(new THREE.Points(geometry, material));
                        } else {
                            const material = new THREE.MeshStandardMaterial({
                                color: hasColors ? 0xffffff : 0x8888cc,
                                vertexColors: hasColors,
                                metalness: 0.2,
                                roughness: 0.6,
                            });
                            onModelLoaded(new THREE.Mesh(geometry, material));
                        }
                    }, undefined, onError);
                }).catch(onError);
            } else if (ext === '3ds') {
                import('three/examples/jsm/loaders/TDSLoader.js').then(({ TDSLoader }) => {
                    // A `.3ds` always names its textures as external files.
                    const loader = new TDSLoader(assetManager());
                    loader.setResourcePath(ASSET_REFERENCE_BASE);
                    loader.load(url, onModelLoaded, undefined, onError);
                }).catch(onError);
            } else if (ext === 'usdz') {
                if (DEBUG_3D) console.log(`[ThreeDPreview] Loading USDZ: ${url}`);
                import('three/examples/jsm/loaders/USDZLoader.js').then(({ USDZLoader }) => {
                    const loader = new USDZLoader();
                    loader.load(url, (obj) => {
                        if (disposed) return;
                        if (DEBUG_3D) console.log(`[ThreeDPreview] USDZ Loaded successfully: ${filename}`);
                        onModelLoaded(obj);
                    }, (progress) => {
                        if (disposed) return;
                        if (progress.total) {
                            if (DEBUG_3D) console.log(`[ThreeDPreview] USDZ Progress: ${Math.round(progress.loaded / progress.total * 100)}%`);
                        }
                    }, (err) => {
                        if (disposed) return;
                        console.error(`[ThreeDPreview] USDZ Load Error:`, err);
                        onError(err);
                    });
                }).catch(onError);
            } else if (ext === 'vrm') {
                Promise.all([
                    import('three/examples/jsm/loaders/GLTFLoader.js'),
                    import('@pixiv/three-vrm'),
                ]).then(([{ GLTFLoader }, { VRMLoaderPlugin, VRMUtils }]) => {
                    const loader = new GLTFLoader(assetManager());
                    loader.setResourcePath(ASSET_REFERENCE_BASE);
                    loader.register((parser) => new VRMLoaderPlugin(parser));
                    loader.load(url, (gltf) => {
                        const vrm = gltf.userData.vrm;
                        if (!vrm) {
                            onModelLoaded(gltf.scene, gltf.animations);
                            return;
                        }
                        VRMUtils.removeUnnecessaryVertices(vrm.scene);
                        VRMUtils.combineSkeletons(vrm.scene);
                        // VRM0 models face away from the default camera
                        VRMUtils.rotateVRM0(vrm);
                        onModelLoaded(vrm.scene);
                    }, undefined, onError);
                }).catch(onError);
            } else if (ext === 'pcd') {
                import('three/examples/jsm/loaders/PCDLoader.js').then(({ PCDLoader }) => {
                    const loader = new PCDLoader();
                    loader.load(url, (points) => onModelLoaded(points), undefined, onError);
                }).catch(onError);
            } else if (ext === 'xyz') {
                import('three/examples/jsm/loaders/XYZLoader.js').then(({ XYZLoader }) => {
                    const loader = new XYZLoader();
                    loader.load(url, (geometry: THREE.BufferGeometry) => {
                        const hasColors = !!geometry.attributes.color;
                        const material = new THREE.PointsMaterial({
                            size: 0.02,
                            vertexColors: hasColors,
                            color: hasColors ? 0xffffff : 0x8888cc,
                        });
                        onModelLoaded(new THREE.Points(geometry, material));
                    }, undefined, onError);
                }).catch(onError);
            } else if (ext === 'vtk') {
                import('three/examples/jsm/loaders/VTKLoader.js').then(({ VTKLoader }) => {
                    const loader = new VTKLoader();
                    loader.load(url, (geometry) => {
                        geometry.computeVertexNormals();
                        const material = new THREE.MeshStandardMaterial({
                            color: 0x8888cc,
                            metalness: 0.2,
                            roughness: 0.6,
                            side: THREE.DoubleSide,
                        });
                        onModelLoaded(new THREE.Mesh(geometry, material));
                    }, undefined, onError);
                }).catch(onError);
            } else if (ext === 'wrl') {
                import('three/examples/jsm/loaders/VRMLLoader.js').then(({ VRMLLoader }) => {
                    const loader = new VRMLLoader();
                    loader.load(url, (scene) => onModelLoaded(scene), undefined, onError);
                }).catch(onError);
            } else if (ext === '3mf') {
                // ── 3MF Loader ───────────────────────────────────────────
                apiFetch(url)
                    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.arrayBuffer(); })
                    .then(async (buf) => {
                        const { default: JSZip } = await import('jszip');
                        const zip = await JSZip.loadAsync(buf);
                        const zipFiles = Object.keys(zip.files);
                        const modelPaths = zipFiles.filter(p => p.toLowerCase().endsWith('.model'));
                        if (modelPaths.length === 0) throw new Error('No .model files in 3mf');

                        const allMaterials = new Map<string, Mat3MF>();
                        const allObjects = new Map<string, Obj3MF>();
                        const buildItems: BuildItem3MF[] = [];

                        // --- Bambu Studio Specific Parsing ---
                        const bambuColors: string[] = [];
                        const bambuExtruderMap = new Map<string, number>();

                        const projectFile = zipFiles.find(f => f.includes('project_settings.config'));
                        if (projectFile) {
                            try {
                                const projectRaw = await zip.files[projectFile].async('string');
                                const projectJson = JSON.parse(projectRaw);
                                if (Array.isArray(projectJson.filament_colour)) {
                                    bambuColors.push(...projectJson.filament_colour);
                                    if (DEBUG_3D) console.log('[3MF] Bambu project colors:', bambuColors);
                                }
                            } catch (e) {
                                console.warn('[3MF] Failed to parse project_settings.config', e);
                            }
                        }

                        const configFile = zipFiles.find(f => f.includes('model_settings.config'));
                        if (configFile) {
                            try {
                                const configRaw = await zip.files[configFile].async('string');
                                const configDoc = new DOMParser().parseFromString(configRaw, 'text/xml');
                                configDoc.querySelectorAll('object').forEach(objEl => {
                                    const oid = objEl.getAttribute('id');
                                    const extMeta = Array.from(objEl.querySelectorAll(':scope > metadata')).find(m => m.getAttribute('key') === 'extruder');
                                    if (oid && extMeta) {
                                        bambuExtruderMap.set(oid, parseInt(extMeta.getAttribute('value') || '1', 10));
                                    }
                                    objEl.querySelectorAll('part').forEach(partEl => {
                                        const pid = partEl.getAttribute('id');
                                        const pExtMeta = Array.from(partEl.querySelectorAll(':scope > metadata')).find(m => m.getAttribute('key') === 'extruder');
                                        if (pid && pExtMeta) {
                                            bambuExtruderMap.set(pid, parseInt(pExtMeta.getAttribute('value') || '1', 10));
                                        }
                                    });
                                });
                                if (DEBUG_3D) console.log(`[3MF] Bambu extruder map: ${bambuExtruderMap.size} entries`);
                            } catch (e) {
                                console.warn('[3MF] Failed to parse model_settings.config', e);
                            }
                        }
                        // -------------------------------------

                        // Pass 1: Collect everything
                        for (const mpath of modelPaths) {
                            const rawXml = await zip.files[mpath].async('string');
                            const cleanXml = strip3mfNamespaces(rawXml);
                            const doc = new DOMParser().parseFromString(cleanXml, 'text/xml');
                            if (doc.querySelector('parsererror')) {
                                console.warn('[3MF] XML parse error in', mpath);
                                continue;
                            }

                            // Collect basematerials → displaycolor
                            const bmEls = doc.querySelectorAll('basematerials');
                            if (bmEls.length === 0) {
                                const allTags = new Set<string>();
                                doc.querySelectorAll('*').forEach(el => allTags.add(el.tagName));
                                if (DEBUG_3D) console.log(`[3MF] No basematerials in ${mpath}. Found tags:`, [...allTags]);
                            }

                            bmEls.forEach(bm => {
                                const bmId = bm.getAttribute('id') || '';
                                const matColors: THREE.Color[] = [];
                                bm.querySelectorAll('base').forEach((b, bi) => {
                                    const dc = b.getAttribute('displaycolor');
                                    // Either the material's declared colour or a
                                    // neutral grey for one that declares none:
                                    // both are the file's own material, content
                                    // rather than chrome.
                                    const c = dc ? parse3mfColor(dc) : new THREE.Color(0x888888);
                                    matColors.push(c);
                                    if (DEBUG_3D) console.log(`[3MF]   Mat ${bmId} index ${bi}: color=${dc || 'none'} (${c.getHexString()})`);
                                });
                                if (bmId) allMaterials.set(bmId, { id: bmId, colors: matColors });
                            });

                            doc.querySelectorAll('object').forEach(objEl => {
                                const id = objEl.getAttribute('id') || '';
                                const pid = objEl.getAttribute('pid') || undefined;
                                const pindex = objEl.hasAttribute('pindex')
                                    ? parseInt(objEl.getAttribute('pindex')!, 10) : undefined;

                                if (pid && DEBUG_3D) console.log(`[3MF] Object id=${id}: pid=${pid}, pindex=${pindex}`);

                                const components: Obj3MF['components'] = [];
                                objEl.querySelectorAll('components > component').forEach(c => {
                                    components.push({
                                        objectid: c.getAttribute('objectid') || '',
                                        transform: c.getAttribute('transform') || undefined,
                                    });
                                });

                                const obj: Obj3MF = { id, pid, pindex, components };
                                const meshEl = objEl.querySelector('mesh');
                                if (meshEl) {
                                    const verts = Array.from(meshEl.querySelectorAll('vertices > vertex'));
                                    const tris = Array.from(meshEl.querySelectorAll('triangles > triangle'));
                                    if (tris.length > 0) {
                                        const t0Attrs: Record<string, string> = {};
                                        Array.from(tris[0].attributes).forEach(a => t0Attrs[a.name] = a.value);
                                        if (DEBUG_3D) console.log(`[3MF]   First triangle attrs:`, t0Attrs);
                                    }
                                    if (verts.length > 0 && tris.length > 0) {
                                        obj.mesh = { verts, tris };
                                        if (DEBUG_3D) console.log(`[3MF] Object id=${id}: ${verts.length} verts, ${tris.length} tris`);
                                    }
                                }
                                if (id) allObjects.set(id, obj);
                            });

                            doc.querySelectorAll('build > item').forEach(item => {
                                buildItems.push({
                                    objectid: item.getAttribute('objectid') || '',
                                    transform: item.getAttribute('transform') || undefined,
                                });
                            });
                        }

                        if (DEBUG_3D) console.log(`[3MF] Pass 1 complete: ${allObjects.size} objects, ${allMaterials.size} material groups collected`);

                        // Pass 2: Build Three.js hierarchy
                        // Content, like the single stand-in above: a 3MF whose
                        // objects declare no material gets one of these six so
                        // its parts stay distinguishable from each other.
                        const defaultColors = [0x8888cc, 0x88cc88, 0xcc8888, 0xcccc88, 0x88cccc, 0xcc88cc];
                        let colorIdx = 0;

                        const buildMeshFromObj = (obj: Obj3MF): THREE.Mesh | null => {
                            if (!obj.mesh) return null;
                            const { verts, tris } = obj.mesh;

                            const positions = new Float32Array(verts.length * 3);
                            verts.forEach((v, i) => {
                                positions[i * 3] = parseFloat(v.getAttribute('x') || '0');
                                positions[i * 3 + 1] = parseFloat(v.getAttribute('z') || '0');
                                positions[i * 3 + 2] = parseFloat(v.getAttribute('y') || '0');
                            });

                            // Check for per-face colors
                            // Check for per-face colors
                            const firstTriWithColor = tris.find(t => t.hasAttribute('pid'));
                            const hasFaceColors = !!firstTriWithColor;
                            if (hasFaceColors) {
                                if (DEBUG_3D) console.log(`[3MF]   mesh ${obj.id}: using face colors (first pid=${firstTriWithColor?.getAttribute('pid')})`);
                            } else if (obj.pid) {
                                if (DEBUG_3D) console.log(`[3MF]   mesh ${obj.id}: using object default color pid=${obj.pid}, index=${obj.pindex}`);
                            }

                            if (hasFaceColors) {
                                const fp = new Float32Array(tris.length * 9);
                                const fc = new Float32Array(tris.length * 9);
                                tris.forEach((t, i) => {
                                    const i1 = parseInt(t.getAttribute('v1') || '0', 10);
                                    const i3 = parseInt(t.getAttribute('v3') || '0', 10);
                                    const i2 = parseInt(t.getAttribute('v2') || '0', 10);
                                    // Vertex positions
                                    fp[i * 9] = positions[i1 * 3]; fp[i * 9 + 1] = positions[i1 * 3 + 1]; fp[i * 9 + 2] = positions[i1 * 3 + 2];
                                    fp[i * 9 + 3] = positions[i3 * 3]; fp[i * 9 + 4] = positions[i3 * 3 + 1]; fp[i * 9 + 5] = positions[i3 * 3 + 2];
                                    fp[i * 9 + 6] = positions[i2 * 3]; fp[i * 9 + 7] = positions[i2 * 3 + 1]; fp[i * 9 + 8] = positions[i2 * 3 + 2];

                                    const pid = t.getAttribute('pid') || obj.pid || '';
                                    const p1 = parseInt(t.getAttribute('p1') || '0', 10);
                                    const mat = allMaterials.get(pid);
                                    const c = mat?.colors[p1] ?? new THREE.Color(defaultColors[colorIdx % defaultColors.length]);
                                    fc[i * 9] = c.r; fc[i * 9 + 1] = c.g; fc[i * 9 + 2] = c.b;
                                    fc[i * 9 + 3] = c.r; fc[i * 9 + 4] = c.g; fc[i * 9 + 5] = c.b;
                                    fc[i * 9 + 6] = c.r; fc[i * 9 + 7] = c.g; fc[i * 9 + 8] = c.b;
                                });
                                const geo = new THREE.BufferGeometry();
                                geo.setAttribute('position', new THREE.BufferAttribute(fp, 3));
                                geo.setAttribute('color', new THREE.BufferAttribute(fc, 3));
                                geo.computeVertexNormals();
                                return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
                                    vertexColors: true, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide,
                                }));
                            } else {
                                const indices = new Uint32Array(tris.length * 3);
                                tris.forEach((t, i) => {
                                    indices[i * 3] = parseInt(t.getAttribute('v1') || '0', 10);
                                    indices[i * 3 + 1] = parseInt(t.getAttribute('v3') || '0', 10);
                                    indices[i * 3 + 2] = parseInt(t.getAttribute('v2') || '0', 10);
                                });
                                const geo = new THREE.BufferGeometry();
                                geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                                geo.setIndex(new THREE.BufferAttribute(indices, 1));
                                geo.computeVertexNormals();

                                let color: THREE.Color | number = defaultColors[colorIdx % defaultColors.length];
                                if (obj.pid !== undefined && obj.pindex !== undefined) {
                                    const mat = allMaterials.get(obj.pid);
                                    if (mat?.colors[obj.pindex]) color = mat.colors[obj.pindex];
                                } else {
                                    // Bambu Studio Fallback
                                    const extId = bambuExtruderMap.get(obj.id);
                                    if (extId !== undefined && bambuColors[extId - 1]) {
                                        color = new THREE.Color(bambuColors[extId - 1]);
                                        if (DEBUG_3D) console.log(`[3MF]   mesh ${obj.id}: applying Bambu color ${bambuColors[extId - 1]} for extruder ${extId}`);
                                    }
                                }
                                return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
                                    color, metalness: 0.3, roughness: 0.5, side: THREE.DoubleSide,
                                }));
                            }
                        };

                        const resolveObject = (objId: string, visited = new Set<string>()): THREE.Object3D | null => {
                            if (visited.has(objId)) return null;
                            visited.add(objId);
                            const obj = allObjects.get(objId);
                            if (!obj) return null;

                            const g = new THREE.Group();
                            const mesh = buildMeshFromObj(obj);
                            if (mesh) { g.add(mesh); colorIdx++; }

                            for (const comp of obj.components) {
                                const child = resolveObject(comp.objectid, visited);
                                if (child) {
                                    if (comp.transform) child.applyMatrix4(parse3mfTransform(comp.transform));
                                    g.add(child);
                                }
                            }
                            return g.children.length > 0 ? g : null;
                        };

                        const rootGroup = new THREE.Group();
                        if (buildItems.length > 0) {
                            buildItems.forEach(item => {
                                const resolved = resolveObject(item.objectid);
                                if (resolved) {
                                    if (item.transform) resolved.applyMatrix4(parse3mfTransform(item.transform));
                                    rootGroup.add(resolved);
                                }
                            });
                        } else {
                            allObjects.forEach(obj => {
                                const resolved = resolveObject(obj.id);
                                if (resolved) rootGroup.add(resolved);
                            });
                        }

                        if (rootGroup.children.length === 0) throw new Error('No mesh data found in 3MF');
                        onModelLoaded(rootGroup);
                    })
                    .catch(onError);
            } else {
                setError(`Unsupported format: .${ext}`);
                setLoading(false);
            }
        } catch (e) {
            onError(e);
        }

        const animate = () => {
            frameRef.current = requestAnimationFrame(animate);
            const delta = clockRef.current.getDelta();
            if (mixerRef.current) mixerRef.current.update(delta);
            if (controls) controls.update();
            renderer.render(scene, camera);
        };
        animate();

        const handleResize = () => {
            if (!container) return;
            const w = container.clientWidth;
            const h = container.clientHeight;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
        };
        const resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);

        return () => {
            disposed = true;
            resizeObserver.disconnect();
            cancelAnimationFrame(frameRef.current);
            if (controls) controls.dispose();
            clearLoadedContent();
            renderer.dispose();
            if (renderer.domElement.parentNode === container) {
                container.removeChild(renderer.domElement);
            }
            scene.traverse((child) => {
                const anyChild = child as any;
                if (anyChild.isMesh || anyChild.isLine || anyChild.isPoints) {
                    anyChild.geometry?.dispose();
                    if (Array.isArray(anyChild.material)) {
                        anyChild.material.forEach((m: any) => m.dispose());
                    } else if (anyChild.material) {
                        anyChild.material.dispose();
                    }
                }
            });
        };
    }, [fileUuid, filename]);

    const handleResetView = () => {
        if (cameraRef.current && controlsRef.current) {
            cameraRef.current.position.set(3, 2, 3);
            controlsRef.current.target.set(0, 0.3, 0);
            controlsRef.current.update();
        }
    };

    return (
        /* The whole viewer is one media stage: what fills it is the model's own
           render in the model's own materials, so the ground stays fixed across
           themes and every control floating on it is on-media rather than
           chrome. The radius sits on this element as well as on the canvas
           below, so the stage's ground is clipped to the same rounded rectangle
           instead of squaring off the corners the canvas rounds. The grab
           cursor is inherited by the canvas from `.vw-stage--grab`, which also
           carries the `grabbing` it never had while dragging. */
        <div
            className="vw-stage vw-stage--grab"
            style={{
                width: '100%',
                height: '100%',
                minHeight: compact ? '250px' : '400px',
                borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)',
            }}
        >
            <div
                ref={containerRef}
                style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: compact ? 'var(--radius-2)' : 'var(--radius-3)',
                    overflow: 'hidden',
                }}
            />

            {loading && <StatusPane tone="loading" overlay onMedia>{t('preview.specialized.loadingModel')}</StatusPane>}

            {/* The cube rather than the default alert: the icon is what says
                which viewer is reporting the failure. */}
            {error && <StatusPane tone="error" overlay onMedia icon={<Box size={32} />}>{error}</StatusPane>}

            {!loading && !error && (
                <>
                    {fallbackThumbnail && (
                        /* The thumbnail is the file's own pixels, so the wash
                           over the stage and the caption on it are on-media:
                           `.status-pane` supplies the centred column and
                           `--text-muted` would invert to near-black over the
                           picture. The blur stays inline - it is what makes the
                           half-lit canvas behind the thumbnail recede, and no
                           class in the vocabulary carries it. */
                        <div
                            className="status-pane status-pane--overlay status-pane--stacked vw-media-dim"
                            style={{ backdropFilter: 'blur(4px)' }}
                        >
                            <img
                                src={shareToken || !isPhysicalStorage
                                    ? buildThumbnailUrl(fileUuid, shareToken)
                                    : ''}
                                alt={filename}
                                style={{
                                    maxWidth: '92%',
                                    maxHeight: '82%',
                                    objectFit: 'contain',
                                    borderRadius: 'var(--radius-2)',
                                    boxShadow: 'var(--shadow-md)',
                                }}
                            />
                            {/* The block plate, not the single-line pill: this
                                message is a sentence about why the model could
                                not be drawn and has to be allowed to wrap. */}
                            <span className="vw-plate vw-plate--block vw-plate-dim">
                                {fallbackMessage}
                            </span>
                        </div>
                    )}

                    {/* A plate around the button rather than the button alone:
                        an unfilled control disappears against an arbitrarily
                        lit render, which is the fill the hand-written version
                        carried inline - and an inline fill would now outrank
                        `.vw-media-btn`'s own hover. */}
                    <div className="vw-plate vw-plate--top-right" style={{ padding: 'var(--space-2)' }}>
                        <button
                            onClick={handleResetView}
                            title={t('preview.specialized.resetView')}
                            className="vw-media-btn"
                        >
                            <RotateCcw size={14} /> {t('preview.specialized.resetView')}
                        </button>
                    </div>

                    {info && !compact && (
                        <div className="vw-plate vw-plate--bottom-left vw-plate-dim">
                            <span>▲ {info.vertices.toLocaleString()} vertices</span>
                            {info.faces > 0 && <span>◆ {info.faces.toLocaleString()} faces</span>}
                            {info.points > 0 && <span>● {info.points.toLocaleString()} points</span>}
                            {info.lines > 0 && <span>─ {info.lines.toLocaleString()} lines</span>}
                        </div>
                    )}

                    <div className="vw-plate vw-plate--bottom-right vw-hint">
                        {t('preview.specialized.dragRotateScrollZoomDot')}
                    </div>
                </>
            )}
        </div>
    );
};

export default ThreeDPreview;
