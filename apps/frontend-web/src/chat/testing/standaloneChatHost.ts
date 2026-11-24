import type { ChatHost } from '../chatHost';

/**
 * The `ChatHost` of an app that says nothing of itself, for the tests: nobody
 * signed in, full access allowed, no card kinds or tools of its own, and none
 * of the app's pieces (`ChatHost`: no viewer, picker, jobs …). The app builds
 * its own host; the tests build on this one (`fakeChatHost`) and add the piece
 * they look at (github-issues-2-13-2026-11-24.md A28).
 *
 * No tools of its own (a call of a tool the chat does not know is drawn plainly).
 * No `simulationPage` (the chat does not offer to run a simulation, says so,
 * and shows the source) and no card kinds of its own (every card is drawn
 * generically).
 */
export const standaloneChatHost: ChatHost = {
    user: null,
    fullAccessEnabled: true,
    cardKinds: {},
    tools: {},
};
