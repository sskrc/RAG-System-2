// Made from apps/backend-rs/server/src/admin.rs and policy.rs by the test
// `the_frontend_types_of_the_admin_api_are_generated`. Not to be edited: in
// apps/backend-rs run `AI_CHAT_WRITE_GENERATED=1 cargo test -p ai-chat-server --lib -- the_frontend_types_of_the_admin_api` and commit it.

import type { ConnectionKind, ConnectionState } from './capabilities.generated';

export type Policy = { 
/**
 * The connections (`[[connections]] name`) the token's turns may call a
 * model through, in the order a turn's `model` is looked for in them. None
 * by default: a token just made calls no model. An external API's
 * connection carries what a turn holds out of the operator's network, so it
 * is never had unless named here (chat-product-split-2026-11-07.md section 3).
 */
connections: Array<string>, 
/**
 * How many of the token's turns run at once (a decision's turn too): one
 * more is refused at its start (`429 too_many_running`), never in its middle.
 * Kept at or below the `interactive` calls the bound AI-Router token may have
 * at once, the turns do not wait for each other's calls (a task's children
 * call at once too, and wait for a place among the token's calls).
 */
concurrency: number, 
/**
 * How many of those one end user's turns may be (a short token's, and the
 * app's that name the user): no more than `concurrency`. Not written: 2, or
 * `concurrency` when that is less ([`Policy::user_concurrency`]), so one
 * user's screen does not take every place of the app's other users. The
 * token's own turns (no end user named) are held to `concurrency` alone.
 */
concurrency_per_user?: number | null, 
/**
 * The built-in tools the token's turns may have (step 2 of section 3): a
 * built-in provider it does not name is off, so a token just made has none.
 */
tools: { providers: { [key in string]?: boolean }, tools: { [key in string]?: boolean } }, 
/**
 * The MCP servers of this machine (`[harness.mcp_servers]`) the token's
 * turns may use.
 */
mcp_servers: Array<string>, 
/**
 * Whether the token's caller may have the turn run what asks first
 * without a click: `approval_mode: full`, and the keys of `always_allow`.
 * Not by default: whether to trust a caller with that is the operator's
 * choice for each token (ai-router-security-review-2026-11-01.md RS-2). A
 * request for it from a token without it is refused by code.
 */
skip_confirmation: boolean, 
/**
 * How many short tokens one end user of the app may have that have not
 * ended (RS-9). The short tokens come with C5.
 */
session_tokens_per_user: number, 
/**
 * The origins (`https://app.example.com`) a page may call from; none by
 * default.
 */
cors_origins: Array<string>, 
/**
 * How many turns the token may start in a minute (a decision's turn too).
 */
rate_per_minute: number, 
/**
 * How much the token may keep in the chat's files (`files`), in bytes, all its
 * end users together; 0 is none.
 */
files_bytes: number, 
/**
 * How much one end user the caller names may keep of that, in bytes: no
 * more than `files_bytes`. Not written: as much as the token (one user may
 * use up the token's room). A short token's narrowing makes it smaller for
 * its user (C5).
 */
files_bytes_per_user?: number | null, 
/**
 * How long a file of the chat is kept, from when it was kept.
 */
files_ttl_seconds: number, 
/**
 * Whether the token may read and change what the chat server holds (the
 * admin's API and screen, P3). Not for an app.
 */
admin: boolean, };

export type Danger = "admin" | "skip_confirmation" | "external_connections" | "builtin_code" | "builtin_web" | "mcp_servers" | "cors_origins" | "files_bytes" | "files_ttl_seconds" | "router_token";

export type AdminBinding = { state: ConnectionState, 
/**
 * When it last answered (milliseconds since the epoch), if ever.
 */
checked_at: number | null, };

export type AdminFilesUse = { 
/**
 * As the room counts them: each copy of a holder once.
 */
bytes: number, files: number, 
/**
 * The token itself and the end users that keep a file.
 */
holders: number, };

export type AdminToken = { id: string, name: string, 
/**
 * Milliseconds since the epoch.
 */
created_at: number, revoked_at: number | null, 
/**
 * When a request last came with it or a short token of it (milliseconds; noted at each request, written to
 * `chat.db` once a minute); none: never.
 */
last_used_at: number | null, policy: Policy, 
/**
 * Whether an AI-Router token is bound to it.
 */
router_bound: boolean, 
/**
 * What the round last heard of AI-Router for its binding: a live token's
 * that may use AI-Router. Looking does not make the round ask it.
 */
router: AdminBinding | null, 
/**
 * Its turns that run now (its short tokens' too), and for how many end users.
 */
running: number, running_users: number, 
/**
 * Its short tokens that have not ended, and for how many end users.
 */
short_tokens: number, short_token_users: number, files: AdminFilesUse, };

export type AdminTokens = { 
/**
 * Oldest first.
 */
tokens: Array<AdminToken>, 
/**
 * The most live tokens there may be.
 */
live_most: number, };

export type AdminCreateToken = { 
/**
 * 1 to 64 characters, not written as a token's id is.
 */
name: string, 
/**
 * None: `{}`, a token given nothing.
 */
policy?: Policy, 
/**
 * The AI-Router token to bind it to. Never shown again. Binding one needs `confirm: ["router_token"]`, as `PUT …/router-token` does:
 * that token's policy decides whether the turns go out (its `external_providers`).
 */
router_token?: string, 
/**
 * What the policy gives anew, and the binding to an AI-Router token, that the admin confirms.
 */
confirm?: Array<Danger>, };

export type AdminMadeToken = { token: AdminToken, 
/**
 * Shown once: the server keeps only its hash.
 */
secret: string, };

