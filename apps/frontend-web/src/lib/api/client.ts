import axios, {
    type AxiosError,
    type AxiosInstance,
    type AxiosRequestConfig,
    type AxiosResponse,
} from 'axios';
import {
    ApiError,
    classifyStatus,
    extractCode,
    extractMessage,
    retryDelayMs,
    shouldRetry,
} from './errors';

/**
 * The HTTP client the app talks through.
 *
 * A dedicated axios instance rather than the global default, so that:
 *
 * - the retry and error-normalizing interceptors are scoped to our own calls
 *   and cannot surprise a third-party library that also uses axios;
 * - `UserContext`'s sign-in redirect has one hook to attach to instead of a
 *   global interceptor that also sees requests it should not act on;
 * - every rejection is an `ApiError` with a `kind`, so callers stop
 *   re-deriving "was that a 401, a 500, or the network" from
 *   `error.response?.status`.
 *
 * Cancellation is plain `AbortSignal` — pass `{ signal }` like any fetch.
 */

const DEFAULT_MAX_ATTEMPTS = 3;

/** Requests that should never be retried or redirected on, whatever happens. */
const NO_REDIRECT_PREFIXES = ['/api/auth/'];

export interface ApiRequestConfig extends AxiosRequestConfig {
    /**
     * Total attempts for an idempotent request, including the first.
     * 1 disables retrying. Non-idempotent methods are never retried
     * regardless.
     */
    maxAttempts?: number;
    /**
     * Do not treat a 401/403 as "the session ended". For calls that check a
     * credential the user just typed, where a refusal is about that password
     * and must show up as an error in the form rather than send the whole
     * page to the sign-in screen (PA-244).
     */
    skipAuthRedirect?: boolean;
}

const toApiError = (error: unknown): ApiError => {
    if (error instanceof ApiError) return error;

    if (axios.isCancel(error)) {
        const cancelled = error as AxiosError;
        return new ApiError({
            kind: 'canceled',
            message: cancelled.message || 'Request canceled',
            url: cancelled.config?.url,
            method: cancelled.config?.method,
            cause: error,
        });
    }

    if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        const kind = error.code === 'ECONNABORTED' && !status ? 'timeout' : classifyStatus(status);
        const detail = extractMessage(error.response?.data, '') || undefined;
        return new ApiError({
            kind,
            status,
            code: extractCode(error.response?.data),
            message: detail ?? (error.message || 'Request failed'),
            detail,
            url: error.config?.url,
            method: error.config?.method,
            cause: error,
        });
    }

    return new ApiError({
        kind: 'network',
        message: error instanceof Error ? error.message : String(error),
        cause: error,
    });
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A request made with `responseType: 'blob'` gets its error body as a Blob
 * too. Read it, so the backend's message reaches the ApiError instead of
 * every caller unwrapping the Blob itself.
 */
const readBlobErrorBody = async (error: unknown) => {
    if (!axios.isAxiosError(error) || !error.response || !(error.response.data instanceof Blob)) return;
    try {
        const text = await error.response.data.text();
        error.response.data = text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text;
    } catch {
        // Keep the Blob: the message falls back to the transport's wording.
    }
};

const isExemptFromRedirect = (url: string | undefined) =>
    Boolean(url && NO_REDIRECT_PREFIXES.some((prefix) => url.includes(prefix)));

const createInstance = (): AxiosInstance => {
    const instance = axios.create();

    instance.interceptors.response.use(
        (response) => response,
        async (rawError: unknown) => {
            await readBlobErrorBody(rawError);
            const apiError = toApiError(rawError);
            const config = axios.isAxiosError(rawError)
                ? (rawError.config as (ApiRequestConfig & { __attempt?: number }) | undefined)
                : undefined;

            if (config) {
                const attempt = (config.__attempt ?? 1);
                const maxAttempts = config.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
                if (shouldRetry(apiError, config.method, attempt, maxAttempts)) {
                    await sleep(retryDelayMs(attempt));
                    return instance.request({ ...config, __attempt: attempt + 1 } as ApiRequestConfig);
                }
            }

            if (apiError.isAuthFailure && !isExemptFromRedirect(apiError.url) && !config?.skipAuthRedirect) {
                // First registered handler wins: the redirect must fire once,
                // not once per in-flight request.
                for (const handler of authFailureHandlers) {
                    handler(apiError);
                    break;
                }
            }

            throw apiError;
        }
    );

    return instance;
};

