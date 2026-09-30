import { describe, expect, it } from 'vitest';
import { parseCubeHeader } from '../cubeHeader';

describe('parseCubeHeader (PA-276)', () => {
    it('reads the counts of a Gaussian cube, as magnitudes', () => {
        const cube = [
            ' CPMD CUBE FILE.',
            ' OUTER LOOP: X, MIDDLE LOOP: Y, INNER LOOP: Z',
            '   -3    0.000000    0.000000    0.000000',
            '   40    0.283459    0.000000    0.000000',
            '   40    0.000000    0.283459    0.000000',
            '  -40    0.000000    0.000000    0.283459',
            '    8    0.000000    5.570575    5.570575    5.570575',
        ].join('\n');
        expect(parseCubeHeader(cube)).toEqual({
            title: 'CPMD CUBE FILE.', comment: 'OUTER LOOP: X, MIDDLE LOOP: Y, INNER LOOP: Z',
            natoms: 3, nx: 40, ny: 40, nz: 40,
        });
    });

    it('refuses what is not one (a 3D LUT is also .cube)', () => {
        const lut = ['TITLE "Film"', 'LUT_3D_SIZE 33', 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1', '0 0 0', '0.1 0 0'].join('\n');
        expect(parseCubeHeader(lut)).toBeNull();
        expect(parseCubeHeader('too\nshort')).toBeNull();
    });
});
