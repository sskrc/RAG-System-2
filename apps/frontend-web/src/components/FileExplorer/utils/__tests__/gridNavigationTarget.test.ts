import { describe, expect, it } from 'vitest';
import type { Inode } from '../../../../types';
import { gridNavigationTarget } from '../fileNavigator';

// 10 tiles, 4 a row: rows [0..3], [4..7], [8, 9].
const files = Array.from({ length: 10 }, (_, index) => ({ id: index + 100, name: `f${index}`, parent_id: 1, kind: 'File' }) as Inode);
const move = (from: number | null, key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight', columns = 4) =>
    files.indexOf(gridNavigationTarget(files, columns, key, from === null ? null : files[from]) as Inode);

describe('gridNavigationTarget', () => {
    it('steps one across rows with Left and Right, and stops at the ends', () => {
        expect(move(3, 'ArrowRight')).toBe(4);
        expect(move(4, 'ArrowLeft')).toBe(3);
        expect(move(0, 'ArrowLeft')).toBe(0);
        expect(move(9, 'ArrowRight')).toBe(9);
    });

    it('moves a row with Up and Down, and stays on the first and last rows', () => {
        expect(move(5, 'ArrowUp')).toBe(1);
        expect(move(1, 'ArrowDown')).toBe(5);
        expect(move(2, 'ArrowUp')).toBe(2);
        expect(move(9, 'ArrowDown')).toBe(9);
    });

    it('lands on the last tile going down into a shorter last row', () => {
        expect(move(7, 'ArrowDown')).toBe(9);
        expect(move(5, 'ArrowDown')).toBe(9);
    });

    it('starts at an end with nothing under the cursor, and steps one with no columns read', () => {
        expect(move(null, 'ArrowDown')).toBe(0);
        expect(move(null, 'ArrowUp')).toBe(9);
        expect(move(5, 'ArrowDown', 0)).toBe(6);
    });
});
