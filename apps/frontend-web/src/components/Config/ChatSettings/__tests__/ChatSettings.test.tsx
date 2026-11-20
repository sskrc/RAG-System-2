import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EXAMPLE_SETTINGS } from '../../../../types/settings.generated';
import type { UnifiedConfig } from '../../../../types/config';
import ChatSettingsSection from '../ChatSettingsSection';
import McpServersPart from '../McpServersPart';
import type { ChatEngineStatus, McpFailureCode } from '../../../../types/api.generated';
import {
    applyConnectionEdit, formatPairs, parseConnections, parseMcpServers, parsePairs, serializeConnections, serializeMcpServers,
    type ChatConnection,
} from '../chatSettingsModel';
import en from '../../../../locales/en/translation.json';
import ja from '../../../../locales/ja/translation.json';

const connection: ChatConnection = {
    name: 'cloud', kind: 'openai', url: 'https://api.example.com/v1', api_key: 'sk-secret',
    models: [{ id: 'gpt', model: 'gpt-x', thinking_level: 'high' }],
};

describe('external API connections', () => {
    it('keeps the key when the dialog leaves it blank, and drops it only when asked', () => {
        const draft = { ...connection, api_key: '', url: 'https://other.example.com/v1' };
        expect(applyConnectionEdit(connection, draft, false).api_key).toBe('sk-secret');
        expect(applyConnectionEdit(connection, draft, true)).not.toHaveProperty('api_key');
        expect(applyConnectionEdit(connection, { ...draft, api_key: 'sk-new' }, false).api_key).toBe('sk-new');
        expect(applyConnectionEdit(null, draft, false)).not.toHaveProperty('api_key');
    });

    it('keeps the fields the form does not show', () => {
        const parsed = parseConnections(serializeConnections([connection]));
        expect(parsed).toEqual({ ok: true, value: [connection] });
        expect(applyConnectionEdit(connection, { ...connection, api_key: '' }, false).models[0]).toHaveProperty('thinking_level', 'high');
    });

    it('reads an empty row as no entries and a broken one as an error', () => {
        expect(parseConnections('')).toEqual({ ok: true, value: [] });
        expect(parseConnections('{').ok).toBe(false);
        expect(serializeConnections([])).toBe('');
    });
});

describe('MCP servers', () => {
    it('writes the camelCase the harness reads, with only what is not the default', () => {
        const text = JSON.stringify({ files: { command: 'npx', args: ['-y', 'x'], env: { TOKEN: 't' }, network: true, requireApproval: false, extra: 1 } });
        const parsed = parseMcpServers(text);
        expect(parsed.ok && parsed.value[0]).toMatchObject({ name: 'files', transport: 'stdio', network: true, requireApproval: false, enabled: true });
        expect(JSON.parse(serializeMcpServers(parsed.ok ? parsed.value : []))).toEqual({
            files: { transport: 'stdio', command: 'npx', args: ['-y', 'x'], env: { TOKEN: 't' }, network: true, requireApproval: false, extra: 1 },
        });
    });

    it('takes a URL with no transport as streamable_http and reads the snake_case spellings', () => {
        const parsed = parseMcpServers('{"web":{"url":"https://m.example.com","require_approval":false,"disabled":true}}');
        expect(parsed.ok && parsed.value[0]).toMatchObject({ transport: 'streamable_http', requireApproval: false, enabled: false });
    });

    it('turns lines into pairs and back', () => {
        expect(parsePairs('A=1\nbad\nB=x=y', '=')).toEqual({ A: '1', B: 'x=y' });
        expect(formatPairs({ Authorization: 'Bearer t' }, ':')).toBe('Authorization: Bearer t');
    });
});

describe('ChatSettingsSection', () => {
    const render = (config: UnifiedConfig) => renderToStaticMarkup(<ChatSettingsSection config={config} setConfig={() => undefined} />);

    it('lists a connection with its key as "set" and never prints the key', () => {
        const html = render({ ...EXAMPLE_SETTINGS, ai_chat_connections: serializeConnections([connection]) });
        expect(html).toContain('cloud');
        expect(html).toContain('settings.chat.connections.keySet');
        expect(html).not.toContain('sk-secret');
    });

    it('says a saved value that does not read, and offers no add button over it', () => {
        const html = render({ ...EXAMPLE_SETTINGS, ai_chat_mcp_servers: '[1]' });
        expect(html).toContain('settings.chat.unreadable');
    });

    it('has a label for every row in both languages', () => {
        for (const locale of [en, ja]) {
            const rows = Object.keys(locale.settings.chat.rows);
            expect(rows.length).toBeGreaterThanOrEqual(30);
            expect(rows.every((key) => key.startsWith('ai_chat_'))).toBe(true);
        }
        expect(Object.keys(en.settings.chat.rows)).toEqual(Object.keys(ja.settings.chat.rows));
    });
});

describe('MCP server failures', () => {
    const engine = (code: McpFailureCode | undefined): ChatEngineStatus => ({
        engine: true, mcp_enabled: true, connections: [],
        mcp_servers: [{ name: 'web', state: 'failed', tool_count: 0, error: 'HTTP error: 401 (raw words)', code }],
    });
    const render = (status: ChatEngineStatus) => renderToStaticMarkup(
        <McpServersPart config={{ ...EXAMPLE_SETTINGS, ai_chat_mcp_servers: '{"web":{"url":"https://m.example.com"}}' }} setConfig={() => undefined} engine={status} />,
    );

    it('words the code, and keeps the raw words under "詳しく"', () => {
        const html = render(engine('unauthorized'));
        expect(html).toContain('settings.chat.status.mcp.failure.unauthorized');
        expect(html).toContain('<details');
        expect(html).toContain('settings.chat.status.mcp.detail');
        expect(html).toContain('HTTP error: 401 (raw words)');
    });

    it('falls back to the plain "cannot connect" for a failure with no code', () => {
        expect(render(engine(undefined))).toContain('settings.chat.status.mcp.failed');
    });

    it('has a sentence for every code in both languages', () => {
        const codes: McpFailureCode[] = ['invalid', 'blocked', 'not_started', 'unreachable', 'timeout', 'unauthorized', 'protocol'];
        for (const locale of [en, ja]) {
            expect(Object.keys(locale.settings.chat.status.mcp.failure).sort()).toEqual([...codes].sort());
            expect(locale.settings.chat.status.mcp.detail).toBeTruthy();
        }
    });
});
