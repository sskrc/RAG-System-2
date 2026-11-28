// @vitest-environment jsdom
import { act, useRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatSchedule, ChatScheduleInput, ChatSchedules } from '../types/chatApi.generated';
import ChatScheduleDialog from '../ChatScheduleDialog';
import { ChatLayerContext, useChatLayer } from '../chatLayer';
import { fakeChatHost } from '../testing/fakeChatHost';
import { fakeChatTransport } from '../testing/fakeChatTransport';
import { WithChatHost } from '../testing/WithChatHost';

// The schedules' dialog (chat-design-memory-schedule-2026-11-23.md S2): it lists what the server
// answers, makes one from its form in the browser's time zone, runs one now, turns one off with
// its own fields, and opens a schedule's conversation.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});

const morning: ChatSchedule = {
    id: 'sch_1', session_id: 's-morning', title: '朝のまとめ', prompt: '今日の予定を 3 行で', repeat: 'weekly', at: null, time: '07:00', weekdays: [0, 4],
    every_hours: null, time_zone: 'Asia/Tokyo', model_id: 'qwen', enabled: true, next_run_at: 1795500000, last_run_at: null, last_status: null, last_error: null,
    created_at: 1, updated_at: 1, writable_places: ['/メモ'],
};
let state: ChatSchedules;
const calls: Array<[string, unknown]> = [];
const opened: string[] = [];
const transport = fakeChatTransport({
    fetchStatus: async () => ({ status: 'ok', models: { chat: { provider: 'p', model: 'm', available: [
        { id: 'gemma', label: 'Gemma' }, { id: 'qwen', label: 'Qwen' },
    ] } } } as never),
    schedules: {
        list: async () => state,
        create: async (input: ChatScheduleInput) => { calls.push(['create', input]); state = { ...state, schedules: [...state.schedules, { ...morning, id: 'sch_2', title: input.title }] }; return state; },
        update: async (id: string, input: ChatScheduleInput) => { calls.push(['update', { id, ...input }]); state = { ...state, schedules: state.schedules.map((one) => (one.id === id ? { ...one, enabled: input.enabled ?? one.enabled } : one)) }; return state; },
        remove: async (id: string) => { calls.push(['remove', id]); state = { ...state, schedules: state.schedules.filter((one) => one.id !== id) }; return state; },
        run: async (id: string) => { calls.push(['run', id]); },
    },
});

const Chat = ({ children }: { children: ReactNode }) => {
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme: 'dark', box });
    return <div ref={box}><ChatLayerContext.Provider value={layer}>{children}</ChatLayerContext.Provider></div>;
};

let root: Root;
beforeEach(() => {
    document.body.replaceChildren();
    const mount = document.createElement('div');
    document.body.appendChild(mount);
    root = createRoot(mount);
    calls.length = 0;
    opened.length = 0;
    state = { schedules: [morning], allowed: true, max: 20, unattended: true };
});
afterEach(() => act(() => root.unmount()));

const draw = async () => {
    await act(async () => root.render(
        <WithChatHost host={fakeChatHost()} transport={transport}><Chat><ChatScheduleDialog onClose={() => {}} onOpenConversation={(id) => opened.push(id)} /></Chat></WithChatHost>,
    ));
    await act(async () => {});
};
const press = async (element: Element | null | undefined) => {
    if (!element) throw new Error('not drawn');
    await act(async () => (element as HTMLElement).click());
};
const type = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
        const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
        element.dispatchEvent(new Event('input', { bubbles: true }));
    });
};
const itemButtons = () => [...document.querySelectorAll('li button')];

