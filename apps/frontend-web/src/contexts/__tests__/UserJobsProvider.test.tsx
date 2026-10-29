// @vitest-environment jsdom
import { act, useContext, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserJobsContext, type UserJobsContextType } from '../UserJobsContext';
import { UserJobsProvider } from '../UserJobsProvider';
import type { UserJob } from '../../services/UserJobService';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));

const startJob = vi.fn<(request: unknown) => Promise<UserJob>>();
vi.mock('../../services/UserJobService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../services/UserJobService')>()),
    startJob: (request: unknown) => startJob(request),
}));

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
    const seen: { current?: UserJobsContextType } = {};
    const Probe = () => {
        const context = useContext(UserJobsContext);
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
});
