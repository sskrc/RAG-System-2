// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Inode } from '../../../../types';
import { backendBytes } from '../../../../__tests__/backendSource';

const reads = vi.hoisted(() => {
    let released = false;
    const held: Array<() => void> = [];
    return {
        urls: [] as string[],
        bytes: new Map<string, Uint8Array>(),
        /** A read of `/files/slow…` waits until this. */
        hold: (url: string) => (released || !url.startsWith('/files/slow') ? Promise.resolve() : new Promise<void>((resolve) => held.push(resolve))),
        release: () => {
            released = true;
            held.splice(0).forEach((resolve) => resolve());
        },
    };
});
vi.mock('../../../../lib/rangeBuffer', () => ({
    readRange: async (url: string) => {
        reads.urls.push(url);
        await reads.hold(url);
        const bytes = reads.bytes.get(url);
        if (!bytes) throw new Error('no such file');
        return { bytes, offset: 0, totalBytes: bytes.length, ended: true };
    },
}));

import { FileIcon } from '../../Components/FileIcon';
import { forgetWebmSounds } from '../webmSound';
import { ShareContext } from '../../Viewers/Common/ShareContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = (name: string) => backendBytes(`core/tests/fixtures/webm/${name}`);

const file = (name: string, uuid: string): Inode => ({
    id: 1, parent_id: 0, name, kind: 'File', size: 1, content_version: 1, mtime: '', file_uuid: uuid,
    acl: [] as unknown as Inode['acl'], owner_uid: 0, owner_gid: 0, mode: 0o644, content_url: `/files/${uuid}`,
});

const draw = async (inode: Inode) => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<FileIcon file={inode} />));
    // The read and the answer it brings.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return { host, unmount: () => act(() => root.unmount()) };
};

const iconOf = (host: HTMLElement) => host.querySelector('svg')?.getAttribute('class') ?? '';

/** The icon an mp3 shows: what a WebM of sound alone shows too. */
const mp3Icon = async () => {
    const mp3 = await draw(file('song.mp3', 'm'));
    const icon = iconOf(mp3.host);
    mp3.unmount();
    return icon;
};

afterEach(() => {
    forgetWebmSounds();
    reads.urls.length = 0;
    reads.bytes.clear();
});

// webm-audio-only-2026-12-15.md: the listing has only the name, which says video; the head says sound.
describe('a .webm in the listing', () => {
    it('shows the sound icon when its head is sound alone, and the video icon when it has a picture', async () => {
        reads.bytes.set('/files/a', fixture('opus-only.webm'));
        reads.bytes.set('/files/v', fixture('vp9-opus.webm'));
        const sound = await draw(file('song.webm', 'a'));
        expect(iconOf(sound.host)).toBe(await mp3Icon());
        const video = await draw(file('clip.webm', 'v'));
        expect(iconOf(video.host)).not.toBe(await mp3Icon());
        sound.unmount();
        video.unmount();
    });

    it('is read once for the same content, and not at all for another name', async () => {
        reads.bytes.set('/files/a', fixture('opus-only.webm'));
        const first = await draw(file('song.webm', 'a'));
        const again = await draw(file('song.webm', 'a'));
        expect(iconOf(again.host)).toBe(await mp3Icon());
        expect(reads.urls).toEqual(['/files/a']);
        first.unmount();
        again.unmount();
    });

    it('stays the video its name says when the head cannot be read', async () => {
        const unread = await draw(file('gone.webm', 'x'));
        expect(iconOf(unread.host)).not.toBe(await mp3Icon());
        unread.unmount();
    });
});

describe('the reads of the listing', () => {
    it('reads a file whose read failed again when it is drawn again', async () => {
        const gone = await draw(file('gone.webm', 'x'));
        expect(reads.urls).toEqual(['/files/x']);
        gone.unmount();
        const back = await draw(file('gone.webm', 'x'));
        expect(reads.urls).toEqual(['/files/x', '/files/x']);
        back.unmount();
    });

    it('does not read a file whose row went before its turn', async () => {
        // Three at a time: three slow reads fill the turns, and a fourth row waits.
        const drawn = [];
        for (const n of [1, 2, 3]) drawn.push(await draw(file(`slow${n}.webm`, `slow${n}`)));
        const waiting = await draw(file('later.webm', 'later'));
        waiting.unmount();
        await act(async () => {
            reads.release();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(reads.urls).toEqual(['/files/slow1', '/files/slow2', '/files/slow3']);
        drawn.forEach((row) => row.unmount());
    });

    it('reads a file of a share through the share, not the owner\'s route', async () => {
        const host = document.createElement('div');
        const root = createRoot(host);
        const shared = { ...file('song.webm', 'u1'), content_url: null };
        await act(async () => root.render(
            <ShareContext.Provider value={{ shareToken: 'tok123' }}><FileIcon file={shared} /></ShareContext.Provider>,
        ));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(reads.urls).toHaveLength(1);
        expect(reads.urls[0]).toContain('tok123');
        expect(reads.urls[0]).toContain('u1');
        act(() => root.unmount());
    });
});
