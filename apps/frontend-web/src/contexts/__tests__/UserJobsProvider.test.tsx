// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUserJobs, type UserJobActions, type TrackedJob } from '../UserJobsContext';
import { UserJobsProvider } from '../UserJobsProvider';
import type { UserJob } from '../../services/UserJobService';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));

const startJob = vi.fn<(request: unknown) => Promise<UserJob>>();
const listJobs = vi.fn<() => Promise<UserJob[]>>();
vi.mock('../../services/UserJobService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../services/UserJobService')>()),
    startJob: (request: unknown) => startJob(request),
    listJobs: () => listJobs(),
}));

/** The user's news, as the test tells it (live-sync-tail-2026-12-15.md T3). */
const news = vi.hoisted(() => ({ listeners: [] as Array<{ onItem: (item: { type: string }) => void; onResync: () => void }> }));
vi.mock('../../lib/userNews', () => ({
    watchUserNews: (listener: { onItem: (item: { type: string }) => void; onResync: () => void }) => {
        news.listeners.push(listener);
        return () => {
            news.listeners = news.listeners.filter((one) => one !== listener);
        };
    },
}));
const tellJobBegan = () => news.listeners.forEach((listener) => listener.onItem({ type: 'jobs' }));
const settle = async () => {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
};

/** The streams the provider opened; the test speaks for the server. */
class FakeEventSource {
    static opened: FakeEventSource[] = [];
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    onopen: (() => void) | null = null;
    closed = false;
    constructor(public url: string) {
        FakeEventSource.opened.push(this);
    }
    close() {
        this.closed = true;
    }
    send(data: unknown) {
        this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
    }
}

const job = (id: string, patch: Partial<UserJob> = {}): UserJob => ({
    id,
    kind: 'conversion',
    state: 'pending',
    error: null,
    progress: 0,
    stage: 'queued',
    created_at: 0,
    source_name: 'a.mov',
    outputs: [{ name: 'a.mp4', uuid: null, ready: false }],
    save_to_storage: false,
    warnings: [],
    ...patch,
});

const mount = () => {
    const seen: { current?: UserJobActions & { jobs: TrackedJob[] } } = {};
    const Probe = () => {
        const context = useUserJobs();
        useEffect(() => {
            seen.current = context;
        });
        return null;
    };
    const root = createRoot(document.createElement('div'));
    act(() => root.render(<UserJobsProvider><Probe /></UserJobsProvider>));
    return { seen, unmount: () => act(() => root.unmount()) };
};

const stream = () => FakeEventSource.opened.filter((source) => !source.closed).at(-1)!;