describe('the schedules dialog', () => {
    it('lists a schedule with its title and request', async () => {
        await draw();
        const item = document.querySelector('li')!;
        expect(item.textContent).toContain('朝のまとめ');
        expect(item.textContent).toContain('今日の予定を 3 行で');
        expect(item.textContent).toContain('Asia/Tokyo');
    });

    it('opens its conversation, runs it now, turns it off with its own fields, and removes it', async () => {
        await draw();
        const [open, run] = itemButtons();
        await press(open);
        expect(opened).toEqual(['s-morning']);
        await press(run);
        await press(document.querySelector('li input[type="checkbox"]'));
        expect(calls[0]).toEqual(['run', 'sch_1']);
        // The places go with the switch, so turning it off does not change what it may write.
        expect(calls[1]).toEqual(['update', { id: 'sch_1', title: '朝のまとめ', prompt: '今日の予定を 3 行で', repeat: 'weekly', time: '07:00', weekdays: [0, 4], time_zone: 'Asia/Tokyo', enabled: false, writable_places: ['/メモ'], model_id: 'qwen' }]);
        await press(itemButtons()[3]);
        expect(calls[2]).toEqual(['remove', 'sch_1']);
        expect(document.querySelector('li')).toBeNull();
    });

    it('makes one from its form, in the browser\'s time zone', async () => {
        await draw();
        const add = [...document.querySelectorAll('button')].filter((button) => !button.closest('li')).pop();
        await press(add);
        const [name] = [...document.querySelectorAll<HTMLInputElement>('input:not([type])')];
        await type(name, '夜の振り返り');
        await type(document.querySelector('textarea')!, '今日やったことをまとめて');
        const save = [...document.querySelectorAll('button')].pop();
        await press(save);
        const [kind, input] = calls[0] as [string, ChatScheduleInput];
        expect(kind).toBe('create');
        expect(input).toMatchObject({ title: '夜の振り返り', prompt: '今日やったことをまとめて', repeat: 'daily', time: '07:00', time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone, writable_places: [] });
    });

    // schedule-unattended-access-2026-11-28.md: the form says what runs without a click, and the
    // places a run may write in are chosen there (all of them: full access).
    it('says what runs without asking, and lets places or everything be written', async () => {
        await draw();
        expect(document.querySelector('li')!.textContent).toContain('chat.schedules.access.listPlaces');
        await press(itemButtons()[2]);
        expect(document.body.textContent).toContain('chat.schedules.access.explain');
        const radios = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"][name$="-access"]')];
        expect(radios.map((radio) => radio.checked)).toEqual([false, true, false]);
        expect(document.body.textContent).toContain('/メモ');
        // A typed place is added (the test host has no picker); the save sends both.
        const placeInput = [...document.querySelectorAll<HTMLInputElement>('input')].find((input) => input.placeholder === '/メモ')!;
        await type(placeInput, '/日記');
        await press([...document.querySelectorAll('button')].find((button) => button.textContent?.trim() && button.previousElementSibling === placeInput));
        await press([...document.querySelectorAll('button')].pop());
        expect(calls[0]).toEqual(['update', expect.objectContaining({ id: 'sch_1', writable_places: ['/メモ', '/日記'] })]);

        await press(itemButtons()[2]);
        await press(document.querySelectorAll<HTMLInputElement>('input[type="radio"][name$="-access"]')[2]);
        await press([...document.querySelectorAll('button')].pop());
        expect(calls[1]).toEqual(['update', expect.objectContaining({ writable_places: ['/'] })]);
    });

    // schedule-edit-model-phone-2026-11-29.md: a run's model is chosen from the chat's menu; the
    // form keeps the one it has (editing used to reset it to the default).
    it('keeps the model a schedule has, and lets another or the default be chosen', async () => {
        await draw();
        expect(document.querySelector('li')!.textContent).toContain('chat.schedules.model.list');
        await press(itemButtons()[2]);
        const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.getAttribute('aria-label') === 'chat.schedules.model.title' || button.textContent?.includes('Qwen'))!;
        expect(trigger.textContent).toContain('Qwen');
        await press([...document.querySelectorAll('button')].pop());
        expect(calls[0]).toEqual(['update', expect.objectContaining({ model_id: 'qwen' })]);

        await press(itemButtons()[2]);
        await press([...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Qwen')));
        await press([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === 'Gemma'));
        await press([...document.querySelectorAll('button')].pop());
        expect(calls[1]).toEqual(['update', expect.objectContaining({ model_id: 'gemma' })]);

        await press(itemButtons()[2]);
        await press([...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Qwen')));
        await press([...document.querySelectorAll('[role="option"]')].find((option) => option.textContent === 'chat.schedules.model.default'));
        await press([...document.querySelectorAll('button')].pop());
        expect(calls[2]).toEqual(['update', expect.objectContaining({ model_id: '' })]);
    });

    it('says when the administrator has every run ask', async () => {
        state = { ...state, unattended: false };
        await draw();
        await press(itemButtons()[2]);
        expect(document.querySelector('[role="note"]')).not.toBeNull();
    });
});
