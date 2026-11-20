import { describe, expect, it } from 'vitest';
import type { Capabilities, RowInfo } from '../types/capabilities.generated';
import { capabilityGuide, type GuideSection } from '../capabilityGuide';
import { resources } from '../locales';

// chat-product-split-2026-11-07.md G1: "What it can do" is the server's answer
// (`/v1/capabilities`) and what the app says of its own tools. The tests read
// the chat's real words, so a sentence that is missing shows as a raw key.

type Language = 'ja' | 'en';

const translate = (language: Language) => (key: string, vars: Record<string, unknown> = {}): string => {
    let node: unknown = resources[language];
    for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== 'string') return key;
    return node.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name]));
};

const row = (fields: Partial<RowInfo> & Pick<RowInfo, 'name'>): RowInfo => ({
    id: `main/${fields.name}`, connection: 'main', label: fields.name, kind: 'row', state: 'up', external: false, ...fields,
});

const answer = (fields: Partial<Capabilities> = {}): Capabilities => ({
    server: { name: 'ai-chat', version: '0.5.2' },
    token: { rate_per_minute: 60, concurrency: 2, concurrency_per_user: 1, files_bytes: 0, files_bytes_per_user: 0, files_ttl_seconds: 60, max_file_bytes: 1, skip_confirmation: false },
    connections: [],
    rows: [],
    services: [],
    tools: { providers: {}, off: [], names: [] },
    mcp_servers: [],
    ...fields,
});

const guide = (capabilities: Capabilities | null, tools = {}, language: Language = 'en'): GuideSection[] => (
    capabilityGuide({ capabilities, tools, language, t: translate(language) })
);
const ids = (sections: GuideSection[]) => sections.map((section) => section.id);
const withTools = (...names: string[]) => answer({ tools: { providers: {}, off: [], names } });

describe('the tools of the guide', () => {
    it('tells of the built-in tools the server named, each by the chat\'s name and sentence, in the server\'s order', () => {
        const sections = guide(withTools('web_search', 'media_transcript'));
        expect(ids(sections)).toEqual(['tool:web_search', 'tool:media_transcript', 'attachments']);
        expect(sections[0]).toMatchObject({ title: 'Web search', body: expect.stringContaining('public web') });
        expect(sections[1]).toMatchObject({ title: 'Transcribe' });
        expect(guide(withTools('web_search'), {}, 'ja')[0].title).toBe('ウェブ検索');
    });

    it('does not tell of a tool the server did not name', () => {
        const told = ids(guide(withTools('web_search')));
        expect(told).not.toContain('tool:run_code');
        expect(told).not.toContain('tool:generate_image');
        expect(ids(guide(withTools()))).toEqual(['attachments']);
    });

    it('does not tell of internal/agentic workflow tools (tool_search, todo_write, ask_user, task)', () => {
        expect(ids(guide(withTools('tool_search', 'todo_write', 'ask_user', 'task', 'web_search')))).toEqual(['tool:web_search', 'attachments']);
    });

    it('groups related built-in tools into one section each in first-seen order', () => {
        const sections = guide(withTools(
            'browser_navigate',
            'browser_click',
            'browser_screenshot',
            'yt_dlp_search',
            'yt_dlp_download',
            'create_simulation',
            'update_simulation',
            'generate_music',
            'cover_music',
        ), {}, 'ja');
        expect(ids(sections)).toEqual(['group:browser', 'group:yt_dlp', 'group:simulation', 'group:music', 'attachments']);
        expect(sections[0]).toMatchObject({ title: 'ブラウザツール' });
        expect(sections[1]).toMatchObject({ title: '動画サイトの検索・取得' });
        expect(sections[2]).toMatchObject({ title: 'シミュレーション' });
        expect(sections[3]).toMatchObject({ title: '音楽生成' });
    });

    it('names a tool of an MCP server by its name alone, with no sentence of the chat\'s', () => {
        const [section] = guide(withTools('mail_send'));
        expect(section).toEqual({ id: 'tool:mail_send', title: 'mail_send', body: undefined });
    });

    it('tells of the app\'s own tools by the app\'s words in the screen\'s language, after the server\'s', () => {
        const tools = {
            notes_save: { class: 'edit_text', labels: { ja: 'メモを保存', en: 'Save a note' }, descriptions: { ja: 'メモを保存します。', en: 'Saves a note.' } },
            notes_list: { class: 'read' },
        } as const;
        const english = guide(withTools('web_search'), tools, 'en');
        expect(ids(english)).toEqual(['tool:web_search', 'app-tool:notes_save', 'app-tool:notes_list', 'attachments']);
        expect(english[1]).toMatchObject({ title: 'Save a note', body: 'Saves a note.' });
        // No words of the app's: the name the model calls it by, and no sentence.
        expect(english[2]).toMatchObject({ title: 'notes_list', body: undefined });
        expect(guide(withTools(), tools, 'ja')[0]).toMatchObject({ title: 'メモを保存', body: 'メモを保存します。' });
    });

    it('collapses app tools sharing a guideGroup into one section', () => {
        const fileGroup = {
            id: 'files',
            labels: { ja: 'ファイルの操作', en: 'File operations' },
            descriptions: { ja: 'ファイルの検索や編集ができます。', en: 'Search and edit files.' },
        };
        const tools = {
            read_file: { class: 'read', guideGroup: fileGroup },
            write_file: { class: 'edit_text', guideGroup: fileGroup },
            notes_list: { class: 'read' },
        } as const;
        const ja = guide(withTools(), tools, 'ja');
        expect(ids(ja)).toEqual(['app-group:files', 'app-tool:notes_list', 'attachments']);
        expect(ja[0]).toMatchObject({ title: 'ファイルの操作', body: 'ファイルの検索や編集ができます。' });
        expect(guide(withTools(), tools, 'en')[0]).toMatchObject({ title: 'File operations', body: 'Search and edit files.' });
    });
});

