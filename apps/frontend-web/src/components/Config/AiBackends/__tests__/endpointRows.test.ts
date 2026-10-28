import { describe, expect, it } from 'vitest';
import { changeService, eligibleRows, groupsOf } from '../endpointRows';
import { SERVICE_KINDS } from '../kinds';
import type { BackendRow } from '../kinds';

const ollama: BackendRow = { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1', id: 'a', model: 'gemma4:e4b', temperature: '0.2' };

describe('changeService', () => {
    it('moves a gpu1 row to cloud and says so', () => {
        const { row, notices } = changeService(ollama, 'anthropic', SERVICE_KINDS, {});
        expect(row.group).toBe('cloud');
        expect(notices).toContainEqual({ kind: 'group_moved', from: 'gpu1', to: 'cloud' });
    });

    it('drops the fields the new service does not carry, and lists them', () => {
        const { row, notices } = changeService(ollama, 'anthropic', SERVICE_KINDS, {});
        expect(row.temperature).toBeUndefined();
        expect(row.model).toBe('gemma4:e4b');
        expect(notices).toContainEqual({ kind: 'fields_dropped', fields: ['temperature'] });
    });

    it('takes the uses away from a row that can no longer serve them', () => {
        const { row, assignments, notices } = changeService(ollama, 'whisper', SERVICE_KINDS, { chat: 'a', caption: ['a', 'b'] });
        expect(row.model).toBeUndefined();
        expect(assignments).toEqual({ caption: ['b'] });
        expect(notices).toContainEqual({ kind: 'purposes_dropped', purposes: ['chat', 'caption'] });
    });

    it('keeps the uses a row still serves', () => {
        const { assignments, notices } = changeService(ollama, 'openai', SERVICE_KINDS, { chat: 'a' });
        expect(assignments).toEqual({ chat: 'a' });
        expect(notices.some((n) => n.kind === 'purposes_dropped')).toBe(false);
    });

    it('keeps the key, which is the URL\'s whatever the service', () => {
        const { row, notices } = changeService({ ...ollama, api_key: 'node-key' }, 'whisper', SERVICE_KINDS, {});
        expect(row.api_key).toBe('node-key');
        expect(notices).not.toContainEqual(expect.objectContaining({ kind: 'fields_dropped', fields: expect.arrayContaining(['api_key']) }));
    });

    it('leaves a group other than gpu1 alone', () => {
        const { row, notices } = changeService({ ...ollama, group: 'remote1' }, 'openai', SERVICE_KINDS, {});
        expect(row.group).toBe('remote1');
        expect(notices.some((n) => n.kind === 'group_moved')).toBe(false);
    });
});

describe('groups and purposes', () => {
    const rows: BackendRow[] = [
        ollama,
        { service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1', id: 'w' },
        { service: 'anthropic', url: 'https://api.anthropic.com', group: 'cloud', id: 'b' },
        { service: 'image-gen', url: 'http://192.168.5.4:9001/image-gen', group: 'remote1', id: 'g' },
    ];

    it('lists each group once, with its rows in order', () => {
        expect(groupsOf(rows).map((g) => [g.name, g.members])).toEqual([['gpu1', [0, 1]], ['cloud', [2]], ['remote1', [3]]]);
    });

    it('offers an LLM row only when it names a model, and no other service', () => {
        expect(eligibleRows(rows, SERVICE_KINDS, 'chat')).toEqual([0]);
        expect(eligibleRows(rows, SERVICE_KINDS, 'caption')).toEqual([0]);
        expect(eligibleRows([...rows, { ...ollama, id: 'n', model: undefined }], SERVICE_KINDS, 'subtitle_translation')).toEqual([0]);
    });
});
