import { describe, expect, it } from 'vitest';
import {
    ApiError,
    classifyStatus,
    errorMessage,
    extractCode,
    extractMessage,
    isApiError,
    retryDelayMs,
    shouldRetry,
} from '../errors';

describe('classifyStatus', () => {
    it('separates the kinds callers actually branch on', () => {
        expect(classifyStatus(undefined)).toBe('network');
        expect(classifyStatus(401)).toBe('auth');
        expect(classifyStatus(403)).toBe('auth');
        expect(classifyStatus(404)).toBe('client');
        expect(classifyStatus(409)).toBe('client');
        expect(classifyStatus(429)).toBe('client');
        expect(classifyStatus(500)).toBe('server');
        expect(classifyStatus(502)).toBe('server');
    });
});

describe('extractMessage', () => {
    it('reads every response shape the backend actually uses', () => {
        // These three shapes are why 44 files each had their own unwrapping,
        // and why several of them ended up rendering "[object Object]".
        expect(extractMessage('plain text', 'fallback')).toBe('plain text');
        expect(extractMessage({ error: 'setup_required' }, 'fallback')).toBe('setup_required');
        expect(extractMessage({ detail: 'no such file' }, 'fallback')).toBe('no such file');
        expect(extractMessage({ message: 'boom' }, 'fallback')).toBe('boom');
    });

    it('prefers detail over error when both are present', () => {
        expect(extractMessage({ error: 'code', detail: 'human readable' }, 'x'))
            .toBe('human readable');
    });

    it('falls back rather than stringifying an object', () => {
        expect(extractMessage({ nested: { a: 1 } }, 'fallback')).toBe('fallback');
        expect(extractMessage(null, 'fallback')).toBe('fallback');
        expect(extractMessage('   ', 'fallback')).toBe('fallback');
        expect(extractMessage(undefined, 'fallback')).toBe('fallback');
    });
});

describe('extractCode', () => {
    it('picks up the machine-readable code that gates the setup wizard', () => {
        expect(extractCode({ error: 'setup_required' })).toBe('setup_required');
        expect(extractCode({ error: 'setup_in_progress' })).toBe('setup_in_progress');
    });

    it('is undefined when there is no code', () => {
        expect(extractCode({ detail: 'human readable' })).toBeUndefined();
        expect(extractCode('plain text')).toBeUndefined();
        expect(extractCode(null)).toBeUndefined();
    });
});

describe('shouldRetry', () => {
    const network = { kind: 'network' as const, status: undefined };
    const server500 = { kind: 'server' as const, status: 500 };
    const gateway = { kind: 'server' as const, status: 502 };

    it('retries an idempotent request that never reached the server', () => {
        expect(shouldRetry(network, 'get', 1, 3)).toBe(true);
        expect(shouldRetry({ kind: 'timeout', status: undefined }, 'get', 1, 3)).toBe(true);
    });

    it('never replays a request that could have changed something', () => {
        for (const method of ['post', 'put', 'patch', 'delete', 'POST']) {
            expect(shouldRetry(network, method, 1, 3)).toBe(false);
        }
    });

    it('does not retry a 500 — the server answered, and asking again costs the user time', () => {
        expect(shouldRetry(server500, 'get', 1, 3)).toBe(false);
    });

    it('does retry the proxy statuses that mean "try again"', () => {
        expect(shouldRetry(gateway, 'get', 1, 3)).toBe(true);
        expect(shouldRetry({ kind: 'server', status: 503 }, 'get', 1, 3)).toBe(true);
        expect(shouldRetry({ kind: 'server', status: 504 }, 'get', 1, 3)).toBe(true);
        expect(shouldRetry({ kind: 'client', status: 429 }, 'get', 1, 3)).toBe(false);
    });

    it('never retries an auth failure or a cancellation', () => {
        expect(shouldRetry({ kind: 'auth', status: 401 }, 'get', 1, 3)).toBe(false);
        expect(shouldRetry({ kind: 'canceled', status: undefined }, 'get', 1, 3)).toBe(false);
    });

    it('stops at the attempt limit', () => {
        expect(shouldRetry(network, 'get', 2, 3)).toBe(true);
        expect(shouldRetry(network, 'get', 3, 3)).toBe(false);
        expect(shouldRetry(network, 'get', 1, 1)).toBe(false);
    });
});

describe('retryDelayMs', () => {
    it('backs off and then caps', () => {
        expect(retryDelayMs(1)).toBe(250);
        expect(retryDelayMs(2)).toBe(500);
        expect(retryDelayMs(3)).toBe(1000);
        expect(retryDelayMs(10)).toBe(2000);
    });
});

describe('ApiError', () => {
    it('answers the two questions callers ask most', () => {
        const auth = new ApiError({ kind: 'auth', status: 401, message: 'nope' });
        expect(auth.isAuthFailure).toBe(true);
        expect(auth.isOffline).toBe(false);

        const offline = new ApiError({ kind: 'network', message: 'Network Error' });
        expect(offline.isOffline).toBe(true);
        expect(offline.isAuthFailure).toBe(false);
    });

    it('is recognizable across module boundaries', () => {
        expect(isApiError(new ApiError({ kind: 'client', status: 404, message: 'x' }))).toBe(true);
        expect(isApiError(new Error('x'))).toBe(false);
        expect(isApiError(null)).toBe(false);
    });
});

describe('errorMessage', () => {
    it("shows the backend's own text when the response had some", () => {
        const error = new ApiError({ kind: 'client', status: 409, message: 'exists', detail: 'exists' });
        expect(errorMessage(error, 'Could not save')).toBe('exists');
    });

    it("shows the caller's fallback instead of the transport's wording", () => {
        // What `e.response?.data || e.message` rendered for an ApiError.
        const error = new ApiError({ kind: 'server', status: 500, message: 'Request failed with status code 500' });
        expect(errorMessage(error, 'Could not save')).toBe('Could not save');
        expect(errorMessage(new ApiError({ kind: 'network', message: 'Network Error' }), 'offline')).toBe('offline');
    });

    it('keeps the message of an Error our own code threw, and falls back for anything else', () => {
        expect(errorMessage(new Error('Name already taken'), 'x')).toBe('Name already taken');
        expect(errorMessage(new Error('  '), 'x')).toBe('x');
        expect(errorMessage('plain', 'x')).toBe('plain');
        expect(errorMessage({ response: { data: 'old shape' } }, 'x')).toBe('x');
        expect(errorMessage(undefined, 'x')).toBe('x');
    });
});