describe('what is not working', () => {
    it('says the server, a connection and a service that are down or not heard of, and nothing of one that is up or not set up here', () => {
        const sections = guide(answer({
            router: { state: 'down' },
            connections: [
                { name: 'main', kind: 'ai_router', state: 'down' },
                { name: 'hosted', kind: 'openai', state: 'refused' },
                { name: 'other', kind: 'anthropic', state: 'up' },
            ],
            services: [
                { kind: 'whisper', state: 'up' },
                { kind: 'image-gen', state: 'down' },
                { kind: 'music', state: 'unknown' },
                { kind: 'upscale', state: 'unavailable' },
            ],
        }));
        expect(sections[0]).toEqual({
            id: 'unavailable',
            title: 'Not available now',
            notice: true,
            items: [
                'The server that does the AI work: not answering',
                'Connection "hosted": refused the connection',
                'Image generation: not answering',
                'Music generation: not checked yet',
            ],
        });
    });

    it('has no such section when everything answers', () => {
        const up = answer({ router: { state: 'up' }, connections: [{ name: 'main', kind: 'ai_router', state: 'up' }], services: [{ kind: 'search', state: 'up' }] });
        expect(ids(guide(up))).toEqual(['attachments']);
    });

    it('names the connection to the router itself when the answer has no router of its own', () => {
        const [section] = guide(answer({ connections: [{ name: 'main', kind: 'ai_router', state: 'unknown' }] }));
        expect(section.items).toEqual(['Connection "main": not checked yet']);
    });
});

describe('the models of the guide', () => {
    it('does not list available models in the guide', () => {
        const sections = guide(answer({
            rows: [
                row({ name: 'gemma', label: 'Gemma', images: true, thinking: 'toggle', context_length: 8192 }),
                row({ name: 'small', label: 'Small', tools: false, state: 'down' }),
            ],
        }));
        expect(ids(sections)).not.toContain('models');
        expect(ids(sections)).toEqual(['attachments']);
    });
});

describe('when the server cannot say', () => {
    it('is the generic sentence, the app\'s tools and the attachments, and tells of no built-in tool', () => {
        const tools = { notes_save: { class: 'edit_text', labels: { en: 'Save a note' } } } as const;
        const sections = guide(null, tools);
        expect(ids(sections)).toEqual(['generic', 'app-tool:notes_save', 'attachments']);
        expect(sections[0]).toMatchObject({ title: 'Features', body: 'What this chat can do depends on the app it is connected to.' });
        expect(guide(null, {}, 'ja')[0].body).toBe('このチャットで使える機能は、接続しているアプリによって変わります。');
    });
});

describe('the order', () => {
    it('is what is down, the server\'s tools, the app\'s tools, the attachments', () => {
        const sections = guide(
            answer({ router: { state: 'down' }, rows: [row({ name: 'gemma' })], tools: { providers: {}, off: [], names: ['web_search'] } }),
            { notes_save: { class: 'edit_text' } },
        );
        expect(ids(sections)).toEqual(['unavailable', 'tool:web_search', 'app-tool:notes_save', 'attachments']);
    });
});
