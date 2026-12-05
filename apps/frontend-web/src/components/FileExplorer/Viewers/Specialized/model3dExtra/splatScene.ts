/**
 * Draws a SplatCloud with three.js, in one of two ways.
 *
 *   gaussian  each splat is a quad that a vertex shader stretches into the
 *             ellipse its 3D covariance makes on screen (the EWA projection of
 *             3D Gaussian Splatting); the fragment shader gives it a Gaussian
 *             falloff, and splats are blended far to near. The splat data sits
 *             in a float texture; the instances differ only by an index, which
 *             is re-sorted on the main thread whenever the camera has moved.
 *   points    one coloured point per splat, no sorting: the simple view.
 */
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { SplatCloud } from './splat';

export type SplatMode = 'gaussian' | 'points';

const TEXTURE_WIDTH = 2048;
const TEXELS_PER_SPLAT = 4;
const SORT_BUCKETS = 65536;
/** The view direction may turn this much (cosine) before the splats are sorted again. */
const RESORT_COS = 0.99995;

const VERTEX = /* glsl */ `
uniform highp sampler2D uTex;
uniform float uTexWidth;
uniform vec2 uViewport;
attribute float aIndex;
varying vec4 vColor;
varying vec2 vPos;

vec4 texel(int i) {
  int w = int(uTexWidth);
  return texelFetch(uTex, ivec2(i % w, i / w), 0);
}

void main() {
  int base = int(aIndex + 0.5) * 4;
  vec4 t0 = texel(base);
  vec4 t1 = texel(base + 1);
  vec4 t2 = texel(base + 2);
  vColor = texel(base + 3);

  vec4 viewPos = modelViewMatrix * vec4(t0.xyz, 1.0);
  vec4 clip = projectionMatrix * viewPos;
  float limit = 1.3 * clip.w;
  if (clip.z < -clip.w || abs(clip.x) > limit || abs(clip.y) > limit) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }

  mat3 sigma = mat3(t1.x, t1.y, t1.z, t1.y, t1.w, t2.x, t1.z, t2.x, t2.y);
  mat3 w = mat3(modelViewMatrix);
  mat3 view = w * sigma * transpose(w);

  float tz = -viewPos.z;
  float fx = projectionMatrix[0][0] * uViewport.x * 0.5;
  float fy = projectionMatrix[1][1] * uViewport.y * 0.5;
  vec3 j1 = vec3(fx / tz, 0.0, fx * viewPos.x / (tz * tz));
  vec3 j2 = vec3(0.0, fy / tz, fy * viewPos.y / (tz * tz));
  float a = dot(j1, view * j1) + 0.3;
  float b = dot(j1, view * j2);
  float c = dot(j2, view * j2) + 0.3;

  float mid = 0.5 * (a + c);
  float radius = length(vec2(0.5 * (a - c), b));
  float l1 = mid + radius;
  float l2 = max(mid - radius, 0.1);
  vec2 v = vec2(b, l1 - a);
  vec2 diag = dot(v, v) > 1e-12 ? normalize(v) : vec2(1.0, 0.0);
  vec2 major = min(sqrt(2.0 * l1), 1024.0) * diag;
  vec2 minor = min(sqrt(2.0 * l2), 1024.0) * vec2(diag.y, -diag.x);

  vPos = position.xy;
  vec2 offset = (position.x * major + position.y * minor) * 2.0 / uViewport;
  gl_Position = vec4(clip.xy / clip.w + offset, clip.z / clip.w, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
varying vec4 vColor;
varying vec2 vPos;

void main() {
  float a = -dot(vPos, vPos);
  if (a < -4.0) discard;
  float alpha = exp(a) * vColor.a;
  gl_FragColor = vec4(alpha * vColor.rgb, alpha);
}
`;

export interface SplatScene {
    object: THREE.Object3D;
    /** Puts the camera where the whole cloud is in view. */
    fitCamera(camera: THREE.PerspectiveCamera, controls: OrbitControls): void;
    /** Before each frame: re-sorts when the camera has turned. */
    update(camera: THREE.PerspectiveCamera): void;
    resize(renderer: THREE.WebGLRenderer): void;
}

/** The covariance R S S^T R^T of a splat, as its six distinct entries. */
function covariance(scales: Float32Array, rotations: Float32Array, i: number): number[] {
    const w = rotations[i * 4], x = rotations[i * 4 + 1], y = rotations[i * 4 + 2], z = rotations[i * 4 + 3];
    const r = [
        1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ];
    // M = R diag(s): column k of R scaled by s_k; the covariance is M M^T.
    const m = r.map((v, n) => v * scales[i * 3 + (n % 3)]);
    const dot = (a: number, b: number) => m[a * 3] * m[b * 3] + m[a * 3 + 1] * m[b * 3 + 1] + m[a * 3 + 2] * m[b * 3 + 2];
    return [dot(0, 0), dot(0, 1), dot(0, 2), dot(1, 1), dot(1, 2), dot(2, 2)];
}

