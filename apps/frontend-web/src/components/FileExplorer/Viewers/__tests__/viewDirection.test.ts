import { describe, expect, it } from 'vitest';
import { cameraFor, viewDirection } from '../Common/viewDirection';

describe('the way a 3D viewer is asked to look', () => {
    it('is a unit direction for each view it knows, and none for another', () => {
        for (const view of ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso', ' TOP ']) {
            const direction = viewDirection(view);
            expect(direction, view).not.toBeNull();
            expect(Math.hypot(...direction!)).toBeCloseTo(1, 9);
        }
        expect(viewDirection(undefined)).toBeNull();
        expect(viewDirection('sideways')).toBeNull();
    });

    it('keeps the viewer\'s distance and turns the camera round the target', () => {
        const front = cameraFor('front', [0, 1, 0], [3, 2, 3])!;
        const distance = Math.hypot(3, 1, 3);
        expect(front[0]).toBeCloseTo(0, 9);
        expect(front[1]).toBeCloseTo(1, 9);
        expect(front[2]).toBeCloseTo(distance, 9);
        const top = cameraFor('top', [0, 0, 0], [0, 0, 5])!;
        expect(top[1]).toBeCloseTo(5, 3);
        expect(cameraFor('nowhere', [0, 0, 0], [1, 1, 1])).toBeNull();
    });
});
