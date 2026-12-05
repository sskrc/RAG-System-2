import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// architecture-review-element-size-2026-10-31.md: a viewer that only needs the
// size of its own element reads it through useElementSize / useElementWidth.
// A viewer that builds its own ResizeObserver has to be named here with the
// reason, so a new one is a choice and not a copy of the last file.
const viewers = fileURLToPath(new URL('../../', import.meta.url));

const OWN_OBSERVER: Record<string, string> = {
    'Common/threeHost.ts': 'resizes the WebGL renderer with the element',
    'Common/useCanvasViewport.ts': 'hands the size to the canvas view (world coordinates)',
    'Common/useElementWidth.ts': 'the shared hooks themselves',
    'Specialized/DicomPreview.tsx': 'refits the cornerstone viewport on a frame',
    'Specialized/NiftiPreview.tsx': 'redraws the canvas on resize',
    'Specialized/VcdPreview.tsx': 'resizes and redraws the canvas, with its gestures',
    'Specialized/GeoMapPreview.tsx': 'measures through a callback ref and falls back to window resize',
    'Specialized/EdfPreview.tsx': 'the host mounts and unmounts with the tab, so the observer follows the tab',
    'Specialized/RhythmChartPreview.tsx': 'the host mounts and unmounts with the tab and the chart, so the observer follows them',
    'Specialized/SequencePreview.tsx': 'measures the width of a character together with the size',
    'Audio/VocaloidPreview.tsx': 'redraws the canvases on resize',
    'Audio/AudioAnalysisPlayer.tsx': 'lays the analysis out for the new width',
    'Video/VideoPlayer.tsx': 'measures the controls bar and rounds the height',
};

const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return name === '__tests__' ? [] : walk(path);
        return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

describe('measuring an element in a viewer', () => {
    const files = walk(viewers).map((path) => [relative(viewers, path), readFileSync(path, 'utf8')] as const);

    it('builds a ResizeObserver only where the size is not all that is done with it', () => {
        const owners = files.filter(([, text]) => /new ResizeObserver\(/.test(text)).map(([path]) => path).sort();
        expect(owners).toEqual(Object.keys(OWN_OBSERVER).sort());
    });

    it('does not define a size hook of its own', () => {
        const own = files
            .filter(([path, text]) => path !== 'Common/useElementWidth.ts' && /function useElement(Box|Height|Width|Size)\b/.test(text))
            .map(([path]) => path);
        expect(own).toEqual([]);
    });
});
