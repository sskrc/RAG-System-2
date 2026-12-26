// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../../../types';
import SeparationModal from '../SeparationModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));

const start = vi.fn();
vi.mock('../../../../contexts/UserJobsContext', () => ({ useUserJobActions: () => ({ start }) }));

const capabilities = { conversion: null, upscale: null, separation: { extensions: ['mp3', 'mp4'], formats: ['flac', 'wav', 'mp3'], max_minutes: 30 } };
const models = [
    { id: 'two-stems', label: 'Two stems', stems: ['vocals', 'instrumental'] },
    { id: 'four-stems', stems: ['vocals', 'drums', 'bass', 'other'] },
];
let getModels = vi.fn<() => Promise<unknown>>();
vi.mock('../../../../services/UserJobService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../services/UserJobService')>()),
    useJobCapabilities: () => ({ capabilities, failed: false }),
    getSeparationModels: () => getModels(),
}));

const file = (name: string) => ({ id: 1, name, file_uuid: 'u1', size: 10 } as unknown as Inode);

let host: HTMLDivElement;
let root: Root;

const render = async (target: Inode | null) => {
    await act(async () => {
        root.render(<SeparationModal isOpen onClose={() => {}} file={target} />);
    });
};
const press = async (element: Element | null | undefined) => {
    await act(async () => {
        (element as HTMLElement).click();
    });
};
const buttons = () => [...document.body.querySelectorAll('button')];

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    start.mockReset().mockResolvedValue(undefined);
    getModels = vi.fn().mockResolvedValue(models);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('SeparationModal', () => {
    it('lists the models with the stems each makes, and starts a separation of the picked one in the picked format', async () => {
        await render(file('song.mp3'));
        expect(document.body.textContent).toContain('Two stems');
        expect(document.body.textContent).toContain('separation.stems');
        await press(buttons().find((button) => button.textContent?.includes('four-stems')));
        await press(buttons().find((button) => button.textContent === 'MP3'));
        await press(buttons().find((button) => button.textContent?.includes('separation.buttons.start')));
        expect(start).toHaveBeenCalledWith({ kind: 'separation', source_uuid: 'u1', model_id: 'four-stems', format: 'mp3', save_to_storage: true });
    });

    it('starts with the first model and flac when nothing is picked', async () => {
        await render(file('clip.mp4'));
        await press(buttons().find((button) => button.textContent?.includes('separation.buttons.start')));
        expect(start).toHaveBeenCalledWith({ kind: 'separation', source_uuid: 'u1', model_id: 'two-stems', format: 'flac', save_to_storage: true });
    });

    it('says why it cannot start: a file that is not a recording, models that could not be read, none to use; and a refusal of the server stays in the dialog', async () => {
        await render(file('notes.txt'));
        expect(document.body.textContent).toContain('separation.errors.unsupported');
        expect(buttons().find((button) => button.textContent?.includes('separation.buttons.start'))?.disabled).toBe(true);

        await render(null);
        expect(document.body.textContent).toContain('separation.errors.noFile');

        await act(async () => root.unmount());
        root = createRoot(host);
        getModels = vi.fn().mockRejectedValue(new Error('down'));
        await render(file('a.mp3'));
        await act(async () => {});
        expect(document.body.textContent).toContain('separation.errors.modelsFailed');

        await act(async () => root.unmount());
        root = createRoot(host);
        getModels = vi.fn().mockResolvedValue([]);
        await render(file('a.mp3'));
        await act(async () => {});
        expect(document.body.textContent).toContain('separation.errors.noModels');

        await act(async () => root.unmount());
        root = createRoot(host);
        getModels = vi.fn().mockResolvedValue(models);
        start.mockRejectedValue(new Error('The recording is longer than 30 minutes'));
        await render(file('long.mp3'));
        await press(buttons().find((button) => button.textContent?.includes('separation.buttons.start')));
        expect(document.body.querySelector('[role=alert]')?.textContent).toContain('longer than 30 minutes');
    });
});
