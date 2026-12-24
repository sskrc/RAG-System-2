// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => {
    const t = (key: string) => key;
    return { useTranslation: () => ({ t }) };
});
const listPeople = vi.fn();
const listFaceClusters = vi.fn();
vi.mock('../photoPeopleApi', () => ({
    listPeople: (...args: unknown[]) => listPeople(...args),
    listFaceClusters: (...args: unknown[]) => listFaceClusters(...args),
}));
vi.mock('../photoEvents', () => ({ usePhotoEvents: () => {} }));

import { usePhotoPeople } from '../utils/usePhotoPeople';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let seen: ReturnType<typeof usePhotoPeople>;
const onError = vi.fn();
const Probe = ({ report }: { report: (value: ReturnType<typeof usePhotoPeople>) => void }) => {
    report(usePhotoPeople(undefined, {} as never, onError));
    return null;
};
const open = () => act(async () => root.render(<Probe report={(value) => { seen = value; }} />));

beforeEach(() => {
    [listPeople, listFaceClusters, onError].forEach((mock) => mock.mockReset());
    root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('the people view reads', () => {
    it('shows the people and the faces that came when a later page of faces fails', async () => {
        listPeople.mockResolvedValue([{ id: 1 }]);
        listFaceClusters
            .mockResolvedValueOnce({ clusters: [{ id: 10 }], next_offset: 1, has_more: true })
            .mockRejectedValueOnce(new Error('offline'));
        await open();
        expect(seen.people).toEqual([{ id: 1 }]);
        expect(seen.clusters).toEqual([{ id: 10 }]);
        expect(seen.loaded).toBe(true);
        expect(onError).toHaveBeenCalledTimes(1);
    });

    it('drops an older reading that answers after a newer one', async () => {
        listFaceClusters.mockResolvedValue({ clusters: [], next_offset: 0, has_more: false });
        let answerOld: (people: unknown) => void = () => {};
        listPeople.mockReturnValueOnce(new Promise((resolve) => { answerOld = resolve; })).mockResolvedValueOnce([{ id: 'joined' }]);
        await open();
        await act(() => seen.reload());
        await act(async () => answerOld([{ id: 'a' }, { id: 'b' }]));
        expect(seen.people).toEqual([{ id: 'joined' }]);
    });
});