export type AdminSetPolicy = { policy: Policy, 
/**
 * What the new policy gives anew that the admin confirms.
 */
confirm?: Array<Danger>, };

export type AdminSetRouterToken = { 
/**
 * Never shown again.
 */
router_token: string, 
/**
 * `["router_token"]`: the admin confirms that the token's turns go to
 * AI-Router under the new token's policy (whose `external_providers` may send
 * them out).
 */
confirm?: Array<Danger>, };

export type AdminTokenAnswer = { token: AdminToken, };

export type AdminRevoked = { token: AdminToken, stopped: number, };

export type AdminRouter = { 
/**
 * Its origin (`shown_origin`).
 */
url: string, poll_seconds: number, stale_seconds: number, };

export type AdminModel = { 
/**
 * What a turn's `model` names it by.
 */
id: string, 
/**
 * The API's name of it.
 */
model: string, label: string | null, };

export type AdminTokenRef = { id: string, name: string, 
/**
 * AI-Router's connection: what the round heard of the token's binding.
 */
binding: AdminBinding | null, };

export type AdminConnection = { name: string, kind: ConnectionKind, 
/**
 * An external API's URL, as shown (`shown_origin`).
 */
url: string | null, 
/**
 * Whether a key was read for it.
 */
key: boolean, confirm_reads: boolean, 
/**
 * What a turn holds is sent out of the operator's network.
 */
external: boolean, models: Array<AdminModel>, 
/**
 * An external API's, as its round heard it; AI-Router's is each token's (`tokens`).
 */
state: ConnectionState | null, checked_at: number | null, 
/**
 * The live tokens whose policy names it.
 */
tokens: Array<AdminTokenRef>, };

export type AdminConnections = { router: AdminRouter | null, connections: Array<AdminConnection>, };

export type AdminMcpState = "listed" | "failed" | "waiting" | "off";

export type AdminMcpServer = { name: string, state: AdminMcpState, 
/**
 * `stdio`, `streamable_http` or `sse`.
 */
transport: string | null, 
/**
 * A stdio server's program: the last part of its path.
 */
program: string | null, 
/**
 * An HTTP server's scheme, host and port.
 */
origin: string | null, 
/**
 * A stdio server's `network`: `true` reaches the public web through the chat server's
 * egress proxy and nothing else; `false` runs with no network at all. Always `false`
 * for an HTTP server, which is no child of ours (its requests are the chat server's,
 * through the same proxy).
 */
network: boolean, 
/**
 * How many arguments the program is given (their values are not shown).
 */
args: number, 
/**
 * The names of what it is given in its environment and its requests' headers (their values are not shown).
 */
env: Array<string>, headers: Array<string>, allow_tools: Array<string>, deny_tools: Array<string>, require_approval: boolean, auto_approve: Array<string>, 
/**
 * The tools of its last list, by the names a turn is offered them.
 */
tools: Array<string>, 
/**
 * Why the last list failed, its URLs and the values of the definition taken out.
 */
error: string | null, 
/**
 * The live tokens whose policy lists it.
 */
tokens: Array<AdminTokenRef>, };

export type AdminMcp = { 
/**
 * Whether the machine has any MCP server the harness can start.
 */
enabled: boolean, servers: Array<AdminMcpServer>, };

export type AdminTokenFiles = { id: string, name: string, revoked: boolean, held: AdminFilesUse, 
/**
 * The policy's room for all its end users, for one of them, and how long a file is kept.
 */
files_bytes: number, files_bytes_per_user: number, files_ttl_seconds: number, };

export type AdminFiles = { 
/**
 * What the whole store may hold (`[files] total_mb`), and what it holds.
 */
total_bytes: number, held_bytes: number, 
/**
 * One file at most (`max_file_mb`), and one token's files (`files_per_token`).
 */
max_file_bytes: number, files_per_token: number, 
/**
 * The tokens that hold a file or are given room for one.
 */
tokens: Array<AdminTokenFiles>, };

export type AdminSetting = { 
/**
 * `server`, `router`, `turns`, `harness`, `harness.sandbox`, `harness.trace`, `files`.
 */
section: string, key: string, value: string | number | boolean | null, };

export type AdminServer = { name: string, version: string, 
/**
 * Milliseconds since the epoch, and the time of the answer.
 */
started_at: number, now: number, };

export type AdminTurns = { running: number, 
/**
 * `[turns] max_running`.
 */
max_running: number, 
/**
 * The tokens that run one.
 */
tokens: number, };

export type AdminTokenCounts = { live: number, revoked: number, admins: number, live_most: number, };

export type AdminMachine = { 
/**
 * `[turns] code_sandbox`, and whether the sandbox broker said lately that a run can start.
 */
code_sandbox: boolean, runs_code: boolean, http_request: boolean, yt_dlp: boolean, 
/**
 * Whether ffmpeg and yt-dlp run confined (a root server with the converter's user): their tools are offered only then.
 */
media_confined: boolean, 
/**
 * Whether a picture a caller gives a turn is shown to the model (the child that copies it, I1).
 */
pictures: boolean, 
/**
 * `[harness] web_search`, and the machine's own SearXNG (as shown) when it names one.
 */
web_search: boolean, searxng: string | null, 
/**
 * The MCP servers the harness can start.
 */
mcp_servers: number, };

export type AdminStatus = { server: AdminServer, turns: AdminTurns, tokens: AdminTokenCounts, machine: AdminMachine, 
/**
 * The file's settings, read only: what the server read at its start.
 */
settings: Array<AdminSetting>, };
