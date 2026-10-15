import { describe, expect, it } from 'vitest';
import {
    parseSubjectTarget,
    photoSubjectPath,
    previewAssetIdFromLocation,
    sameSubject,
    searchWithSubject,
    subjectFromLocation,
    subjectFromSearch,
    subjectTarget,
    subjectUrl,
} from '../photoRoute';
import type { PhotoUiHistoryEntry } from '../photoUiHistory';

const entry = (kind: 'preview' | 'person', target: string, extra: Partial<PhotoUiHistoryEntry> = {}): PhotoUiHistoryEntry => ({
    kind,
    id: `${kind}-1`,
    target,
    pathname: '/photos',
    ...extra,
});

describe('subject targets', () => {
    it('round-trips a person and a cluster', () => {
        expect(subjectTarget({ kind: 'person', id: 12 })).toBe('person:12');
        expect(parseSubjectTarget('cluster:7')).toEqual({ kind: 'cluster', id: 7 });
    });

    it('refuses anything else', () => {
        for (const bad of ['', 'person', 'person:0', 'person:-3', 'person:1.5', 'album:3', 'person:x', null, undefined]) {
            expect(parseSubjectTarget(bad)).toBeNull();
        }
    });

    it('compares by kind and id', () => {
        expect(sameSubject({ kind: 'person', id: 1 }, { kind: 'person', id: 1 })).toBe(true);
        expect(sameSubject({ kind: 'person', id: 1 }, { kind: 'cluster', id: 1 })).toBe(false);
        expect(sameSubject(null, null)).toBe(true);
        expect(sameSubject({ kind: 'person', id: 1 }, null)).toBe(false);
    });
});

describe('the query', () => {
    it('reads the person before the cluster', () => {
        expect(subjectFromSearch('?person=4&cluster=9')).toEqual({ kind: 'person', id: 4 });
        expect(subjectFromSearch('?cluster=9')).toEqual({ kind: 'cluster', id: 9 });
        expect(subjectFromSearch('?person=abc')).toBeNull();
        expect(subjectFromSearch('')).toBeNull();
    });

    it('writes one of the two and keeps the rest', () => {
        expect(searchWithSubject('?album=3&person=4', { kind: 'cluster', id: 9 })).toBe('?album=3&cluster=9');
        expect(searchWithSubject('?person=4', null)).toBe('');
    });

    it('opens a subject without the photo that was open', () => {
        const url = subjectUrl('http://x/photos?photo=55&tab=1', { kind: 'person', id: 4 }, false);
        expect(url.search).toBe('?tab=1&person=4');
    });

    it('keeps a shared gallery URL as it is, apart from the photo', () => {
        const url = subjectUrl('http://x/share/abc?photo=55', { kind: 'person', id: 4 }, true);
        expect(url.search).toBe('');
        expect(url.pathname).toBe('/share/abc');
    });

    it('links to a subject from outside the photos tab', () => {
        expect(photoSubjectPath({ kind: 'cluster', id: 3 })).toBe('/photos?cluster=3');
    });
});

describe('where an entry is', () => {
    it('takes the owner gallery subject and photo from the query', () => {
        const preview = entry('preview', '55');
        expect(subjectFromLocation(preview, '?person=4&photo=55', false)).toEqual({ kind: 'person', id: 4 });
        expect(previewAssetIdFromLocation(preview, '?person=4&photo=55', false)).toBe(55);
        expect(previewAssetIdFromLocation(null, '?person=4', false)).toBeNull();
    });

    it('takes a shared gallery subject from the person entry', () => {
        expect(subjectFromLocation(entry('person', 'cluster:7'), '', true)).toEqual({ kind: 'cluster', id: 7 });
        expect(subjectFromLocation(null, '?person=4', true)).toBeNull();
    });

    it('keeps the person under a photo opened over them in a shared gallery', () => {
        const preview = entry('preview', '55', { subject: 'person:4' });
        expect(subjectFromLocation(preview, '', true)).toEqual({ kind: 'person', id: 4 });
        expect(previewAssetIdFromLocation(preview, '', true)).toBe(55);
        expect(subjectFromLocation(entry('preview', '55'), '', true)).toBeNull();
    });

    it('ignores a broken shared marker', () => {
        expect(previewAssetIdFromLocation(entry('preview', 'abc'), '', true)).toBeNull();
        expect(previewAssetIdFromLocation(entry('person', 'person:4'), '', true)).toBeNull();
    });
});
