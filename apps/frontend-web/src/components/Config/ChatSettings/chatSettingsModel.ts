/**
 * The two JSON rows of the chat's settings, as the screen edits them
 * (ai-chat-settings-ui-2026-11-20.md): `ai_chat_connections` (an array of
 * external APIs) and `ai_chat_mcp_servers` (an object of MCP servers by name).
 *
 * Every function here is pure. A field the screen does not know is kept as it
 * was, so editing a server never drops what the backend reads and the form
 * does not show.
 */

export type JsonObject = Record<string, unknown>;

export type ConnectionKind = 'openai' | 'anthropic';

export interface ChatModel extends JsonObject {
    id: string;
    model: string;
    label?: string;
    context_length?: number;
    images?: boolean;
}

export interface ChatConnection extends JsonObject {
    name: string;
    kind: ConnectionKind;
    url: string;
    api_key?: string;
    confirm_reads?: boolean;
    models: ChatModel[];
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The text of an empty row is "no entries", not an error. */
export const parseConnections = (text: string): Parsed<ChatConnection[]> => {
    if (!text.trim()) return { ok: true, value: [] };
    try {
        const raw: unknown = JSON.parse(text);
        if (!Array.isArray(raw) || !raw.every(isObject)) return { ok: false, error: 'not an array of objects' };
        return { ok: true, value: raw as ChatConnection[] };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
};

export const serializeConnections = (connections: ChatConnection[]): string =>
    connections.length === 0 ? '' : JSON.stringify(connections);

/** Whether the connection holds a key. The screen says only this, never the key. */
export const hasKey = (connection: ChatConnection): boolean => typeof connection.api_key === 'string' && connection.api_key !== '';

/**
 * The connection the dialog saved over the one it opened. A blank key keeps
 * the key the connection had (the dialog never shows it); `clearKey` drops it.
 */
export const applyConnectionEdit = (previous: ChatConnection | null, draft: ChatConnection, clearKey: boolean): ChatConnection => {
    const next: ChatConnection = { ...(previous ?? {}), ...draft };
    const typed = typeof draft.api_key === 'string' ? draft.api_key.trim() : '';
    if (typed) next.api_key = typed;
    else if (clearKey || !previous || !hasKey(previous)) delete next.api_key;
    else next.api_key = previous.api_key;
    return next;
};

export interface McpServer {
    name: string;
    /** `stdio`, `streamable_http` or `sse`. */
    transport: 'stdio' | 'streamable_http' | 'sse';
    command: string;
    args: string[];
    url: string;
    env: Record<string, string>;
    headers: Record<string, string>;
    network: boolean;
    enabled: boolean;
    requireApproval: boolean;
    exposeResources: boolean;
    exposePrompts: boolean;
    allowTools: string[];
    denyTools: string[];
    autoApprove: string[];
    /** The fields the screen does not show, kept as they were. */
    rest: JsonObject;
}

const KNOWN = new Set([
    'transport', 'command', 'args', 'url', 'endpoint', 'env', 'headers', 'network', 'enabled', 'disabled',
    'requireApproval', 'require_approval', 'exposeResources', 'expose_resources', 'exposePrompts', 'expose_prompts',
    'allowTools', 'allow_tools', 'tools', 'denyTools', 'deny_tools', 'autoApprove', 'auto_approve',
]);

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);
const stringMap = (value: unknown): Record<string, string> =>
    isObject(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};
const pick = (spec: JsonObject, ...names: string[]): unknown => names.map((name) => spec[name]).find((value) => value !== undefined);
const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

const readTransport = (spec: JsonObject, url: string): McpServer['transport'] => {
    const raw = typeof spec.transport === 'string' ? spec.transport.replace(/-/g, '_').toLowerCase() : '';
    if (raw === 'stdio' || raw === 'sse') return raw;
    if (raw === 'streamable_http' || raw === 'http') return 'streamable_http';
    return url ? 'streamable_http' : 'stdio';
};

export const parseMcpServers = (text: string): Parsed<McpServer[]> => {
    if (!text.trim()) return { ok: true, value: [] };
    try {
        const raw: unknown = JSON.parse(text);
        if (!isObject(raw)) return { ok: false, error: 'not an object' };
        const servers: McpServer[] = [];
        for (const [name, spec] of Object.entries(raw)) {
            if (!isObject(spec)) return { ok: false, error: `${name}: not an object` };
            const url = String(pick(spec, 'url', 'endpoint') ?? '');
            servers.push({
                name,
                transport: readTransport(spec, url),
                command: typeof spec.command === 'string' ? spec.command : '',
                args: strings(spec.args),
                url,
                env: stringMap(spec.env),
                headers: stringMap(spec.headers),
                network: flag(spec.network, false),
                enabled: spec.enabled !== false && spec.disabled !== true,
                requireApproval: flag(pick(spec, 'requireApproval', 'require_approval'), true),
                exposeResources: flag(pick(spec, 'exposeResources', 'expose_resources'), true),
                exposePrompts: flag(pick(spec, 'exposePrompts', 'expose_prompts'), true),
                allowTools: strings(pick(spec, 'allowTools', 'allow_tools', 'tools')),
                denyTools: strings(pick(spec, 'denyTools', 'deny_tools')),
                autoApprove: strings(pick(spec, 'autoApprove', 'auto_approve')),
                rest: Object.fromEntries(Object.entries(spec).filter(([key]) => !KNOWN.has(key))),
            });
        }
        return { ok: true, value: servers };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
};

/** The server in the camelCase the harness reads, leaving out what is the default. */
const mcpSpec = (server: McpServer): JsonObject => {
    const spec: JsonObject = { ...server.rest, transport: server.transport };
    if (server.transport === 'stdio') {
        spec.command = server.command;
        if (server.args.length) spec.args = server.args;
        if (server.network) spec.network = true;
    } else {
        spec.url = server.url;
        if (Object.keys(server.headers).length) spec.headers = server.headers;
    }
    if (Object.keys(server.env).length) spec.env = server.env;
    if (!server.enabled) spec.enabled = false;
    if (!server.requireApproval) spec.requireApproval = false;
    if (!server.exposeResources) spec.exposeResources = false;
    if (!server.exposePrompts) spec.exposePrompts = false;
    if (server.allowTools.length) spec.allowTools = server.allowTools;
    if (server.denyTools.length) spec.denyTools = server.denyTools;
    if (server.autoApprove.length) spec.autoApprove = server.autoApprove;
    return spec;
};

export const serializeMcpServers = (servers: McpServer[]): string =>
    servers.length === 0 ? '' : JSON.stringify(Object.fromEntries(servers.map((server) => [server.name, mcpSpec(server)])));

/** `KEY=value` / `Name: value` lines, in and out. Lines with no separator are dropped. */
export const parsePairs = (text: string, separator: '=' | ':'): Record<string, string> => {
    const pairs: Record<string, string> = {};
    for (const line of text.split('\n')) {
        const at = line.indexOf(separator);
        if (at <= 0) continue;
        const key = line.slice(0, at).trim();
        if (key) pairs[key] = line.slice(at + 1).trim();
    }
    return pairs;
};

export const formatPairs = (pairs: Record<string, string>, separator: '=' | ':'): string =>
    Object.entries(pairs).map(([key, value]) => `${key}${separator === ':' ? ': ' : '='}${value}`).join('\n');

export const parseLines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** A name the backend accepts for a connection (letters, digits, `-`, `_`, `.`, at most 64). */
export const plainName = (name: string): boolean => /^[A-Za-z0-9._-]{1,64}$/.test(name);
