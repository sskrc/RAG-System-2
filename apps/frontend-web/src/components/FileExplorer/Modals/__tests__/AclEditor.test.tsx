// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AclEditor from '../AclEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
    useTranslation: () => ({ t: (key: string) => key }),
}));

const put = vi.fn();
vi.mock('../../../../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../../lib/api')>()),
    apiClient: { put: (...args: unknown[]) => put(...args) },
}));

let host: HTMLDivElement;
let root: Root;
const onSave = vi.fn();

const render = async (entries: Record<string, string[]> = {}) => {
    await act(async () => {
        root.render(
            <AclEditor
                fileId={7}
                initialAcl={{ entries, inherit: false, inherit_owner: false }}
                ownerUid={1000}
                ownerGid={1000}
                isDir={false}
                isAdmin={false}
                onClose={() => {}}
                onSave={onSave}
            />,
        );
    });
};
const nameInput = () => document.body.querySelector<HTMLInputElement>('input[aria-label="acl.newUser"]')!;
const type = async (value: string) => {
    await act(async () => {
        const input = nameInput();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const pressEnter = async () => {
    await act(async () => {
        nameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
};
const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.includes(label))!;
const save = async () => {
    await act(async () => {
        button('acl.saveChanges').click();
    });
};
const sentEntries = () => (put.mock.calls[0][1] as { entries: Record<string, string[]> }).entries;
const listedUsers = () => [...document.body.querySelectorAll('span')]
    .map(span => span.textContent)
    .filter(text => text === 'alice' || text === 'bob' || text === 'acl.uid');

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    put.mockReset().mockResolvedValue({ data: {} });
    onSave.mockReset();
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('AclEditor', () => {
    it('has no Add button: a typed user is saved with the permissions picked on its row', async () => {
        await render();
        expect(button('acl.add')).toBeUndefined();

        await type('alice');
        await act(async () => {
            document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click(); // Write
        });
        await save();

        expect(sentEntries()).toEqual({ alice: ['Read', 'Write'] });
        expect(onSave).toHaveBeenCalled();
    });

    it('Enter on an empty name adds nothing', async () => {
        await render();
        await pressEnter();
        await type('   ');
        await pressEnter();
        await save();

        expect(sentEntries()).toEqual({});
    });

    it('Enter moves the typed user into the list and clears the row for the next one', async () => {
        await render();
        await type('alice');
        await pressEnter();

        expect(nameInput().value).toBe('');
        expect(listedUsers()).toEqual(['alice']);

        await type('bob');
        await save();
        expect(sentEntries()).toEqual({ alice: ['Read'], bob: ['Read'] });
    });

    it('a name already in the list is flagged on its row and blocks Save', async () => {
        await render({ alice: ['Read'] });
        await type('alice');

        expect(nameInput().getAttribute('aria-invalid')).toBe('true');
        expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('acl.errors.uidExists');
        expect(button('acl.saveChanges').disabled).toBe(true);
        await pressEnter();
        expect(listedUsers()).toEqual(['alice']);
    });
});
