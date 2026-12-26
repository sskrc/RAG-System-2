// @vitest-environment jsdom
import { act, StrictMode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFileLoad, type FileLoad } from '../useFileLoad';
import { useReadSignal } from '../useReadSignal';

// project-review-fixes-2026-12-26.md: a viewer's reads end with the viewer or with the file it shows.

type Load = (signal: AbortSignal) => Promise<string>;

/** A read that settles when told to, whatever its signal says. */
const pending = () => {
    let settle!: { resolve: (value: string) => void; reject: (error: unknown) => void };
    const signals: AbortSignal[] = [];
    const promise = new Promise<string>((resolve, reject) => { settle = { resolve, reject }; });
    const load: Load = (signal) => { signals.push(signal); return promise; };
    return { load, signals, ...settle };
};

let root: Root;
beforeEach(() => { root = createRoot(document.createElement('div')); });
afterEach(async () => { await act(async () => root.unmount()); });

describe('useFileLoad', () => {
    let seen: FileLoad<string>[] = [];
    const Reader = ({ load }: { load: Load }) => {
        const state = useFileLoad(load);
        useEffect(() => { seen.push(state); });
        return null;
    };
    const last = () => seen[seen.length - 1];
    const show = (load: Load) => act(async () => root.render(<Reader load={load} />));
    beforeEach(() => { seen = []; });

    it('gives the result, the same object from render to render', async () => {
        const read = pending();
        await show(read.load);
        expect(last()).toEqual({ status: 'loading' });
        await act(async () => read.resolve('a'));
        const ready = last();
        expect(ready).toEqual({ status: 'ready', value: 'a' });
        await show(read.load);
        expect(last()).toBe(ready);
        expect(read.signals).toHaveLength(1);
        expect(read.signals[0].aborted).toBe(false);
    });

    it('stops the read of the file before and ignores what it still answers', async () => {
        const a = pending();
        const b = pending();
        await show(a.load);
        await show(b.load);
        expect(a.signals[0].aborted).toBe(true);
        await act(async () => b.resolve('b'));
        await act(async () => a.resolve('a'));
        expect(last()).toEqual({ status: 'ready', value: 'b' });
    });

    it('does not carry an error over to the next file', async () => {
        const a = pending();
        const b = pending();
        await show(a.load);
        await act(async () => a.reject(new Error('broken')));
        expect(last().status).toBe('error');
        await show(b.load);
        expect(last()).toEqual({ status: 'loading' });
        await act(async () => b.resolve('b'));
        expect(last()).toEqual({ status: 'ready', value: 'b' });
    });

    it('stops the read when the viewer closes', async () => {
        const read = pending();
        await show(read.load);
        await act(async () => root.render(null));
        expect(read.signals[0].aborted).toBe(true);
    });
});

describe('useReadSignal', () => {
    const inEffects: AbortSignal[] = [];
    let signalOf: () => AbortSignal;
    const Child = ({ file, signal }: { file: string; signal: () => AbortSignal }) => {
        useEffect(() => { inEffects.push(signal()); }, [file, signal]);
        return null;
    };
    const Viewer = ({ file }: { file: string }) => {
        const signal = useReadSignal(file);
        useEffect(() => { signalOf = signal; }, [signal]);
        return <Child file={file} signal={signal} />;
    };

    it('gives one live signal per file, also to the effects of children', async () => {
        await act(async () => root.render(<StrictMode><Viewer file="a" /></StrictMode>));
        const a = signalOf();
        expect(a.aborted).toBe(false);
        await act(async () => root.render(<StrictMode><Viewer file="b" /></StrictMode>));
        expect(a.aborted).toBe(true);
        expect(signalOf().aborted).toBe(false);
        expect(inEffects[inEffects.length - 1]).toBe(signalOf());
        await act(async () => root.render(null));
        expect(signalOf().aborted).toBe(true);
    });
});
