import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsType } from 'three/examples/jsm/controls/OrbitControls.js';
import { Loader2, Box, RotateCcw } from 'lucide-react';

interface ThreeDPreviewProps {
    fileUuid: string;
    filename: string;
    compact?: boolean;
    parentIno?: number;
    shareToken?: string;
    shareSubPath?: string;
    shareParentUuid?: string;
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
type PreviewSkeletonHelper = THREE.SkeletonHelper & { update: () => void };

// ── Component ────────────────────────────────────────────────────────────────

const ThreeDPreview: React.FC<ThreeDPreviewProps> = ({ fileUuid, filename, compact = false, parentIno, shareToken, shareParentUuid, storageMode }) => {
    const { t } = useTranslation();
    const containerRef = useRef<HTMLDivElement>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControlsType | null>(null);
    const modelRef = useRef<THREE.Object3D | null>(null);
    const skeletonHelperRef = useRef<PreviewSkeletonHelper | null>(null);
    const mixerRef = useRef<THREE.AnimationMixer | null>(null);
    const clockRef = useRef<THREE.Clock>(new THREE.Clock());
    const frameRef = useRef<number>(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [info, setInfo] = useState<{ vertices: number; faces: number; points: number; lines: number } | null>(null);
    const [fallbackThumbnail, setFallbackThumbnail] = useState(false);
    const [fallbackMessage, setFallbackMessage] = useState<string>('USDZ preview fallback (thumbnail)');

    const isPhysicalStorage = storageMode === 'FileSystem' || (!storageMode && fileUuid && /^\d+$/.test(fileUuid));

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        // Scene
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x0a0a14);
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

        // Lighting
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

        // Grid
        const gridHelper = new THREE.GridHelper(10, 20, 0x222244, 0x111133);
        scene.add(gridHelper);

        // Load model
        const resolveUrl = (uuid: string) => {
            if (shareToken) {
                let url = `/api/v1/public/shares/${shareToken}/content`;
                const resolvedUuid = uuid?.trim();
                if (resolvedUuid) {
                    url += `?uuid=${encodeURIComponent(resolvedUuid)}`;
                }
                return url;
            }
            return `/api/fs/files/${uuid}`;
        };

        const url = resolveUrl(fileUuid);
        const ext = filename.split('.').pop()?.toLowerCase() || '';
        let disposed = false;
        let siblingResolver: ((requested: string) => string) | null = null;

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

        const getSiblingResolver = async () => {
            if (siblingResolver) return siblingResolver;

            const byName = new Map<string, string>();
            try {
                const metadataUrl = shareToken
                    ? (shareParentUuid
                        ? `/api/v1/public/shares/${shareToken}/content?uuid=${encodeURIComponent(shareParentUuid)}`
                        : null)
                    : parentIno ? `/api/fs/metadata/${parentIno}/children` : null;

                if (metadataUrl) {
                    const res = await fetch(metadataUrl);
                    if (res.ok) {
                        const siblings = await res.json();
                        for (const s of siblings) {
                            if (s?.kind === 'File' && s?.file_uuid && s?.name) {
                                byName.set(String(s.name).toLowerCase(), String(s.file_uuid));
                            }
                        }
                    }
                }
            } catch {
                // Best-effort only
            }

            siblingResolver = (requested: string) => {
                const raw = (requested || '').trim();
                if (!raw) return requested;
                if (/^(data:|blob:|https?:\/\/)/i.test(raw)) return requested;
                if (raw.startsWith('/api/fs/files/')) return raw;

                const clean = raw
                    .replace(/^['"]|['"]$/g, '')
                    .replace(/\\/g, '/')
                    .split('#')[0]
                    .split('?')[0]
                    .trim();
                if (!clean) return requested;

                const decoded = (() => {
                    try { return decodeURIComponent(clean); } catch { return clean; }
                })();
                const base = decoded.split('/').pop() || decoded;
                const candidates = [decoded, base];
                for (const candidate of candidates) {
                    const uuid = byName.get(candidate.toLowerCase());
                    if (uuid) {
                        return resolveUrl(uuid);
                    }
                }

                return requested;
            };

            return siblingResolver;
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
            const skeletonHelper = useSkeletonHelper ? new THREE.SkeletonHelper(object) as PreviewSkeletonHelper : null;
            if (skeletonHelper) {
                const helperMaterial = skeletonHelper.material as THREE.LineBasicMaterial;
                helperMaterial.color.set(0x38bdf8);
                helperMaterial.transparent = true;
                helperMaterial.opacity = 0.95;
                helperMaterial.depthTest = false;
                object.updateMatrixWorld(true);
                skeletonHelper.update();
            }

            object.updateMatrixWorld(true);
            if (skeletonHelper) {
                skeletonHelper.update();
            }

            const boundsTarget = skeletonHelper ?? object;
            const box = new THREE.Box3().setFromObject(boundsTarget);
            const size = box.getSize(new THREE.Vector3());
            const maxDim = Math.max(size.x, size.y, size.z);

            if (maxDim > 0) {
                const scale = 2.5 / maxDim;
                object.scale.multiplyScalar(scale);
                object.updateMatrixWorld(true);
                if (skeletonHelper) skeletonHelper.update();
                const newBox = new THREE.Box3().setFromObject(boundsTarget);
                const newCenter = newBox.getCenter(new THREE.Vector3());
                object.position.x -= newCenter.x;
                object.position.z -= newCenter.z;
                object.position.y -= newBox.min.y;
                object.updateMatrixWorld(true);
                if (skeletonHelper) skeletonHelper.update();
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
                    const loader = new GLTFLoader();
                    loader.load(url, (gltf) => onModelLoaded(gltf.scene, gltf.animations), undefined, onError);
                }).catch(onError);
            } else if (ext === 'dae') {
                (async () => {
                    try {
                        const resolver = await getSiblingResolver();
                        const manager = new THREE.LoadingManager();
                        manager.setURLModifier((requested) => resolver(requested));
                        const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js');
                        const loader = new ColladaLoader(manager);
                        const res = await fetch(url);
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
                    const loader = new OBJLoader();
                    const loadObjOnly = () => {
                        loader.load(url, (obj) => onModelLoaded(obj), undefined, onError);
                    };

                    try {
                        const objResp = await fetch(url);
                        if (!objResp.ok) {
                            loadObjOnly();
                            return;
                        }
                        const objText = await objResp.text();
                        const mtllibRefs = [...objText.matchAll(/^\s*mtllib\s+(.+?)\s*$/gim)]
                            .map((m) => m[1].trim().replace(/^['"]|['"]$/g, ''))
                            .map((m) => m.split(/[\\/]/).pop() || m)
                            .filter((m) => m.length > 0);

                        if (!parentIno || mtllibRefs.length === 0) {
                            loadObjOnly();
                            return;
                        }

                        const metadataUrl = shareToken
                            ? (shareParentUuid
                                ? `/api/v1/public/shares/${shareToken}/content?uuid=${encodeURIComponent(shareParentUuid)}`
                                : null)
                            : `/api/fs/metadata/${parentIno}/children`;

                        if (!metadataUrl) {
                            loadObjOnly();
                            return;
                        }

                        const childrenResp = await fetch(metadataUrl);
                        if (!childrenResp.ok) {
                            loadObjOnly();
                            return;
                        }

                        const siblings = await childrenResp.json();
                        const mtlEntry = mtllibRefs
                            .map((ref) => siblings.find((s: any) =>
                                s.kind === 'File' &&
                                s.file_uuid &&
                                (s.name === ref || String(s.name).toLowerCase() === ref.toLowerCase())
                            ))
                            .find(Boolean);

                        if (!mtlEntry?.file_uuid) {
                            loadObjOnly();
                            return;
                        }

                        const mtlUrl = resolveUrl(mtlEntry.file_uuid);
                        const { MTLLoader } = await import('three/examples/jsm/loaders/MTLLoader.js');
                        const mtlLoader = new MTLLoader();
                        mtlLoader.load(
                            mtlUrl,
                            (materials) => {
                                materials.preload();
                                loader.setMaterials(materials);
                                loadObjOnly();
                            },
                            undefined,
                            () => {
                                loadObjOnly();
                            }
                        );
                    } catch {
                        loadObjOnly();
                    }
                }).catch(onError);
            } else if (ext === 'fbx') {
                import('three/examples/jsm/loaders/FBXLoader.js').then(({ FBXLoader }) => {
                    const loader = new FBXLoader();
                    loader.load(url, (fbx) => onModelLoaded(fbx, fbx.animations), undefined, onError);
                }).catch(onError);
            } else if (ext === 'stl') {
                import('three/examples/jsm/loaders/STLLoader.js').then(({ STLLoader }) => {
                    const loader = new STLLoader();
                    loader.load(url, (geometry) => {
                        geometry.computeVertexNormals();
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
                    const loader = new TDSLoader();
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
                    const loader = new GLTFLoader();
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
                fetch(url)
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
            if (skeletonHelperRef.current) skeletonHelperRef.current.update();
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
        <div style={{ width: '100%', height: '100%', position: 'relative', minHeight: compact ? '250px' : '400px' }}>
            <div
                ref={containerRef}
                style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: compact ? '8px' : '12px',
                    overflow: 'hidden',
                    cursor: 'grab',
                }}
            />

            {loading && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgba(10, 10, 20, 0.85)',
                    backdropFilter: 'blur(8px)',
                    borderRadius: compact ? '8px' : '12px',
                    gap: '12px',
                }}>
                    <Loader2 size={32} color="#6366f1" style={{ animation: 'spin 1s linear infinite' }} />
                    <span style={{ color: 'rgba(255,255,255,0.6)', fontSize: '13px' }}>{t('preview.specialized.loadingModel')}</span>
                </div>
            )}

            {error && (
                <div style={{
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgba(10, 10, 20, 0.9)',
                    borderRadius: compact ? '8px' : '12px',
                    gap: '8px',
                }}>
                    <Box size={32} color="#ef4444" />
                    <span style={{ color: '#fca5a5', fontSize: '13px', textAlign: 'center', padding: '0 16px' }}>{error}</span>
                </div>
            )}

            {!loading && !error && (
                <>
                    {fallbackThumbnail && (
                        <div style={{
                            position: 'absolute',
                            inset: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '10px',
                            background: 'rgba(10, 10, 20, 0.7)',
                            backdropFilter: 'blur(4px)',
                        }}>
                            <img
                                src={shareToken
                                    ? `/api/v1/public/shares/${shareToken}/thumbnail?uuid=${encodeURIComponent(fileUuid)}`
                                    : (isPhysicalStorage ? '' : `/api/fs/files/${fileUuid}/thumbnail`)}
                                alt={filename}
                                style={{
                                    maxWidth: '92%',
                                    maxHeight: '82%',
                                    objectFit: 'contain',
                                    borderRadius: '8px',
                                    boxShadow: '0 8px 30px rgba(0,0,0,0.45)',
                                }}
                            />
                            <span style={{ color: 'rgba(255,255,255,0.72)', fontSize: '12px' }}>
                                {fallbackMessage}
                            </span>
                        </div>
                    )}

                    <button
                        onClick={handleResetView}
                        title={t('preview.specialized.resetView')}
                        style={{
                            position: 'absolute',
                            top: '12px',
                            right: '12px',
                            background: 'rgba(0,0,0,0.5)',
                            backdropFilter: 'blur(8px)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            borderRadius: '8px',
                            padding: '8px',
                            color: 'rgba(255,255,255,0.7)',
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            fontSize: '11px',
                            transition: 'all 0.2s',
                        }}
                    >
                        <RotateCcw size={14} /> {t('preview.specialized.resetView')}
                    </button>

                    {info && !compact && (
                        <div style={{
                            position: 'absolute',
                            bottom: '12px',
                            left: '12px',
                            background: 'rgba(0,0,0,0.5)',
                            backdropFilter: 'blur(8px)',
                            border: '1px solid rgba(255,255,255,0.08)',
                            borderRadius: '8px',
                            padding: '6px 12px',
                            display: 'flex',
                            gap: '16px',
                            fontSize: '11px',
                            color: 'rgba(255,255,255,0.5)',
                        }}>
                            <span>▲ {info.vertices.toLocaleString()} vertices</span>
                            {info.faces > 0 && <span>◆ {info.faces.toLocaleString()} faces</span>}
                            {info.points > 0 && <span>● {info.points.toLocaleString()} points</span>}
                            {info.lines > 0 && <span>─ {info.lines.toLocaleString()} lines</span>}
                        </div>
                    )}

                    <div style={{
                        position: 'absolute',
                        bottom: '12px',
                        right: '12px',
                        background: 'rgba(0,0,0,0.4)',
                        borderRadius: '6px',
                        padding: '4px 8px',
                        fontSize: '10px',
                        color: 'rgba(255,255,255,0.3)',
                    }}>
                        {t('preview.specialized.dragRotateScrollZoomDot')}
                    </div>
                </>
            )}

            <style>{`
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </div>
    );
};

export default ThreeDPreview;
