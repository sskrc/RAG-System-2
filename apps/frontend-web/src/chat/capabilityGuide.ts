import { CHAT_TOOLS } from './types/chatTools.generated';
import type { Capabilities, ConnectionState, ServiceState } from './types/capabilities.generated';
import type { ChatTools } from './chatHost';
import { wordsLanguage } from './hostWords';
import { toolLabel } from './traceTimeline';

/**
 * "What it can do", made of what the server says it offers the caller now
 * (`ChatTransport.fetchCapabilities`: the built-in tools of a turn, the
 * services and connections behind them) and what the app says of its own tools
 * (`ChatHost.tools`). The chat knows none of the app's tools and no fixed list
 * of what a server has: a tool the server does not offer, or the policy of the
 * token cuts, is not told of.
 */

export interface GuideSection {
    /** Stable for a React key. */
    id: string;
    title: string;
    body?: string;
    items?: readonly string[];
    /** What is not working now, drawn in the warning tone. */
    notice?: boolean;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

export interface GuideInput {
    /** What the server said; null when it could not be read (or the app's server has none). */
    capabilities: Capabilities | null;
    /** The app's own tools (`ChatHost.tools`). */
    tools: ChatTools;
    /** The screen's language (`i18n.language`). */
    language: string;
    t: Translate;
}

/**
 * Internal/agentic workflow tools that are not user-facing capabilities
 * (`tool_search` loads deferred tools; `todo_write`, `ask_user`, `task` are
 * turn orchestration helpers).
 */
const NOT_TOLD_OF = new Set(['tool_search', 'todo_write', 'ask_user', 'task']);

type ToolGroupId = 'browser' | 'yt_dlp' | 'design' | 'music';

const TOOL_GROUP: Readonly<Record<string, ToolGroupId>> = {
    browser_navigate: 'browser',
    browser_snapshot: 'browser',
    browser_click: 'browser',
    browser_type: 'browser',
    browser_fill_form: 'browser',
    browser_scroll: 'browser',
    browser_screenshot: 'browser',
    browser_preview_html: 'browser',
    browser_press: 'browser',
    browser_select: 'browser',
    browser_hover: 'browser',
    browser_drag: 'browser',
    browser_file_upload: 'browser',
    browser_history: 'browser',
    browser_wait: 'browser',
    browser_handoff: 'browser',
    browser_console: 'browser',
    browser_network: 'browser',
    browser_evaluate: 'browser',
    browser_pdf: 'browser',
    yt_dlp_info: 'yt_dlp',
    yt_dlp_search: 'yt_dlp',
    yt_dlp_download: 'yt_dlp',
    yt_dlp_download_search: 'yt_dlp',
    design_create: 'design',
    design_update: 'design',
    design_run_script: 'design',
    design_import: 'design',
    generate_music: 'music',
    generate_music_turbo: 'music',
    generate_music_ace_step: 'music',
    cover_music: 'music',
    transcribe_music: 'music',
};

const builtIn = (name: string): boolean => Object.hasOwn(CHAT_TOOLS, name);

/** Why something is not usable now, by the state the server gave it. `up` and `unavailable` (not set up here) say nothing. */
const isDown = (state: ConnectionState | ServiceState): boolean => state === 'down' || state === 'unknown' || state === 'refused';

/** What is down or not heard of yet: the server behind the chat, a connection, a service a tool calls. */
const noticeItems = (capabilities: Capabilities, t: Translate): string[] => {
    const { router, connections, services } = capabilities;
    const state = (value: ConnectionState | ServiceState) => t(`chat.capabilities.unavailable.states.${value}`);
    return [
        ...(router && isDown(router.state) ? [`${t('chat.capabilities.unavailable.router')}: ${state(router.state)}`] : []),
        // A connection to the router is the `router` line's, when there is one.
        ...connections
            .filter((connection) => isDown(connection.state) && (connection.kind !== 'ai_router' || !router))
            .map((connection) => `${t('chat.capabilities.unavailable.connection', { name: connection.name })}: ${state(connection.state)}`),
        ...services
            .filter((service) => isDown(service.state))
            .map((service) => `${t(`chat.capabilities.services.${service.kind}`)}: ${state(service.state)}`),
    ];
};

const appToolSections = (tools: ChatTools, language: string, t: Translate): GuideSection[] => {
    const lang = wordsLanguage(language);
    const seenGroups = new Set<string>();
    const sections: GuideSection[] = [];
    for (const [name, tool] of Object.entries(tools)) {
        if (tool.guideGroup) {
            const { id, labels, descriptions } = tool.guideGroup;
            if (seenGroups.has(id)) continue;
            seenGroups.add(id);
            sections.push({
                id: `app-group:${id}`,
                title: labels[lang] ?? labels.en ?? labels.ja ?? id,
                body: descriptions?.[lang] ?? descriptions?.en ?? descriptions?.ja,
            });
            continue;
        }
        sections.push({
            id: `app-tool:${name}`,
            title: toolLabel(name, tools, language, t) ?? name,
            body: tool.descriptions?.[lang],
        });
    }
    return sections;
};

const serverToolSections = (names: readonly string[], language: string, t: Translate): GuideSection[] => {
    const seenGroups = new Set<ToolGroupId>();
    const sections: GuideSection[] = [];
    for (const name of names) {
        if (NOT_TOLD_OF.has(name)) continue;
        const group = TOOL_GROUP[name];
        if (group) {
            if (seenGroups.has(group)) continue;
            seenGroups.add(group);
            sections.push({
                id: `group:${group}`,
                title: t(`chat.capabilities.groups.${group}.title`),
                body: t(`chat.capabilities.groups.${group}.body`),
            });
            continue;
        }
        sections.push({
            id: `tool:${name}`,
            title: toolLabel(name, {}, language, t) ?? name,
            // An MCP server's tool is told of by its name alone: the chat has no sentence for what it does.
            body: builtIn(name) ? t(`chat.capabilities.tools.${name}`) : undefined,
        });
    }
    return sections;
};

/** The sections of the guide, in the order they are drawn. */
export const capabilityGuide = ({ capabilities, tools, language, t }: GuideInput): GuideSection[] => {
    const own = appToolSections(tools, language, t);
    const attachments: GuideSection = { id: 'attachments', title: t('chat.capabilities.attachments.title'), body: t('chat.capabilities.attachments.body') };

    if (capabilities === null) {
        return [{ id: 'generic', title: t('chat.capabilities.generic.title'), body: t('chat.capabilities.generic.body') }, ...own, attachments];
    }

    const notices = noticeItems(capabilities, t);
    const named = serverToolSections(capabilities.tools.names, language, t);
    return [
        ...(notices.length > 0 ? [{ id: 'unavailable', title: t('chat.capabilities.unavailable.title'), items: notices, notice: true }] : []),
        ...named,
        ...own,
        attachments,
    ];
};
