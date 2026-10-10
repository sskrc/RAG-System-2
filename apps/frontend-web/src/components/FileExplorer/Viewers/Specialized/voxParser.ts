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
                sizeX: pendingSize?.x || 0,
                sizeY: pendingSize?.y || 0,
                sizeZ: pendingSize?.z || 0,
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
