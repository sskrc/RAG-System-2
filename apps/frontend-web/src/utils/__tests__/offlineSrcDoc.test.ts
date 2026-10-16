// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { offlineDocumentPolicy, withOfflinePolicy } from '../offlineSrcDoc';

// security-review-fixes-2026-10-07.md SC-67: a file's document in a frame fetches
// nothing from the network by itself.

const directives = (policy: string) =>
    new Map(policy.split('; ').map((part) => {
        const [name, ...values] = part.split(' ');
        return [name, values] as const;
    }));

describe('offlineDocumentPolicy', () => {
    it('names no network source, and no script unless one is given', () => {
        const policy = directives(offlineDocumentPolicy());
        expect(policy.get('default-src')).toEqual(["'none'"]);
        expect(policy.has('script-src')).toBe(false);
        for (const [name, values] of policy) {
            expect(values.some((value) => /^(https?:|\*|'self')/.test(value)), name).toBe(false);
        }
    });

    it('lets in exactly the one script it is given', () => {
        const policy = directives(offlineDocumentPolicy('https://rag.example/epub-bridge.js'));
        expect(policy.get('script-src')).toEqual(['https://rag.example/epub-bridge.js']);
    });
});

describe('withOfflinePolicy', () => {
    it('puts the policy in the head, ahead of anything the document fetches', () => {
        const html = '<!DOCTYPE html><html><head><link rel="stylesheet" href="https://t.example/a.css"></head><body><img src="https://t.example/x.gif"></body></html>';
        const doc = new DOMParser().parseFromString(withOfflinePolicy(html), 'text/html');
        const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
        expect(meta?.parentElement).toBe(doc.head);
        expect(meta?.getAttribute('content')).toBe(offlineDocumentPolicy());
        for (const fetcher of [doc.querySelector('link'), doc.querySelector('img')]) {
            expect(meta!.compareDocumentPosition(fetcher!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    });
});
