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

const onClose = vi.fn();
const render = async (entries: Record<string, string[]> = {}, isDir = false) => {
    await act(async () => {
        root.render(
            <AclEditor
                fileId={7}
                initialAcl={{ entries, inherit: false, inherit_owner: false }}
                ownerUid={1000}
                ownerGid={1000}
                isDir={isDir}
                isAdmin={false}
                onClose={onClose}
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
    onClose.mockReset();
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

    it('stays open to say how many items below were skipped, and closes as a save does', async () => {
        put.mockResolvedValue({ data: { status: 'updated', skipped: 2 } });
        await render({ alice: ['Read'] }, true);
        await save();

        expect(onSave).not.toHaveBeenCalled();
        expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('acl.skippedBelow');
        await act(async () => [...document.body.querySelectorAll('button')].find(b => b.textContent === 'common.close')!.click());
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('says that what is inside keeps a right taken away from the folder alone', async () => {
        const hint = () => document.body.textContent?.includes('acl.existingKeepRights');
        await render({ alice: ['Read'] }, true);
        expect(hint()).toBe(false);
        await act(async () => document.body.querySelector<HTMLButtonElement>('button[title="acl.removeUser"]')!.click());
        expect(hint()).toBe(true);
        await act(async () => document.body.querySelector<HTMLInputElement>('#recursive-acl')!.click());
        expect(hint()).toBe(false);
    });

    it('says nothing of the kind on a file', async () => {
        await render({ alice: ['Read'] });
        await act(async () => document.body.querySelector<HTMLButtonElement>('button[title="acl.removeUser"]')!.click());
        expect(document.body.textContent).not.toContain('acl.existingKeepRights');
    });
});
