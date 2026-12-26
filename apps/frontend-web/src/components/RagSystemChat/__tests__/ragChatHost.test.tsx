import { useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatHostJobListContext, type ChatHost } from '../../../chat/chatHost';
import type { ChatJob } from '../../../chat/types/chatJobs.generated';
import type { UserJob } from '../../../services/UserJobService';
import en from '../../../locales/en/translation.json';
import ja from '../../../locales/ja/translation.json';

/**
 * RAG-System's pieces as the chat's host gets them (`useRagChatHost`): each
 * is the app's own piece behind the chat's door, and what crosses the door is
 * named the chat's way (ai-assets-s2-rn12-2026-11-13.md). The app's pieces are
 * stood in for here, so what is held is the wiring between the two.
 */

const user = { uid: 1000, is_admin: true };
const job: UserJob = {
    id: 'j1', kind: 'upscale', state: 'completed', error: null, progress: 100, stage: null, created_at: 1,
    source_name: 'a.png', outputs: [{ name: 'a_x4.png', uuid: 'u-out', ready: true }], save_to_storage: true, warnings: [],
};
const track = vi.fn();
const navigate = vi.fn();
const picker = vi.fn<(props: Record<string, unknown>) => null>(() => null);
const overlay = vi.fn<(props: Record<string, unknown>) => null>(() => null);
const thumbnail = vi.fn<(props: Record<string, unknown>) => null>(() => null);

