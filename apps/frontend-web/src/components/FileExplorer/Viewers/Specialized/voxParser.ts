// MagicaVoxel (.vox) parser: the RIFF-style chunk stream (MAIN / SIZE / XYZI /
// RGBA), several models per file. Pure, so the limits below can be tested.

import { boundedCount } from '../Common/parseLimits';

export interface VoxModel {
    sizeX: number;
    sizeY: number;
    sizeZ: number;
    voxels: Array<{ x: number; y: number; z: number; colorIndex: number }>;
}

export interface VoxFile {
    models: VoxModel[];
    palette: number[]; // RGBA packed
    /** Some voxels were left out because the file holds more than `MAX_VOX_VOXELS`. */
    truncated: boolean;
}

/**
 * Voxels kept over all models of a file. Each one is an object here and 76
 * bytes of instance data on the GPU side; 2 million is already a sculpture
 * far past what the viewer is for.
 */
export const MAX_VOX_VOXELS = 2_000_000;

/**
 * MagicaVoxel's own ceiling for one model's edge (the voxel coordinates are
 * bytes, so nothing past 255 is ever filled). SIZE is a uint32 in the file; the
 * parser keeps it to this so a model's centring and the step to the next model
 * cannot be pushed to 4e9 by one chunk (SE-72).
 */
export const MAX_VOX_SIZE = 256;

/**
 * Models kept in one file. Each XYZI chunk is a model even with no voxels, and
 * a model is an object here and a step along X in the row below, so a file of
 * empty chunks could build millions of them (47f). MagicaVoxel's scene has far
 * fewer; the row stays under 70,000 units, where a float32 still holds a cube.
 */
export const MAX_VOX_MODELS = 256;

/**
 * Divisions of the floor grid. Models can be set side by side without limit
 * (each takes at least its 4-unit gap), so the box they span, and the grid
 * sized from it, followed the file: 20,000 models of 256 made 2.6 million
 * divisions, and three's GridHelper builds its line list in JS arrays
 * (SE-72). The sibling viewers draw a fixed 20-25.
 */
export const MAX_GRID_DIVISIONS = 200;

// Default MagicaVoxel palette (generated the same way the reference
// implementation does when no RGBA chunk is present)
const buildDefaultPalette = (): number[] => {
    const palette: number[] = [0];
    const steps = [255, 204, 153, 102, 51, 0];
    for (const r of steps) for (const g of steps) for (const b of steps) {
        palette.push((r << 24) | (g << 16) | (b << 8) | 255);
    }
    while (palette.length < 256) palette.push(255);
    return palette;
};

