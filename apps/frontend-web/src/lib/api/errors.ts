/**
 * One shape for "the request failed", and one place that decides what kind of
 * failure it was.
 *
 * Before this, 44 files each re-derived `error.response?.status`,
 * `error.response?.data?.error`, "is this a network error or a 500", and
 * whether a 404 with `setup_required` meant the instance was unconfigured.
 * They did not all agree.
 *
 * Pure: no axios import, no React. `client.ts` feeds it what it saw.
 */

export type ApiFailureKind =
    /** No response at all: offline, DNS, connection refused, CORS. */
    | 'network'
    /** The request was cancelled by the caller (an AbortSignal fired). */
    | 'canceled'
    /** The request outlived its timeout. */
    | 'timeout'
    /** 401/403 — not signed in, or signed in without the rights. */
    | 'auth'
    /** 4xx other than auth — the request itself was wrong. */
    | 'client'
    /** 5xx, or a proxy that could not reach the backend. */
    | 'server';

export interface ApiErrorInit {
    kind: ApiFailureKind;
    status?: number;
    /** The backend's machine-readable `error` field, when it sent one. */
    code?: string;
    /** Human-readable text, already unwrapped from whatever shape it came in. */
    message: string;
    /**
     * The backend's own text, when the response carried one. `message` falls
     * back to the transport's wording ("Request failed with status code
     * 500"); this does not, so `errorMessage` can show the caller's
     * translated fallback instead.
     */
    detail?: string;
    /** The response's body as it came, JSON parsed (`fields` of `invalid_settings`). */
    body?: unknown;
    url?: string;
    method?: string;
    cause?: unknown;
}

export class ApiError extends Error {
    readonly kind: ApiFailureKind;
    readonly status?: number;
    readonly code?: string;
    readonly detail?: string;
    readonly body?: unknown;
    readonly url?: string;
    readonly method?: string;

    constructor(init: ApiErrorInit) {
        super(init.message, { cause: init.cause });
        this.name = 'ApiError';
        this.kind = init.kind;
        this.status = init.status;
        this.code = init.code;
        this.detail = init.detail;
        this.body = init.body;
        this.url = init.url;
        this.method = init.method;
    }

    /** True when signing in again could plausibly fix it. */
    get isAuthFailure() {
        return this.kind === 'auth';
    }

    /** True when the backend is unreachable rather than refusing. */
    get isOffline() {
        return this.kind === 'network';
    }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

/**
 * The HTTP status of a failed request, whatever threw it. `apiClient` throws
 * an `ApiError`, which has `status` and no axios `response`: code that read
 * `err.response?.status` never saw a 409, so the upload conflict dialog
 * never opened (PA-242).
 */
export const errorStatus = (error: unknown): number | undefined =>
    isApiError(error) ? error.status : undefined;

/**
 * The text to show for a failure, whatever threw it.
 *
 * The backend's own words when the response had some, otherwise `fallback`
 * (the caller's translated "could not save" and the like). Callers used to
 * write `e.response?.data || e.message || fallback`: an `ApiError` has no
 * `response`, so that showed axios's English "Request failed with status code
 * 409" — and where it did see a JSON body, rendered "[object Object]".
 * An `Error` our own code threw keeps its message.
 */
export const errorMessage = (error: unknown, fallback: string): string => {
    if (isApiError(error)) return error.detail || fallback;
    if (error instanceof Error) return error.message.trim() || fallback;
    if (typeof error === 'string') return error.trim() || fallback;
    return fallback;
};

/**
 * Whether a failure was the caller cancelling (its AbortSignal fired), not an
 * error to report. `apiClient` reports that as `kind: 'canceled'`; a bare
 * `fetch` throws an `AbortError`.
 */
export const isAbortLike = (error: unknown): boolean =>
    (isApiError(error) && error.kind === 'canceled') ||
    (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError');

/** Classify a status code. Callers with no status pass `undefined`. */
export const classifyStatus = (status: number | undefined): ApiFailureKind => {
    if (status === undefined) return 'network';
    if (status === 401 || status === 403) return 'auth';
    if (status >= 500) return 'server';
    if (status >= 400) return 'client';
    // A 2xx/3xx reaching the error path is a transport problem, not the
    // server refusing.
    return 'network';
};

/**
 * The backend's words for a failure, or `fallback`.
 *
 * Every API error has one shape, `{ error: <code>, message }`
 * (architecture-review-foundation-2026-10-17.md AR-8): the words are `message`, empty
 * when the status says it all. Anything else (a proxy's HTML page, an empty
 * body) has no words of the backend's.
 */
export const extractMessage = (data: unknown, fallback: string): string => {
    if (data && typeof data === 'object') {
        const value = (data as Record<string, unknown>).message;
        if (typeof value === 'string' && value.trim()) return value;
    }
    return fallback;
};

/** The backend's machine-readable code, e.g. `setup_required`. */
export const extractCode = (data: unknown): string | undefined => {
    if (data && typeof data === 'object') {
        const value = (data as Record<string, unknown>).error;
        if (typeof value === 'string' && value.trim()) return value;
    }
    return undefined;
};

/** HTTP methods that can be replayed without changing anything. */
const IDEMPOTENT_METHODS = new Set(['get', 'head', 'options']);

/**
 * Whether a failed request is worth retrying.
 *
 * Only idempotent methods, and only for failures a retry could actually fix:
 * a dropped connection, a proxy 502/503/504, or a 429. A 500 is deliberately
 * excluded — the backend answered, and answering again usually costs the user
 * time without changing the outcome.
 */
export const shouldRetry = (
    error: Pick<ApiError, 'kind' | 'status'>,
    method: string | undefined,
    attempt: number,
    maxAttempts: number
): boolean => {
    if (attempt >= maxAttempts) return false;
    if (!IDEMPOTENT_METHODS.has((method ?? 'get').toLowerCase())) return false;
    if (error.kind === 'canceled' || error.kind === 'auth' || error.kind === 'client') return false;
    if (error.kind === 'network' || error.kind === 'timeout') return true;
    return error.status === 429 || error.status === 502 || error.status === 503 || error.status === 504;
};

/** Exponential backoff with a cap, in milliseconds. */
export const retryDelayMs = (attempt: number) => Math.min(250 * 2 ** (attempt - 1), 2_000);
