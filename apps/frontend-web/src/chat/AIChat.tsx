import React from 'react';
import Chat, { type AIChatProps } from './AIChatCore';

export type { AIChatProps };

/**
 * The AI chat: the conversation list, the thread and the composer. An app
 * may mount it more than once (a page of its own, a side panel), and each
 * mount reads its own turns. What it needs of the app around it (who is
 * signed in, and the pieces the app has: a viewer of its files, a picker of
 * a place, the jobs it follows) comes from the `ChatHost` it is mounted in
 * (chatHost.ts), and how it reaches its server from the `ChatTransport`.
 *
 * It keeps a layer of its own on `<body>` for its dialogs (chatLayer.ts) and
 * gives them the keyboard and the page behind them (ui/modalLayer.ts); the
 * `theme` it is given is the one it is in (README.md).
 *
 * This is the whole of what an app has of it: the component of AIChatCore.tsx
 * has one more prop, which only `<ai-chat>` gives.
 */
const AIChat: React.FC<AIChatProps> = (props) => <Chat {...props} />;

export default AIChat;
