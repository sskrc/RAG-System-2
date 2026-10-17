import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AI_STATUS_TIMEOUT_MS } from '../aiStatus';

// The backend answers an administrator's `/ai/status` only after its checks
// of the AI services, each with its own time limit, all at once. The app has
// to wait longer than the longest of them, or one unreachable service loses
// the whole reply (chat-model-switcher-missing-2026-10-16.md).

const rust = readFileSync(fileURLToPath(new URL('../../../../backend-rs/src/ai_chat/status_payload.rs', import.meta.url)), 'utf8');

/** Every time limit the file sets, in milliseconds. */
const limits = [...rust.matchAll(/Duration::from_(secs|millis)\((\d+)\)/g)]
    .map((m) => Number(m[2]) * (m[1] === 'secs' ? 1000 : 1));

describe('AI_STATUS_TIMEOUT_MS', () => {
    it('reads the checks the backend runs', () => {
        // The chat row's server, Qdrant and the AI worker.
        expect(limits.length).toBeGreaterThanOrEqual(3);
        // Run together: the reply waits for the longest one, not their sum.
        expect(rust).toMatch(/tokio::join!\(/);
    });

    it('waits longer than the longest check, with room for the reply', () => {
        expect(Math.max(...limits) + 1000).toBeLessThanOrEqual(AI_STATUS_TIMEOUT_MS);
    });
});