vi.mock('../../UserContext', () => ({ useUser: () => ({ user }) }));
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => ({ config: { ai_chat_full_access_enabled: false } }) }));
vi.mock('../../../contexts/UserJobsContext', () => ({ useUserJobs: () => ({ jobs: [job] }), useUserJobActions: () => ({ track }) }));
vi.mock('../../../router', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../../router')>()), navigate: (to: string) => navigate(to) }));
vi.mock('../../common/PathPickerModal', () => ({ default: (props: Record<string, unknown>) => picker(props) }));
vi.mock('../../FileExplorer/LazyPreviewOverlay', () => ({ default: (props: Record<string, unknown>) => overlay(props) }));
vi.mock('../../FileExplorer/Components/Thumbnail', () => ({ Thumbnail: (props: Record<string, unknown>) => thumbnail(props) }));
vi.mock('../PresentedThumbnailSync', () => ({ default: () => null }));
vi.mock('../RagBackLayer', () => ({ default: () => null }));

const { useRagChatHost, RAG_CHAT_WORDS } = await import('../useRagChatHost');
const { default: RagJobList } = await import('../RagJobList');

/** Hands the host out of the render (the harness's `out` prop). */
const Probe = ({ out }: { out: (host: ChatHost) => void }) => {
    out(useRagChatHost());
    return null;
};

/** The host as a component under the app's contexts gets it. */
const hostOf = (): ChatHost => {
    const seen: ChatHost[] = [];
    renderToStaticMarkup(<Probe out={(host) => seen.push(host)} />);
    if (seen.length === 0) throw new Error('no host');
    return seen[0];
};

beforeEach(() => {
    for (const mock of [track, navigate, picker, overlay, thumbnail]) mock.mockClear();
});

describe('RAG-System as the chat host', () => {
    it('names the signed-in user by the uid, and says what the settings allow', () => {
        const host = hostOf();
        expect(host.user).toEqual({ id: '1000', isAdmin: true });
        expect(host.fullAccessEnabled).toBe(false);
        expect(host.simulationPage).toBe('/simulation-host.html');
    });

    it('speaks of a folder and the explorer in the app\'s own words, in both languages', () => {
        expect(hostOf().words).toBe(RAG_CHAT_WORDS);
        expect(RAG_CHAT_WORDS).toEqual({ ja: ja.chatHost, en: en.chatHost });
        for (const words of [ja.chatHost, en.chatHost]) {
            expect(Object.keys(words).sort()).toEqual([
                'pickPlace', 'placesByPath', 'placesChip', 'placesChipCount', 'placesChipHint', 'placesChipHintSome', 'placesExplain',
                'placesFullWarning', 'placesList', 'placesPick', 'placesPickTitle', 'placesTitle', 'placesType', 'save', 'saveTitle',
                'schedulesAccessChoicePlaces', 'schedulesAccessExplain', 'schedulesAccessListPlaces', 'schedulesDescription', 'showInApp',
            ]);
            // The chat puts the file's name, the count and the chosen places in itself.
            expect(words.save).toContain('{{name}}');
            expect(words.saveTitle).toContain('{{name}}');
            expect(words.placesChipCount).toContain('{{count}}');
            expect(words.placesChipHintSome).toContain('{{places}}');
            expect(words.schedulesAccessListPlaces).toContain('{{places}}');
        }
    });

    it('hands the app\'s jobs over in the chat\'s shape, and takes a job the chat started back in the app\'s', () => {
        const { jobs } = hostOf();
        const lists: Array<readonly ChatJob[]> = [];
        const ListProbe = ({ out }: { out: (list: readonly ChatJob[]) => void }) => {
            out(useContext(ChatHostJobListContext));
            return null;
        };
        renderToStaticMarkup(<RagJobList><ListProbe out={(list) => lists.push(list)} /></RagJobList>);
        expect(lists).toEqual([[{
            id: 'j1', kind: 'upscale', state: 'completed', error: null, progress: 100, stage: null, created_at: 1,
            source_name: 'a.png', outputs: [{ name: 'a_x4.png', id: 'u-out', ready: true }], save_to_app: true, warnings: [],
        }]]);
        jobs?.track({ id: 'j2', kind: 'conversion', save_to_app: false, outputs: [{ name: 'b.mp4', id: 'u2', ready: false }] }, { downloaded: true });
        expect(track).toHaveBeenCalledWith({ id: 'j2', kind: 'conversion', save_to_storage: false, outputs: [{ name: 'b.mp4', uuid: 'u2', ready: false }] }, { downloaded: true });
    });

    it('shows a file in the explorer by its uuid, a folder as a folder, and nothing without one', () => {
        const { showInApp } = hostOf();
        showInApp?.({ id: '7', name: 'a.png', kind: 'image', uuid: 'u-file' });
        showInApp?.({ id: '8', name: 'reports', kind: 'folder', uuid: 'u-dir' });
        showInApp?.({ id: '9', name: 'nameless', kind: 'image' });
        expect(navigate.mock.calls.map(([to]) => new URL(to as string, 'http://app').search)).toEqual(['?file=u-file', '?dir=u-dir']);
    });

    it('answers the chat\'s picker with the path the folder picker chose', () => {
        const { PlacePicker } = hostOf();
        if (!PlacePicker) throw new Error('no picker');
        const onPick = vi.fn();
        const onClose = vi.fn();
        renderToStaticMarkup(<PlacePicker isOpen pick="folder" title="t" submitLabel="s" onClose={onClose} onPick={onPick} />);
        const props = picker.mock.calls[0][0] as { isOpen: boolean; pick: string; onClose: () => void; onPick: (picked: { ino: number; path: string }) => void };
        expect([props.isOpen, props.pick, props.onClose]).toEqual([true, 'folder', onClose]);
        props.onPick({ ino: 42, path: '/docs/reports' });
        expect(onPick).toHaveBeenCalledWith({ place: '/docs/reports' });
    });

    it('opens the explorer\'s viewer on the row\'s uuid, not on the chat\'s id of it', () => {
        const { FilePreview } = hostOf();
        if (!FilePreview) throw new Error('no viewer');
        const onClose = vi.fn();
        renderToStaticMarkup(<FilePreview file={{ id: '7', name: 'a.png', kind: 'image', uuid: 'u-file' }} onClose={onClose} hasPrev={false} hasNext />);
        expect(overlay).toHaveBeenCalledTimes(1);
        expect(overlay.mock.calls[0][0]).toMatchObject({ fileUuid: 'u-file', filename: 'a.png', onClose, hasPrev: false, hasNext: true });
        expect(overlay.mock.calls[0][0]).not.toHaveProperty('file');
    });

    // The viewer reads a missing uuid as the root folder (`fileUuid || 'root'`).
    it('draws no viewer for a row that names no file of the explorer\'s', () => {
        const { FilePreview } = hostOf();
        if (!FilePreview) throw new Error('no viewer');
        for (const file of [{ id: '7', name: 'a.png' }, { id: '7', name: 'a.png', uuid: '  ' }, { id: '7', name: 'a.png', uuid: 7 }]) {
            expect(renderToStaticMarkup(<FilePreview file={file} onClose={() => undefined} hasPrev={false} hasNext={false} />)).toBe('');
        }
        expect(overlay).not.toHaveBeenCalled();
    });

    it('draws a file\'s picture with the explorer\'s thumbnail of the inode the row names', () => {
        const { FileThumbnail } = hostOf();
        if (!FileThumbnail) throw new Error('no thumbnail');
        renderToStaticMarkup(<FileThumbnail file={{ id: '7', name: 'a.png', kind: 'image', uuid: 'u-file', content_version: 3 }} size={96} />);
        expect(thumbnail.mock.calls[0][0]).toMatchObject({ size: 96, file: { id: 7, file_uuid: 'u-file', content_version: 3, name: 'a.png', kind: 'File' } });
    });
});