export const parseVox = (buffer: ArrayBuffer): VoxFile => {
    const view = new DataView(buffer);
    if (buffer.byteLength < 12) throw new Error('Not a VOX file');
    const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
    if (magic !== 'VOX ') throw new Error('Not a VOX file');

    const models: VoxModel[] = [];
    let palette: number[] | null = null;
    let pendingSize: { x: number; y: number; z: number } | null = null;
    let total = 0;
    let truncated = false;

    const readChunkId = (offset: number) => new TextDecoder().decode(new Uint8Array(buffer, offset, 4));

    let offset = 8; // magic + version
    // A chunk header is 12 bytes; what is left after the last whole chunk is ignored.
    while (offset + 12 <= buffer.byteLength) {
        const id = readChunkId(offset);
        const contentSize = view.getUint32(offset + 4, true);
        const childrenSize = view.getUint32(offset + 8, true);
        const contentStart = offset + 12;

        if (id === 'MAIN') {
            // MAIN's children follow its own content; reading them in this
            // loop (rather than recursing into them) keeps a file of nested
            // MAIN chunks off the call stack (SD-36).
            offset = contentStart + contentSize;
            continue;
        }

        if (id === 'SIZE') {
            pendingSize = {
                x: view.getUint32(contentStart, true),
                y: view.getUint32(contentStart + 4, true),
                z: view.getUint32(contentStart + 8, true),
            };
        } else if (id === 'XYZI') {
            // The count is the file's word. The voxels are 4 bytes each inside
            // this chunk's content: more than that is the next chunk's bytes
            // read again, once per chunk, which grew with the square of the
            // file (SD-36).
            if (models.length >= MAX_VOX_MODELS) {
                truncated = true;
                pendingSize = null;
                offset = contentStart + contentSize + childrenSize;
                continue;
            }
            const stated = view.getUint32(contentStart, true);
            const inChunk = Math.floor((Math.min(contentSize, buffer.byteLength - contentStart) - 4) / 4);
            const count = boundedCount(stated, inChunk, MAX_VOX_VOXELS - total);
            if (count < stated) truncated = true;
            const voxels: VoxModel['voxels'] = [];
            for (let i = 0; i < count; i++) {
                const base = contentStart + 4 + i * 4;
                voxels.push({
                    x: view.getUint8(base),
                    y: view.getUint8(base + 1),
                    z: view.getUint8(base + 2),
                    colorIndex: view.getUint8(base + 3),
                });
            }
            total += count;
            models.push({
                sizeX: Math.min(pendingSize?.x || 0, MAX_VOX_SIZE),
                sizeY: Math.min(pendingSize?.y || 0, MAX_VOX_SIZE),
                sizeZ: Math.min(pendingSize?.z || 0, MAX_VOX_SIZE),
                voxels,
            });
            pendingSize = null;
        } else if (id === 'RGBA') {
            palette = [0];
            for (let i = 0; i < 255; i++) {
                const base = contentStart + i * 4;
                palette.push(
                    (view.getUint8(base) << 24)
                    | (view.getUint8(base + 1) << 16)
                    | (view.getUint8(base + 2) << 8)
                    | view.getUint8(base + 3)
                );
            }
        }

        offset = contentStart + contentSize + childrenSize;
    }

    if (models.length === 0) throw new Error('No voxel models found');
    return { models, palette: palette || buildDefaultPalette(), truncated };
};

/**
 * Where each model sits: models are set side by side along X, each centred on
 * its own SIZE, and the row is centred on the origin: the cubes of a long row
 * sit near 0 instead of far along X, where three's `Box3` and the camera
 * centre lose precision (47f). One model stays where it was. Shared by the viewer and `voxGridFor`, so the grid is sized
 * from the same positions the cubes are drawn at.
 */
export const voxPlacements = (models: VoxModel[]): Array<{ offsetX: number; centerX: number; centerY: number; centerZ: number }> => {
    let offsetX = 0;
    const row = models.map(model => {
        const placed = { offsetX, centerX: model.sizeX / 2, centerY: model.sizeY / 2, centerZ: model.sizeZ / 2 };
        offsetX += model.sizeX + 4;
        return placed;
    });
    // From the first model's centre to the last one's.
    const shift = row.length > 1 ? row[row.length - 1].offsetX / 2 : 0;
    for (const placed of row) placed.offsetX -= shift;
    return row;
};

/**
 * The floor grid for a file, from the box the placed cubes span (the viewer's
 * axes: X along the file's X, Y up from the file's Z, Z from the file's -Y; each
 * cube is 1 across). `divisions` stops at MAX_GRID_DIVISIONS however far the
 * models are set apart.
 */
export const voxGridFor = (file: VoxFile): { maxDim: number; size: number; divisions: number } => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const placements = voxPlacements(file.models);
    file.models.forEach((model, i) => {
        const { offsetX, centerX, centerY, centerZ } = placements[i];
        for (const v of model.voxels) {
            const x = offsetX + v.x - centerX;
            const y = v.z - centerZ;
            const z = -(v.y - centerY);
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
        }
    });
    const maxDim = (maxX >= minX ? Math.max(maxX - minX, maxY - minY, maxZ - minZ) + 1 : 0) || 10;
    const size = Math.ceil(maxDim * 2);
    return { maxDim, size, divisions: Math.min(MAX_GRID_DIVISIONS, Math.max(1, Math.ceil(size / 4))) };
};
