import { describe, expect, it, vi } from 'vitest';
import {
    dispatchShortcut,
    findShortcutConflicts,
    shortcutDefinitions,
    shortcutGroups,
    type ScopeRecord,
    type ShortcutHandlerMap,
    type ShortcutScopeName,
} from '@rag-system/ui-kit/shortcuts';
import { resources as chat } from '@rag-system/chat-ui/locales';
import { resources as kit } from '@rag-system/ui-kit/locales';
import '../shortcuts/appShortcuts';
import en from '../locales/en/translation.json';
import ja from '../locales/ja/translation.json';

/**
 * The web app's own keyboard table (`shortcuts/appShortcuts.ts`) as the page
 * has it with the kit's: what the dispatcher does with its rows. The rules of
 * the dispatcher are the kit's tests (with a table of their own); these are the
 * rows that hold the app's decisions (the editor keeps its own chords, Ctrl+L
 * is the chat inside the editor too).
 */

const scope = (name: ShortcutScopeName, handlers: ShortcutHandlerMap, overrides: Partial<ScopeRecord> = {}): ScopeRecord => ({
    sequence: 0,
    name,
    enabled: true,
    exclusive: false,
    handlers,
    ...overrides,
});

const IDLE = { editable: false, typing: false };
const TYPING = { editable: true, typing: true };

/**
 * One keydown delivered the way the browser does it while focus is inside a
 * widget: the provider's window capture listener, then the widget's own
 * listener on its DOM node, then the provider's window bubble listener.
 * `widgetOwns` stands in for Monaco's keybinding service, which calls both
 * preventDefault and stopPropagation for a key it has a binding for.
 */
const pressInsideWidget = (
    scopes: ScopeRecord[],
    init: Partial<KeyboardEvent>,
    widgetOwns: (event: KeyboardEvent) => boolean,
    focus = TYPING
) => {
    let defaultPrevented = false;
    let stopped = false;
    const event = {
        key: '',
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        ...init,
        get defaultPrevented() { return defaultPrevented; },
        preventDefault: () => { defaultPrevented = true; },
        stopPropagation: () => { stopped = true; },
    } as unknown as KeyboardEvent;

    // Same guard as ShortcutProvider: a key someone already claimed is left alone.
    const provider = (phase: 'capture' | 'bubble') => {
        if (!event.defaultPrevented) dispatchShortcut(scopes, event, phase, focus);
    };
    const widget = vi.fn();

    provider('capture');
    if (!stopped && widgetOwns(event)) {
        widget();
        event.preventDefault();
        event.stopPropagation();
    }
    if (!stopped) provider('bubble');

    return { widget };
};

const CTRL_L = { key: 'l', code: 'KeyL', ctrlKey: true };
const CTRL_S = { key: 's', code: 'KeyS', ctrlKey: true };
const ownsCtrl = (key: string) => (event: KeyboardEvent) => event.ctrlKey && event.key === key;


describe('keys a focused editor also binds', () => {
    // Monaco binds Ctrl+L to expandLineSelection. Ctrl+L is the chat, inside
    // the editor too (editor-ai-chat-ctrl-l-2026-09-29.md).
    it('toggles the AI chat ahead of the editor\'s line selection', () => {
        const onToggle = vi.fn();
        const preview = scope('preview', { 'preview.toggleAiChat': onToggle }, { exclusive: true });

        const { widget } = pressInsideWidget([preview], CTRL_L, ownsCtrl('l'));

        expect(onToggle).toHaveBeenCalledOnce();
        expect(widget).not.toHaveBeenCalled();
    });

    it('toggles the AI chat exactly once when nothing else wants Ctrl+L', () => {
        const onToggle = vi.fn();
        const preview = scope('preview', { 'preview.toggleAiChat': onToggle }, { exclusive: true });

        pressInsideWidget([preview], CTRL_L, () => false, IDLE);

        expect(onToggle).toHaveBeenCalledOnce();
    });

    // Monaco has no Ctrl+S of its own, but Ctrl+S is the second stroke of the
    // editor's Ctrl+K Ctrl+S chord. Save stays in the bubble phase so the
    // chord wins while it is pending.
    it('saves from inside the editor, but leaves a pending chord to the editor', () => {
        const onSave = vi.fn();
        const preview = scope('preview', { 'preview.save': onSave }, { exclusive: true });

        pressInsideWidget([preview], CTRL_S, () => false);
        expect(onSave).toHaveBeenCalledOnce();

        const { widget } = pressInsideWidget([preview], CTRL_S, ownsCtrl('s'));
        expect(widget).toHaveBeenCalledOnce();
        expect(onSave).toHaveBeenCalledOnce();
    });
});

describe('the table', () => {
    it('has no two bindings claiming the same stroke in one scope', () => {
        expect(findShortcutConflicts()).toEqual([]);
    });

    it('answers a stroke in the player before the preview, and in a dialog before either', () => {
        const space = { key: ' ', code: 'Space', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, preventDefault: () => {}, stopPropagation: () => {} } as unknown as KeyboardEvent;
        const calls: string[] = [];
        const handler = (name: string) => () => { calls.push(name); };
        const preview = scope('preview', { 'preview.togglePlay': handler('preview') }, { sequence: 2 });
        const player = scope('player', { 'player.togglePlay': handler('player') }, { sequence: 1 });
        expect(dispatchShortcut([preview, player], space, 'bubble', IDLE)?.id).toBe('player.togglePlay');
        expect(calls).toEqual(['player']);
        // A scope below an exclusive one is not asked: a dialog open over the player takes the keyboard.
        const dialog = scope('modal', {}, { sequence: 0, exclusive: true });
        expect(dispatchShortcut([preview, player, dialog], space, 'bubble', IDLE)).toBeNull();
        expect(calls).toEqual(['player']);
        // Every row sits in a scope the table has, and every group has a row.
        const rows = shortcutDefinitions();
        expect(new Set(rows.map((row) => row.scope))).toEqual(new Set(['app', 'modal', 'explorer', 'preview', 'player']));
        expect(shortcutGroups().filter((group) => !rows.some((row) => row.group === group.id))).toEqual([]);
    });

    it('is named in both languages: every group, every row and the sheet\'s note', () => {
        const has = (tree: unknown, key: string) => key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), tree) !== undefined;
        const catalogs = { en: [en, kit.en, chat.en], ja: [ja, kit.ja, chat.ja] };
        const keys = [...shortcutGroups().map((group) => group.titleKey), ...shortcutDefinitions().map((row) => row.labelKey), 'shortcuts.editorNote'];
        const missing = Object.entries(catalogs).flatMap(([language, trees]) => keys.filter((key) => !trees.some((tree) => has(tree, key))).map((key) => `${key} (${language})`));
        expect(missing).toEqual([]);
    });
});