beforeEach(() => {
    FakeEventSource.opened = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    startJob.mockReset();
    listJobs.mockReset();
    listJobs.mockResolvedValue([]);
    news.listeners = [];
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('UserJobsProvider', () => {
    it('follows a started job on one stream, and closes it when nothing is active', async () => {
        const { seen, unmount } = mount();
        expect(FakeEventSource.opened).toHaveLength(0);
        startJob.mockResolvedValue(job('j1'));
        await act(async () => {
            await seen.current!.start({ kind: 'conversion', source_uuid: 'u', target_format: 'mp4', save_to_storage: true });
        });
        expect(stream().url).toContain('jobs/events');
        act(() => stream().send({ snapshot: [job('j1', { state: 'running', progress: 10 })] }));
        expect(seen.current!.jobs[0]).toMatchObject({ id: 'j1', state: 'running', progress: 10 });
        act(() => stream().send({ job: job('j1', { state: 'running', progress: 60 }) }));
        expect(seen.current!.jobs[0].progress).toBe(60);
        const source = stream();
        act(() => source.send({ job: job('j1', { state: 'completed', progress: 100, save_to_storage: true, outputs: [{ name: 'a.mp4', uuid: 'o', ready: true }] }) }));
        expect(seen.current!.jobs[0].state).toBe('completed');
        expect(source.closed).toBe(true);
        unmount();
    });

    it('marks a followed job the server no longer names as gone (PA-245)', async () => {
        const { seen, unmount } = mount();
        startJob.mockResolvedValue(job('j1'));
        await act(async () => {
            await seen.current!.start({ kind: 'conversion', source_uuid: 'u', target_format: 'mp4', save_to_storage: true });
        });
        act(() => stream().send({ snapshot: [] }));
        expect(seen.current!.jobs[0]).toMatchObject({ state: 'failed', error: 'jobs.jobGone' });
        unmount();
    });

    it('keeps the news of a job that came before its start answered', async () => {
        const { seen, unmount } = mount();
        // Another job keeps the stream open.
        act(() => seen.current!.track({ id: 'other', kind: 'upscale' }));
        let answer!: (value: UserJob) => void;
        startJob.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
        let started!: Promise<UserJob>;
        act(() => { started = seen.current!.start({ kind: 'conversion', source_uuid: 'u', target_format: 'mp4', save_to_storage: true }); });
        act(() => stream().send({ job: job('j2', { state: 'failed', error: 'codec' }) }));
        await act(async () => {
            answer(job('j2'));
            await started;
        });
        expect(seen.current!.jobs.find((item) => item.id === 'j2')).toMatchObject({ state: 'failed', error: 'codec' });
        unmount();
    });

    it('downloads a finished download-only job once, and not one opened again', async () => {
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const { seen, unmount } = mount();
        act(() => {
            seen.current!.track({ id: 'mine', kind: 'conversion', save_to_storage: false });
            seen.current!.track({ id: 'restored', kind: 'conversion', save_to_storage: false }, { downloaded: true });
        });
        act(() => stream().send({ snapshot: [job('mine', { state: 'completed' }), job('restored', { state: 'completed' })] }));
        act(() => seen.current!.clearSucceeded());
        expect(click).toHaveBeenCalledTimes(1);
        // A job of several files downloads each of them, once.
        const stems = [{ name: 'a (vocals).wav', uuid: null, ready: true }, { name: 'a (instrumental).wav', uuid: null, ready: true }];
        act(() => seen.current!.track({ id: 'stems', kind: 'separation', save_to_storage: false }));
        act(() => stream().send({ snapshot: [job('stems', { kind: 'separation', state: 'completed', outputs: stems })] }));
        expect(click).toHaveBeenCalledTimes(3);
        click.mockRestore();
        unmount();
    });
    describe('a job begun on another screen (live-sync-tail-2026-12-15.md T3)', () => {
        it('is followed from the news, with no stream of its own, shown but never downloaded here', async () => {
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
            const { seen, unmount } = mount();
            await settle();
            expect(seen.current!.jobs).toHaveLength(0);
            listJobs.mockResolvedValue([job('elsewhere', { state: 'running', progress: 5 })]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs).toEqual([expect.objectContaining({ id: 'elsewhere', adopted: true, downloaded: true })]);
            // A browser holds few connections to one server: another screen's job opens none here.
            expect(FakeEventSource.opened).toHaveLength(0);
            listJobs.mockResolvedValue([job('elsewhere', { state: 'running', progress: 50 })]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs[0].progress).toBe(50);
            listJobs.mockResolvedValue([job('elsewhere', { state: 'completed', progress: 100 })]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs[0].state).toBe('completed');
            expect(click).not.toHaveBeenCalled();
            click.mockRestore();
            unmount();
        });

        it('stays through the tidying when its files wait to be downloaded, until the user clears it (feature-gaps-2026-12-28.md)', async () => {
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
            // The page was reloaded while its jobs ran: both are taken in from the list.
            listJobs.mockResolvedValue([job('files', { state: 'running' }), job('saved', { state: 'running', save_to_storage: true })]);
            const { seen, unmount } = mount();
            await settle();
            listJobs.mockResolvedValue([job('files', { state: 'completed' }), job('saved', { state: 'completed', save_to_storage: true })]);
            act(() => tellJobBegan());
            await settle();
            act(() => seen.current!.clearSucceeded());
            expect(seen.current!.jobs.map((item) => item.id)).toEqual(['files']);
            expect(click).not.toHaveBeenCalled();
            act(() => seen.current!.clearCompleted());
            expect(seen.current!.jobs).toHaveLength(0);
            click.mockRestore();
            unmount();
        });

        it('is gone when the list no longer names it', async () => {
            listJobs.mockResolvedValue([job('elsewhere', { state: 'running' })]);
            const { seen, unmount } = mount();
            await settle();
            listJobs.mockResolvedValue([]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs[0]).toMatchObject({ state: 'failed', error: 'jobs.jobGone' });
            unmount();
        });

        it('takes in the running ones when the page opens and when the news comes back, never the finished', async () => {
            listJobs.mockResolvedValue([job('running', { state: 'running' }), job('done', { state: 'completed' })]);
            const { seen, unmount } = mount();
            await settle();
            expect(seen.current!.jobs.map((item) => item.id)).toEqual(['running']);
            listJobs.mockResolvedValue([job('running', { state: 'running' }), job('later', { state: 'pending' })]);
            act(() => news.listeners.forEach((listener) => listener.onResync()));
            await settle();
            expect(seen.current!.jobs.map((item) => item.id)).toEqual(['running', 'later']);
            unmount();
        });

        it('belongs to this page when it started it, whichever word came first', async () => {
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
            const { seen, unmount } = mount();
            await settle();
            // The news first: the job is taken in as another screen's, then the start's answer makes it this page's.
            let answer!: (value: UserJob) => void;
            startJob.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
            let started!: Promise<UserJob>;
            act(() => { started = seen.current!.start({ kind: 'conversion', source_uuid: 'u', target_format: 'mp4', save_to_storage: false }); });
            listJobs.mockResolvedValue([job('first-news', { state: 'running' })]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs[0]).toMatchObject({ id: 'first-news', adopted: true });
            await act(async () => {
                answer(job('first-news'));
                await started;
            });
            expect(seen.current!.jobs).toHaveLength(1);
            expect(seen.current!.jobs[0]).toMatchObject({ id: 'first-news', adopted: false, state: 'running' });
            expect(seen.current!.jobs[0].downloaded).toBeUndefined();
            // The answer first: the news finds it followed already.
            startJob.mockResolvedValue(job('first-answer'));
            await act(async () => {
                await seen.current!.start({ kind: 'conversion', source_uuid: 'u', target_format: 'mp4', save_to_storage: false });
            });
            listJobs.mockResolvedValue([job('first-news', { state: 'running' }), job('first-answer', { state: 'running' })]);
            act(() => tellJobBegan());
            await settle();
            expect(seen.current!.jobs.map((item) => [item.id, Boolean(item.adopted)])).toEqual([['first-news', false], ['first-answer', false]]);
            // Both download here, once each.
            act(() => stream().send({ snapshot: [job('first-news', { state: 'completed' }), job('first-answer', { state: 'completed' })] }));
            expect(click).toHaveBeenCalledTimes(2);
            click.mockRestore();
            unmount();
        });
    });
});
