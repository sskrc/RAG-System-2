import type { AxiosResponse } from 'axios';
import { apiClient } from './client';

/**
 * The reads every page starts with, asked for beside the page's code rather
 * than by the component that waits for that code
 * (performance-2026-12-26.md). The component takes the answer the first time
 * it asks; every later read of it is an ordinary one.
 */
const waiting = new Map<string, Promise<AxiosResponse>>();

export const askEarly = (url: string) => {
    if (waiting.has(url)) return;
    const answer = apiClient.get(url);
    // The one that takes it reads the failure. Until then it is nobody's.
    answer.catch(() => undefined);
    waiting.set(url, answer);
};

/** The answer asked for early, once; otherwise a read of its own. */
export const takeEarly = (url: string): Promise<AxiosResponse> => {
    const answer = waiting.get(url);
    if (!answer) return apiClient.get(url);
    waiting.delete(url);
    return answer;
};
