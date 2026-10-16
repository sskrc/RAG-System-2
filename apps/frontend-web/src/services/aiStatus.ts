/**
 * How long the app waits for `/ai/status`.
 *
 * For an administrator the backend checks each AI service before it answers
 * (status_payload.rs: all at once, each giving up after 2 s), so one service
 * that does not answer makes the reply take those 2 s. Waiting the same 2 s
 * here lost the whole reply: the chat's model switcher disappeared and the
 * dashboard showed every AI service down, because one model row's server was
 * unreachable (chat-model-switcher-missing-2026-10-16.md). The test holds
 * this above the backend's checks. Once the backend stops checking inside
 * the request (ai-liveness-polling-2026-10-16.md), it can come down.
 */
export const AI_STATUS_TIMEOUT_MS = 5000;
