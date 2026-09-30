import { describe, expect, it } from 'vitest';
import { parseGCode } from '../parseGCode';

/** A square perimeter at the current height, extruding in absolute E from `e`. */
const perimeter = (e: number) => [
    `G1 X0 Y0 F3000`,
    `G1 X10 Y0 E${e + 1}`,
    `G1 X10 Y10 E${e + 2}`,
    `G1 X0 Y10 E${e + 3}`,
    `G1 X0 Y0 E${e + 4}`,
].join('\n');

/** Retract, hop, travel, drop, prime - what Cura / PrusaSlicer write before every travel. */
const hopTravel = (z: number, hop: number, e: number) => [
    `G1 E${e - 0.8}`,
    `G1 Z${z + hop}`,
    `G0 X5 Y5`,
    `G1 Z${z}`,
    `G1 E${e}`,
].join('\n');

describe('parseGCode layers (PA-191)', () => {
    it('keeps Z-hop travels inside their layer', () => {
        const lines = ['G90', 'M82', 'G92 E0'];
        let e = 0;
        for (let layer = 0; layer < 5; layer += 1) {
            const z = 0.2 * (layer + 1);
            lines.push(`G1 Z${z.toFixed(2)}`);
            for (let hop = 0; hop < 30; hop += 1) {
                lines.push(perimeter(e));
                e += 4;
                lines.push(hopTravel(Number(z.toFixed(2)), 0.4, e));
            }
        }
        const parsed = parseGCode(lines.join('\n'));
        expect(parsed.layersFrom).toBe('extrusion-z');
        expect(parsed.layers).toHaveLength(5);
        expect(parsed.layers.map(l => l.z)).toEqual([0.2, 0.4, 0.6, 0.8, 1]);
        // 5 layers x 30 perimeters x 4 segments, two vertices each.
        expect(parsed.extrusion.length / 3).toBe(5 * 30 * 4 * 2);
        expect(parsed.layers[4].extrusionEnd).toBe(5 * 30 * 4 * 2);
    });

    it('uses the slicer layer comments when present (vase mode)', () => {
        const lines = [';FLAVOR:Marlin', ';LAYER_COUNT:3', 'G92 E0', 'G1 X0 Y0 Z0.2 E1 ; purge'];
        let e = 1;
        let z = 0.2;
        for (let layer = 0; layer < 3; layer += 1) {
            lines.push(`;LAYER:${layer}`);
            for (let step = 0; step < 100; step += 1) {
                z += 0.002;
                e += 0.05;
                lines.push(`G1 X${(step % 2) * 10} Y${step % 3} Z${z.toFixed(4)} E${e.toFixed(4)}`);
            }
        }
        const parsed = parseGCode(lines.join('\n'));
        expect(parsed.layersFrom).toBe('comments');
        // The purge line before ;LAYER:0 joins the first layer.
        expect(parsed.layers).toHaveLength(3);
        expect(parsed.layers[0].extrusionEnd).toBe((1 + 100) * 2);
        expect(parsed.layers[2].extrusionEnd).toBe((1 + 300) * 2);
    });

    it('recognises the PrusaSlicer and Simplify3D markers', () => {
        const prusa = [';LAYER_CHANGE', ';Z:0.2', perimeter(0), ';LAYER_CHANGE', ';Z:0.4', 'G1 Z0.4', perimeter(4)].join('\n');
        expect(parseGCode(prusa).layers).toHaveLength(2);
        const s3d = ['; layer 1, Z = 0.2', perimeter(0), '; layer 2, Z = 0.4', 'G1 Z0.4', perimeter(4)].join('\n');
        expect(parseGCode(s3d).layers).toHaveLength(2);
        // Cura's header comment is not a layer marker.
        expect(parseGCode([';LAYER_COUNT:2', perimeter(0)].join('\n')).layersFrom).toBe('extrusion-z');
    });

    it('stays at the real layer count for a large hop-heavy print, quickly', () => {
        // The shape from the audit: 200 layers x 30 hopped retractions (~330k lines).
        const lines: string[] = ['M83'];
        for (let layer = 0; layer < 200; layer += 1) {
            const z = ((layer + 1) * 0.2).toFixed(2);
            lines.push(`G1 Z${z}`);
            for (let hop = 0; hop < 30; hop += 1) {
                lines.push('G1 X0 Y0', 'G1 X10 Y0 E0.5', 'G1 X10 Y10 E0.5', 'G1 X0 Y10 E0.5', 'G1 X0 Y0 E0.5');
                lines.push('G1 E-0.8', `G1 Z${(Number(z) + 0.4).toFixed(2)}`, 'G0 X5 Y5', `G1 Z${z}`, 'G1 E0.8');
            }
        }
        const t0 = performance.now();
        const parsed = parseGCode(lines.join('\n'));
        expect(parsed.layers).toHaveLength(200);
        expect(performance.now() - t0).toBeLessThan(5000);
    });

    it('ignores unparsable numbers instead of poisoning the geometry', () => {
        const parsed = parseGCode(['G1 X- Y0 E1', 'G1 X10 Y0 E2'].join('\n'));
        expect(Array.from(parsed.extrusion).every(Number.isFinite)).toBe(true);
        expect(parsed.layers).toHaveLength(1);
    });
});