function cloudExtent(cloud: SplatCloud): { center: THREE.Vector3; radius: number } {
    const step = Math.max(1, Math.floor(cloud.count / 20000));
    const sample: number[] = [];
    for (let i = 0; i < cloud.count; i += step) sample.push(i);
    const center = new THREE.Vector3();
    for (const i of sample) center.add(new THREE.Vector3(cloud.centers[i * 3], cloud.centers[i * 3 + 1], cloud.centers[i * 3 + 2]));
    center.divideScalar(Math.max(sample.length, 1));
    const distances = sample
        .map((i) => Math.hypot(cloud.centers[i * 3] - center.x, cloud.centers[i * 3 + 1] - center.y, cloud.centers[i * 3 + 2] - center.z))
        .sort((a, b) => a - b);
    // The 90th percentile: a few stray splats far away must not shrink the rest to a dot.
    const radius = distances[Math.floor(distances.length * 0.9)] || 1;
    return { center, radius: Math.max(radius, 1e-3) };
}

export function buildSplatObject(cloud: SplatCloud, mode: SplatMode): SplatScene {
    const extent = cloudExtent(cloud);
    const fitCamera: SplatScene['fitCamera'] = (camera, controls) => {
        const up = cloud.yDown ? -1 : 1;
        // Scenes are shot looking along +z when y points down, along -z otherwise.
        const back = cloud.yDown ? -1 : 1;
        camera.position.copy(extent.center).add(new THREE.Vector3(0, up * 0.25 * extent.radius, back * 2.4 * extent.radius));
        camera.near = extent.radius / 1000;
        camera.far = extent.radius * 200;
        camera.updateProjectionMatrix();
        controls.target.copy(extent.center);
        controls.enableDamping = true;
        controls.update();
    };

    if (mode === 'points') {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(cloud.centers, 3));
        const colors = new Float32Array(cloud.count * 3);
        for (let i = 0; i < cloud.count; i++) {
            colors[i * 3] = cloud.colors[i * 4];
            colors[i * 3 + 1] = cloud.colors[i * 4 + 1];
            colors[i * 3 + 2] = cloud.colors[i * 4 + 2];
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        const points = new THREE.Points(geometry, new THREE.PointsMaterial({ vertexColors: true, size: 2, sizeAttenuation: false }));
        points.frustumCulled = false;
        return { object: points, fitCamera, update: () => undefined, resize: () => undefined };
    }

    const texels = cloud.count * TEXELS_PER_SPLAT;
    const height = Math.ceil(texels / TEXTURE_WIDTH);
    const data = new Float32Array(TEXTURE_WIDTH * height * 4);
    for (let i = 0; i < cloud.count; i++) {
        const at = i * 16;
        data[at] = cloud.centers[i * 3];
        data[at + 1] = cloud.centers[i * 3 + 1];
        data[at + 2] = cloud.centers[i * 3 + 2];
        const cov = covariance(cloud.scales, cloud.rotations, i);
        data.set(cov.slice(0, 4), at + 4);
        data[at + 8] = cov[4];
        data[at + 9] = cov[5];
        data.set(cloud.colors.subarray(i * 4, i * 4 + 4), at + 12);
    }
    const texture = new THREE.DataTexture(data, TEXTURE_WIDTH, height, THREE.RGBAFormat, THREE.FloatType);
    texture.needsUpdate = true;

    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-2, -2, 0, 2, -2, 0, 2, 2, 0, -2, 2, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const order = new Float32Array(cloud.count);
    for (let i = 0; i < cloud.count; i++) order[i] = i;
    const orderAttribute = new THREE.InstancedBufferAttribute(order, 1);
    orderAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aIndex', orderAttribute);
    geometry.instanceCount = cloud.count;

    const material = new THREE.ShaderMaterial({
        uniforms: {
            uTex: { value: texture },
            uTexWidth: { value: TEXTURE_WIDTH },
            uViewport: { value: new THREE.Vector2(1, 1) },
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;

    // Sorting: far to near along the view direction, a counting sort on 16 bits of depth.
    const depth = new Float32Array(cloud.count);
    const bucketOf = new Uint16Array(cloud.count);
    const counts = new Uint32Array(SORT_BUCKETS + 1);
    const lastDirection = new THREE.Vector3(0, 0, 0);
    const direction = new THREE.Vector3();
    const sort = () => {
        const { centers } = cloud;
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < cloud.count; i++) {
            const d = centers[i * 3] * direction.x + centers[i * 3 + 1] * direction.y + centers[i * 3 + 2] * direction.z;
            depth[i] = d;
            if (d < min) min = d;
            if (d > max) max = d;
        }
        const scale = (SORT_BUCKETS - 1) / Math.max(max - min, 1e-9);
        counts.fill(0);
        for (let i = 0; i < cloud.count; i++) {
            const bucket = Math.floor((max - depth[i]) * scale);
            bucketOf[i] = bucket;
            counts[bucket + 1]++;
        }
        for (let b = 1; b <= SORT_BUCKETS; b++) counts[b] += counts[b - 1];
        for (let i = 0; i < cloud.count; i++) order[counts[bucketOf[i]]++] = i;
        orderAttribute.needsUpdate = true;
    };

    return {
        object: mesh,
        fitCamera,
        update: (camera) => {
            camera.getWorldDirection(direction);
            if (direction.dot(lastDirection) > RESORT_COS) return;
            lastDirection.copy(direction);
            sort();
        },
        resize: (renderer) => {
            const size = renderer.getDrawingBufferSize(new THREE.Vector2());
            material.uniforms.uViewport.value.copy(size);
        },
    };
}
