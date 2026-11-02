import type { ChatCardKinds } from '@rag-system/chat-ui/chatHost';
import { CHAT_TOOLS } from '@rag-system/ai-types/chatTools';
import { FILE_TOOLS } from '../../types/fileTools.generated';
import OperationCardBody from './OperationCardBody';

/**
 * The kinds of card RAG-System draws itself (`ChatHost.cardKinds`): the
 * operations its server makes. The kind of an operation is the name of the
 * tool that made it, except for the ones below, which the server names for
 * what is asked of the user (a read passed on to a model, a search, a
 * delegation) or for a call it makes on the user's behalf (MCP, HTTP).
 */
const OTHER_KINDS = [
    'mcp_call',
    'read_tool',
    'web_search',
    'http_request',
    'task_delegate',
    'code_sandbox_save',
];

export const RAG_CARD_KINDS: ChatCardKinds = Object.fromEntries(
    [...Object.keys(FILE_TOOLS), ...Object.keys(CHAT_TOOLS), ...OTHER_KINDS].map((kind) => [kind, OperationCardBody]),
);