type AuthFailureHandler = (error: ApiError) => void;
const authFailureHandlers = new Set<AuthFailureHandler>();

/**
 * Called once when a request comes back 401/403.
 *
 * `UserContext` registers the sign-in redirect here. Kept as a registration
 * rather than a hard-coded redirect so that a share-link visitor — who is
 * *expected* to be unauthenticated — can simply not register one.
 */
export const onAuthFailure = (handler: AuthFailureHandler): (() => void) => {
    authFailureHandlers.add(handler);
    return () => authFailureHandlers.delete(handler);
};

export const apiClient = createInstance();

/** `axios.get` and friends, but rejecting with `ApiError`. */
export const apiGet = <T>(url: string, config?: ApiRequestConfig): Promise<AxiosResponse<T>> =>
    apiClient.get<T>(url, config);
export const apiPost = <T>(url: string, data?: unknown, config?: ApiRequestConfig) =>
    apiClient.post<T>(url, data, config);
export const apiPut = <T>(url: string, data?: unknown, config?: ApiRequestConfig) =>
    apiClient.put<T>(url, data, config);
export const apiPatch = <T>(url: string, data?: unknown, config?: ApiRequestConfig) =>
    apiClient.patch<T>(url, data, config);
export const apiDelete = <T>(url: string, config?: ApiRequestConfig) =>
    apiClient.delete<T>(url, config);

/**
 * `fetch`, with the same error shape as the axios calls above.
 *
 * Kept for the cases axios is the wrong tool for: streaming responses,
 * `EventSource`-adjacent reads, `Range` requests and anything that wants the
 * raw `Response`. Those were 78 bare `fetch` calls, each with its own idea of
 * what a failure looks like — usually `if (!res.ok) throw new Error(...)`,
 * which loses the status and the backend's message.
 *
 * Returns the `Response` on success and throws `ApiError` otherwise, so a
 * caller can `catch (e) { if (isApiError(e) && e.isOffline) ... }` exactly as
 * with the axios calls.
 */
export const apiFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    let response: Response;
    try {
        response = await fetch(url, init);
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
            throw new ApiError({ kind: 'canceled', message: 'Request canceled', url, cause: error });
        }
        throw new ApiError({
            kind: 'network',
            message: error instanceof Error ? error.message : String(error),
            url,
            method: init?.method,
            cause: error,
        });
    }

    if (response.ok) return response;

    // Read the body for a message, but never let that failure mask the real
    // one — a streaming endpoint may have no readable body at all.
    let body: unknown = null;
    try {
        const text = await response.clone().text();
        body = text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text;
    } catch {
        body = null;
    }

    const detail = extractMessage(body, '') || undefined;
    const apiError = new ApiError({
        kind: classifyStatus(response.status),
        status: response.status,
        code: extractCode(body),
        message: detail ?? `${response.status} ${response.statusText}`,
        detail,
        url,
        method: init?.method,
    });

    if (apiError.isAuthFailure && !isExemptFromRedirect(url)) {
        for (const handler of authFailureHandlers) {
            handler(apiError);
            break;
        }
    }

    throw apiError;
};

/**
 * `apiFetch` for resources that are allowed to be missing.
 *
 * Several viewers resolve optional companion files — a texture next to a
 * model, a symbol library next to a schematic, an album-art sidecar — and
 * treat "not there" as an ordinary outcome rather than an error. Making them
 * catch an `ApiError` to express that would be worse than the `if (!res.ok)`
 * they had; this keeps the intent readable.
 *
 * Returns `null` for any failure the request could survive. A cancellation
 * still throws, because a cancelled request has no answer to give and its
 * caller is usually unmounting.
 */
export const apiFetchOptional = async (
    url: string,
    init?: RequestInit
): Promise<Response | null> => {
    try {
        return await apiFetch(url, init);
    } catch (error) {
        if (error instanceof ApiError && error.kind === 'canceled') throw error;
        return null;
    }
};
