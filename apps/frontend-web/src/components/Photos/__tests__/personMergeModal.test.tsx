// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, values?: object) => `${key}${JSON.stringify(values ?? '')}` }) }));
vi.mock('../FaceThumbnailAvatar', () => ({ default: ({ faceId }: { faceId: number }) => <i data-face={faceId} /> }));

import PersonMergeModal from '../PersonMergeModal';
import type { PhotoPerson } from '../photoTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person = (id: number, display_name: string) => ({ id, display_name, is_unnamed: false, aliases: [], asset_count: id * 10 }) as unknown as PhotoPerson;
const people = [person(1, 'Aoi'), person(2, 'Ren')];
const onMerge = vi.fn(async () => {});
let host: HTMLDivElement;
let root: Root;

const draw = (isOpen = true, listed = people) => act(() => root.render(
    <PersonMergeModal
        isOpen={isOpen} currentPerson={people[0]} people={listed} search="" onSearchChange={() => {}} onClose={() => {}}
        onMerge={onMerge} isFace={false} getAvatarFaceId={(one) => one.id} busyTargetId={null}
    />,
));
const press = (name: string) => act(async () => {
    [...document.querySelectorAll('button')].find((button) => button.textContent!.includes(name))!.click();
});

beforeEach(() => {
    onMerge.mockClear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    draw();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('combining two people (feature-gaps-2026-12-28.md 28)', () => {
    it('asks with both faces, names and counts before it does', async () => {
        await press('Ren');
        expect(onMerge).not.toHaveBeenCalled();
        expect([...document.querySelectorAll('[data-face]')].map((face) => face.getAttribute('data-face'))).toEqual(['1', '2']);
        expect(document.body.textContent).toContain('"count":10');
        expect(document.body.textContent).toContain('"count":20');
        expect(document.body.textContent).toContain('"from":"Aoi","into":"Ren"');
        expect(document.activeElement!.textContent).toContain('mergeBack');
        await press('mergeRun');
        expect(onMerge).toHaveBeenCalledExactlyOnceWith(people[1]);
    });

    it('goes back to the choice, on the button, when opened again and when the person is gone', async () => {
        const choosing = () => document.querySelector('input') !== null;
        await press('Ren');
        expect(choosing()).toBe(false);
        await press('mergeBack');
        expect(choosing()).toBe(true);
        await press('Ren');
        draw(false);
        draw(true);
        expect(choosing()).toBe(true);
        await press('Ren');
        draw(true, [people[0]]);
        expect(choosing()).toBe(true);
        expect(onMerge).not.toHaveBeenCalled();
    });
});
