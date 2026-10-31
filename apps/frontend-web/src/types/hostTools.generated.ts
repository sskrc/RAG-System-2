// Made from apps/backend-rs/src/ai_chat/host_tools.rs by its test
// `the_frontend_types_are_generated_from_the_card`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type CardFormat = "diff" | "markdown" | "json" | "text";

export type CardPreview = { format: CardFormat, body: string, };

export type ApprovalCard = { title: string, summary: string, preview?: CardPreview, 
/**
 * What "always allow" is remembered by. Left out, it is the tool.
 */
approval_key?: string, 
/**
 * The app's own kind of card.
 */
kind?: string, };

export type HostApproval = "none" | "always" | "after_read";

export type HostToolSpec = { 
/**
 * What the model calls it. Not a name of a built-in tool.
 */
name: string, description: string, 
/**
 * JSON Schema of the arguments (an object).
 */
input_schema: unknown, approval: HostApproval, 
/**
 * A call brings in what the user can see: it counts as a read for
 * `after_read` and for the web search's card, and on a row that
 * confirms reads it is a card.
 */
reads: boolean, 
/**
 * The app makes the card's content (`Preview`). Otherwise the turn makes
 * a card of the arguments and calls `Execute` alone.
 */
preview: boolean, 
/**
 * Named in one line, its definition loaded when the model asks
 * (`tool_search`): for the tools a turn seldom needs.
 */
defer: boolean, 
/**
 * The name the screen shows for a call.
 */
display?: string, };

export type HostPhase = "preview" | "execute";

export type HostToolCall = { 
/**
 * The model's call. Its `Preview` and its `Execute` carry the same one.
 */
call_id: string, name: string, arguments: unknown, phase: HostPhase, 
/**
 * What `Preview` answered, given back to `Execute` of an approved card.
 */
operation_ref?: string, };

export type HostToolOutcome = { "status": "preview", card: ApprovalCard, operation_ref?: string, } | { "status": "done", content: string, summary?: string, } | { "status": "failed", message: string, retryable: boolean, };
