/** What a queued task is about, for its row: a path, a name or an id of its payload. */
export const queueTaskTarget = (payload: unknown): string => {
    if (!payload || typeof payload !== 'object') return 'N/A';
    const { path, filename, uuid } = payload as { path?: string; filename?: string; uuid?: string };
    return path || filename || uuid || 'N/A';
};
