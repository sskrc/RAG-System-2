// @vitest-environment jsdom
import { StrictMode, act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FmPlayer, FmSupersededError, type FmEnvironment } from '../fmPlayer';
import { createPlayerHolder, useFmPlayer, type UseFmPlayer } from '../useFmPlayer';
import { fakePage, type FakePage } from './fakeEnvironment';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

/** The players an environment factory was asked for, and which of them were ended. */
function trackedEnvironments() {
    const pages: FakePage[] = [];
    const create = () => {
        // a song is not answered until the test says so: what these tests look at is the player that holds it
        const page = fakePage({ autoLoad: false });
        pages.push(page);
        return page.env;
    };
    return { create, pages };
}

describe('the holder', () => {
    it('makes no player until someone subscribes, and ends it when the last one goes', () => {
        const { create, pages } = trackedEnvironments();
        const holder = createPlayerHolder(create);
        expect(holder.getPlayer()).toBeNull();
        expect(pages).toHaveLength(0);
        const unsubscribe = holder.subscribe(() => undefined);
        const player = holder.getPlayer();
        expect(player).toBeInstanceOf(FmPlayer);
        expect(pages).toHaveLength(1);
        unsubscribe();
        expect(holder.getPlayer()).toBeNull();
        // ended: a load after the end is refused as superseded and nothing is made
        return expect(player!.load(new Uint8Array([1]))).rejects.toBeInstanceOf(FmSupersededError);
    });

    it('keeps one player for several subscribers, and ends it with the last', () => {
        const { create } = trackedEnvironments();
        const holder = createPlayerHolder(create);
        const first = holder.subscribe(() => undefined);
        const player = holder.getPlayer();
        const second = holder.subscribe(() => undefined);
        expect(holder.getPlayer()).toBe(player);
        first();
        expect(holder.getPlayer()).toBe(player);
        second();
        expect(holder.getPlayer()).toBeNull();
    });

    it('makes a new player for a subscriber that comes after the end, never the ended one', async () => {
        const { create, pages } = trackedEnvironments();
        const holder = createPlayerHolder(create);
        const unsubscribe = holder.subscribe(() => undefined);
        const ended = holder.getPlayer()!;
        unsubscribe();
        const again = holder.subscribe(() => undefined);
        const next = holder.getPlayer()!;
        expect(next).not.toBe(ended);
        expect(pages).toHaveLength(2);
        await expect(ended.load(new Uint8Array([1]))).rejects.toBeInstanceOf(FmSupersededError);
        // the new one works
        const loading = next.load(new Uint8Array([1]));
        pages[1].worker().emit({ type: 'ready', engine: { id: 'pmd', sampleRate: 55467, stateLayout: {} } });
        expect(loading).toBeInstanceOf(Promise);
        again();
        await expect(loading).rejects.toBeInstanceOf(FmSupersededError);
    });

    it('tells a subscriber when the player appears', () => {
        const holder = createPlayerHolder(() => fakePage().env);
        let told = 0;
        const unsubscribe = holder.subscribe(() => { told++; });
        expect(told).toBe(1);
        unsubscribe();
    });
});

describe('useFmPlayer', () => {
    const Probe = ({ create, out }: { create: () => FmEnvironment; out: (value: UseFmPlayer) => void }) => {
        const value = useFmPlayer(create);
        useEffect(() => { out(value); });
        return null;
    };

    const mount = (strict: boolean) => {
        const { create, pages } = trackedEnvironments();
        const seen: UseFmPlayer[] = [];
        const tree = <Probe create={create} out={(value) => seen.push(value)} />;
        act(() => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree));
        return { pages, seen, last: () => seen[seen.length - 1] };
    };

    it('gives the screen a player once it is mounted, and a snapshot of it', () => {
        const { last } = mount(false);
        expect(last().player).toBeInstanceOf(FmPlayer);
        expect(last().snapshot?.status).toBe('idle');
    });

    it('survives StrictMode\'s mount, unmount and mount: the player the screen has is alive, and the first one was ended', async () => {
        const { last, seen } = mount(true);
        const players = [...new Set(seen.map((value) => value.player).filter((player): player is FmPlayer => player !== null))];
        // the one in use is the last; any made before it was ended
        const current = last().player!;
        expect(players[players.length - 1]).toBe(current);
        for (const earlier of players.slice(0, -1)) await expect(earlier.load(new Uint8Array([1]))).rejects.toBeInstanceOf(FmSupersededError);
        const loading = current.load(new Uint8Array([1]));
        // it is not ended: a load on it waits for its Worker, it is not refused at once
        let settled = false;
        loading.catch(() => undefined).finally(() => { settled = true; });
        await Promise.resolve();
        expect(settled).toBe(false);
    });

    it('ends the player when the screen goes, and does not leave a Worker running', async () => {
        const { pages, last } = mount(true);
        const player = last().player!;
        const loading = player.load(new Uint8Array([1]));
        await act(async () => { await Promise.resolve(); });
        const worker = pages.map((page) => page.workers).flat().find((one) => !one.terminated);
        expect(worker).toBeDefined();
        act(() => root.unmount());
        expect(worker!.terminated).toBe(true);
        await expect(loading).rejects.toBeInstanceOf(FmSupersededError);
        root = createRoot(host);
    });

    it('moves the snapshot as the player does', async () => {
        const { pages, last } = mount(false);
        const player = last().player!;
        let loading: Promise<unknown> = Promise.resolve();
        await act(async () => {
            loading = player.load(new Uint8Array([1]));
            await Promise.resolve();
        });
        expect(last().snapshot?.status).toBe('loading');
        await act(async () => {
            pages[0].worker().emit({ type: 'loaded', epoch: player.getSnapshot().epoch, info: { text: [], tones: [], companions: [], core: { chip: 'ymfm', ssg: 'libopna' } }, measure: { result: 'ended', frames: 55467, loopFrame: null } });
            await loading;
        });
        expect(last().snapshot?.status).toBe('ready');
        expect(last().snapshot?.durationSec).toBe(1);
    });
});
