// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import Hls from 'hls.js';
import { withLocalOnlyLoader } from '../hlsManifest';

// security-review-2026-10-10.md SD-79: built on hls.js's own loader, the guard
// refuses a request to another origin before any XMLHttpRequest is made.

const ORIGIN = window.location.origin;

describe('withLocalOnlyLoader on hls.js\'s own loader', () => {
    const opened: string[] = [];

    afterEach(() => {
        vi.restoreAllMocks();
        opened.length = 0;
    });

    const run = (url: string) => {
        vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation((_method: string, target: string | URL) => {
            opened.push(String(target));
        });
        vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => undefined);
        const Guarded = withLocalOnlyLoader(Hls.DefaultConfig.loader, ORIGIN);
        const loader = new Guarded(Hls.DefaultConfig);
        const errors: Array<{ code: number; text: string }> = [];
        loader.load(
            { url, responseType: 'text' } as never,
            { loadPolicy: Hls.DefaultConfig.fragLoadPolicy.default } as never,
            { onSuccess: () => undefined, onError: (error: { code: number; text: string }) => errors.push(error), onTimeout: () => undefined } as never,
        );
        loader.destroy();
        return errors;
    };

    it('does not make a request to another host', () => {
        const errors = run('https://t.example/key');
        expect(opened).toEqual([]);
        expect(errors).toHaveLength(1);
        expect(errors[0].text).toContain('blocked');
    });

    it('passes a request to this origin on to the real loader', () => {
        const errors = run(`${ORIGIN}/api/fs/files/x/relative?path=seg.ts`);
        expect(opened).toEqual([`${ORIGIN}/api/fs/files/x/relative?path=seg.ts`]);
        expect(errors).toEqual([]);
    });
});
