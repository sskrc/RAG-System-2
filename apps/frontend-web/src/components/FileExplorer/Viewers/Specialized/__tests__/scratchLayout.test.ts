import { describe, expect, it } from 'vitest';
import { EDITOR_LAYOUT_HEIGHT, editorScale } from '../scratchLayout';

describe('editorScale', () => {
    it('leaves an editor that fits at its own size', () => {
        expect(editorScale({ width: 1440, height: 900 }, 1024)).toBe(1);
    });

    it('shrinks to the width on a phone held upright (small stage)', () => {
        expect(editorScale({ width: 388, height: 734 }, 856)).toBeCloseTo(388 / 856);
    });

    it('shrinks to the height on a phone on its side', () => {
        // 682 wide would allow 0.8, but 251px of height holds only 0.52 of the editor's 480.
        expect(editorScale({ width: 682, height: 251 }, 856)).toBeCloseTo(251 / EDITOR_LAYOUT_HEIGHT);
    });

    it('answers 1 before the box is measured', () => {
        expect(editorScale({ width: 0, height: 0 }, 1024)).toBe(1);
    });
});
