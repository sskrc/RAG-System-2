// API mocks and scenarios for the AI chat screen (/chat): the session list
// and header, the capabilities guide, stored conversations whose messages
// exercise ToolTraceView / PresentedFiles / MessageAttachments, the composer
// tray (ComposerAttachments), the drop overlay, and two turns left streaming.
// Fixed data only: the page's Date and Math.random are frozen by screens.mjs.
//
// Shapes follow the frontend readers:
//   GET /api/fs/ai/chat/sessions          chatSessionsApi listChatSessions ({ sessions }); the first row opens
//   GET /api/fs/ai/chat/sessions/:id      fetchChatSession (StoredMessage rows, hydrated by hydrateStoredMessage)
//   GET /api/fs/ai/status                 AIChat fetchAiStatus (models.chat.available = endpoint rows)
//   GET /api/fs/ai/chat/sessions/:sid/attachments/:id attachment / figure bytes (served from samples/)
//   GET /api/fs/files/:uuid/thumbnail     Thumbnail of a presented file
//   GET /api/fs/files/:uuid               A finished job's output (FILES; drawn under the job's row)
//   GET /api/fs/jobs/:id                  useJobRows getJob (UserJob; finished jobs only, so nothing polls;
//                                         404: the server has no record of it)
//   GET /api/fs/ai/chat/search?q=         ChatSessionList search ({ hits })
//   POST /api/fs/ai/chat/uploads          uploadChatMedia (the dropped .mp3 is accepted, the .mp4 is held open)
//   GET /api/fs/ai/chat/uploads/:id       fetchChatUploadStatus
//   POST /api/fs/ai/chat                  answered in the page (window.fetch) with a stream that never ends,
//                                         because a CDP-fulfilled body always ends (the turn would finish).
//
// Page patches made by `act` (after load): the window.fetch above, and the
// 4.2 s / 7 s setTimeouts that hide the attachment and composer notices.
// Pictures are settled by walking the thread top to bottom (imagesSettled),
// so which lazy images and thumbnails loaded does not depend on timing.
//
// Legacy `msg.image` is not reachable: hydrateStoredMessage never sets it and
// a message sent from the composer always carries an `attachments` array.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluate, waitFor, sleep, makeInodes, byText, dblclick, key } from '../lib.mjs';

const SNAP = new URL('..', import.meta.url).pathname;
const sample = (f) => readFileSync(join(SNAP, 'samples', f));
const json = (o, status = 200) => ({ status, body: JSON.stringify(o) });
const T = 1760320000;

// --- fixtures served by the routes ----------------------------------------

const ATTACHMENTS = {
  'att-photo': ['photo-c.jpg', 'image/jpeg'],
  'att-chart': ['art.png', 'image/png'],
  'att-frame-1': ['face1.png', 'image/png'],
  'att-frame-2': ['face2.png', 'image/png'],
  'att-frame-3': ['face3.png', 'image/png'],
  'att-img-1': ['photo-a.png', 'image/png'],
  'att-img-2': ['photo-b.png', 'image/png'],
  'att-thumb-1': ['photo-a.png', 'image/png'],
  'att-thumb-2': ['photo-b.png', 'image/png'],
  'att-audio': ['tone-a.mp3', 'audio/mpeg'],
  'att-video': ['video-b.mp4', 'video/mp4'],
  'att-web-1': ['web-page.png', 'image/png'],
  'att-web-2': ['web-page.png', 'image/png'],
};
const UUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
// Thumbnails of presented files that are pictures or videos; every other uuid 404s (icon fallback).
const THUMBS = {
  [UUID(701)]: 'photo-a.png',
  [UUID(702)]: 'photo-b.png',
  [UUID(703)]: 'photo-c.jpg',
  [UUID(704)]: 'art.png',
  [UUID(705)]: 'face1.png',
  [UUID(721)]: 'face2.png',
};
// The files finished jobs made, by uuid.
const FILES = {
  [UUID(811)]: ['photo-a.png', 'image/png'],
  [UUID(812)]: ['tone-a.mp3', 'audio/mpeg'],
  [UUID(813)]: ['tone-b.mp3', 'audio/mpeg'],
  [UUID(814)]: ['art.png', 'image/png'],
};
const USER_JOBS = {
  'job-ok': { id: 'job-ok', kind: 'conversion', state: 'completed', error: null, progress: 100, stage: null, created_at: 1791900000,
    source_name: '会議-1013.mov', outputs: [{ name: '会議-1013.mp4', uuid: UUID(801), ready: true }], save_to_storage: true },
  'job-fail': { id: 'job-fail', kind: 'conversion', state: 'failed', error: 'codec not supported', progress: 40, stage: null, created_at: 1791900000,
    source_name: 'broken.avi', outputs: [{ name: 'broken.mp4', uuid: null, ready: false }], save_to_storage: true },
  'job-up': { id: 'job-up', kind: 'upscale', state: 'completed', error: null, progress: 100, stage: null, created_at: 1791900000,
    source_name: 'whiteboard.png', outputs: [{ name: 'whiteboard_x4.png', uuid: UUID(811), ready: true }], save_to_storage: true },
  'job-sep': { id: 'job-sep', kind: 'separation', state: 'completed', error: null, progress: 100, stage: null, created_at: 1791900000,
    source_name: '夕焼け.mp3', outputs: [{ name: '夕焼け_(Vocals).mp3', uuid: UUID(812), ready: true }, { name: '夕焼け_(Instrumental).mp3', uuid: UUID(813), ready: true }], save_to_storage: true },
  'job-gen': { id: 'job-gen', kind: 'image-generation', state: 'completed', error: null, progress: 100, stage: null, created_at: 1791900000,
    source_name: null, outputs: [{ name: '会議室のイメージ.png', uuid: UUID(814), ready: true }], save_to_storage: true },
};
const AI_STATUS = {
  voice_input: true,
  speech_output: true,
  models: {
    chat: {
      provider: 'ollama', model: 'qwen3:14b',
      available: [
        { id: 'row-qwen14', label: 'Qwen3 14B', service: 'ollama', provider: 'ollama', model: 'qwen3:14b', group: 'ローカル', chat_default: true },
        { id: 'row-qwen8', label: 'Qwen3 8B', service: 'ollama', provider: 'ollama', model: 'qwen3:8b', group: 'ローカル', chat_default: false },
        { id: 'row-api', label: 'GPT-4.1 mini', service: 'openai', provider: 'openai', model: 'gpt-4.1-mini', group: 'API', chat_default: false },
      ],
    },
  },
};

// F5 (ai-router-2026-11-01.md): the menu with bundles after the rows. A bundle
// is a set of rows the admin declared the same model; its entry carries the
// least its rows can do (api/ai_chat/provider.rs chat_model_rows).
const bundleEntry = (id, label, members, extra = {}) => ({
  id, label, service: 'bundle', provider: 'bundle', model: members[0], group: '', kind: 'bundle', members,
  chat_default: false, reachable: true, thinking: null, thinking_levels: [], thinking_level: null, images: null, context_length: null, ...extra,
});
const BUNDLE_STATUS = {
  ...AI_STATUS,
  models: {
    chat: {
      ...AI_STATUS.models.chat,
      available: [
        ...AI_STATUS.models.chat.available.map((row) => ({ ...row, kind: 'row', members: [], reachable: true, thinking: null, thinking_levels: [], thinking_level: null, images: null, context_length: null })),
        bundleEntry('bundle-qwen', 'Qwen3', ['row-qwen14', 'row-qwen8'], { images: false, thinking: 'toggle', context_length: 32768 }),
        bundleEntry('bundle-vision', 'Qwen3 画像つき', ['row-qwen8', 'row-api'], { images: true, thinking: 'none', context_length: null }),
      ],
    },
  },
};

const serveBytes = (buf, type, request) => {
  const range = request.headers.Range || request.headers.range;
  if (range) {
    const [, s, e] = /bytes=(\d+)-(\d*)/.exec(range) || [];
    const start = Number(s || 0);
    const end = e ? Math.min(Number(e), buf.length - 1) : buf.length - 1;
    return { status: 206, body: buf.subarray(start, end + 1), contentType: type,
      headers: [{ name: 'Content-Range', value: `bytes ${start}-${end}/${buf.length}` }, { name: 'Accept-Ranges', value: 'bytes' }] };
  }
  return { body: buf, contentType: type, headers: [{ name: 'Accept-Ranges', value: 'bytes' }] };
};

// --- conversations --------------------------------------------------------

const summaryOf = (id, title, extra = {}) => ({
  id, title, title_overridden: false, model_id: null, pinned: false,
  last_prompt_tokens: null, last_context_length: null,
  created_at: T, updated_at: T + 600, message_count: 2, preview: null, unread: false, ...extra,
});

/**
 * The thinking of every stored message, by message id: a conversation opens
 * with its length and last line only, and `.../messages/:id/details` answers
 * with the text (chat-history-light-2026-10-23.md).
 */
const THINKING_BY_MESSAGE = new Map();
const lastLine = (text) => text.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim()).pop() ?? null;

/** A stored conversation: `msgs` are { role, content, thinking?, ...MessageView fields }. */
const conversation = (id, title, msgs, extra = {}) => {
  const summary = summaryOf(id, title, { message_count: msgs.length, preview: (msgs[msgs.length - 1]?.content || '').replace(/[#*`>|$\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || null, ...extra });
  const messages = msgs.map((m, i) => {
    const messageId = `${id}-m${i + 1}`;
    if (m.thinking) THINKING_BY_MESSAGE.set(messageId, m.thinking);
    return {
      id: messageId, seq: i + 1, role: m.role, content: m.content ?? '',
      thinking_chars: m.thinking ? [...m.thinking].length : 0, thinking_tail: m.thinking ? lastLine(m.thinking) : null,
      ...(m.row_id ? { row_id: m.row_id } : {}),
      ...(m.versions ? { versions: m.versions } : {}),
      tool_trace: m.tool_trace ?? null, sources: m.sources ?? null,
      presented_files: m.presented_files ?? null, todos: m.todos ?? null,
      status: m.status ?? 'complete', created_at: T + i * 10, updated_at: T + i * 10,
      attachments: (m.attachments ?? []).map((a, j) => ({ position: j, truncated: false, preview: null, ...a })),
    };
  });
  return { summary, detail: { ...summary, messages, has_more: false } };
};
const U = (content, extra = {}) => ({ role: 'user', content, ...extra });
const A = (content, extra = {}) => ({ role: 'assistant', content, ...extra });

// Rows below the open conversation in every list.
const OTHER_SESSIONS = [
  summaryOf('s-pinned', '週次レポートの下書き', { pinned: true, preview: '先週の議事録から要点を 5 つにまとめました。' }),
  summaryOf('s-untitled', '', { preview: null, message_count: 0 }),
  summaryOf('s-long', 'とても長いタイトルの会話: 2026 年度の予算申請書類をまとめて比較し、差分を表にしてもらう', { preview: '予算申請書類の差分は次のとおりです。人件費が 12% 増えています。' }),
];

const MARKDOWN_ANSWER = `## 議事録の要約

10 月の定例は **3 件** の決定がありました。

1. 予算は 10 月 20 日に確定する
2. 次回は \`10/27\` に開く
3. 資料は [共有フォルダ](/docs) に置く

| 項目 | 担当 | 期限 |
| --- | --- | --- |
| 予算案 | 田中 | 10/20 |
| 議事録 | 佐藤 | 10/14 |

\`\`\`python
total = sum(item.cost for item in items)
print(f"合計: {total:,} 円")
\`\`\`

> 予算の数字は暫定です。
`;

const MATH_ANSWER = `面積は $\\int_0^1 x^2 \\, dx = \\frac{1}{3}$ です。一般には

$$
\\int_0^a x^n \\, dx = \\frac{a^{n+1}}{n+1}
$$

となります。`;

const THINKING = `質問は議事録の要約。\nまずフォルダを検索して、10 月分の議事録を探す。\n見つかったら決定事項だけを抜き出して、表にまとめる。`;

const basicConversation = (id, title, extra) => conversation(id, title, [
  U('docs フォルダの 10 月の議事録を要約して、決まったことを表にして'),
  A(MARKDOWN_ANSWER),
], extra);

// A conversation on a bundle: each answer names the row that took it (`row_id`).
const bundleConversation = conversation('c-bundle', '束で答えた会話', [
  U('docs フォルダの 10 月の議事録を要約して、決まったことを表にして'),
  A(MARKDOWN_ANSWER, { row_id: 'row-qwen14' }),
  U('もう少し短く'),
  A('3 件の決定は、予算・日程・担当です。', { row_id: 'row-qwen8' }),
], { model_id: 'bundle-qwen', last_prompt_tokens: 2100, last_context_length: 32768 });

const threadConversation = conversation('c-thread', '積分の計算と議事録', [
  U('x^2 を 0 から 1 まで積分すると？'),
  A(MATH_ANSWER, { thinking: `x^2 の原始関数は x^3/3。\n0 から 1 までなので 1/3。\n一般形も添える。` }),
  U('では 10 月の議事録をまとめて'),
  A(MARKDOWN_ANSWER, { thinking: THINKING }),
  U('もう少し詳しく'),
  A('', { status: 'stopped' }),
], { last_prompt_tokens: 7900, last_context_length: 8192 });

const DIFF_LONG = [
  '@@ -1,6 +1,7 @@',
  ' # 週次ミーティング',
  '-## 参加者',
  '+## 出席者',
  ' - 田中',
  ' - 佐藤',
  '+- 鈴木',
  '@@ -10,4 +11,4 @@',
  ' ## 決定事項',
  '-- 予算は来週決める',
  '+- 予算は 10 月 20 日に決める',
  ' - 次回は 10 月 27 日',
].join('\n');
const DIFF_SHORT = ['@@ -3,2 +3,2 @@', '-status: draft', '+status: final', ' owner: 田中'].join('\n');
const MCP_ARGUMENTS = JSON.stringify({
  owner: 'example', repo: 'rag-system', title: 'チャットの添付が消える',
  body: '再現手順:\n1. 画像を添付\n2. 送信\n3. 再読み込み', labels: ['bug', 'chat'], assignees: ['tester'], milestone: 3,
}, null, 2);

const traceConversation = conversation('c-trace', '議事録の集計とグラフ', [
  U('10 月の議事録から出席者数を数えてグラフにして。会議の録画からも様子を見て'),
  A('出席者数のグラフを作りました。平均は **4.2 人** です。録画の 0:12 と 0:45 の場面では 5 人が映っています。', {
    todos: [
      { id: 't1', content: '議事録を探す', status: 'completed', priority: 'high' },
      { id: 't2', content: '出席者数を数える', status: 'completed' },
      { id: 't3', content: 'グラフを作る', status: 'in_progress' },
      { id: 't4', content: '古い議事録も読む', status: 'cancelled' },
      { id: 't5', content: '録画の場面を確かめる', status: 'pending', priority: 'low' },
    ],
    thinking: `${THINKING}\n4 件のうち 1 件は古い。\n残りの 3 件を読む。\n出席者の行を数える。`,
    tool_trace: [
      { type: 'tool_start', tool: 'search_files', call_id: 'c1', step: 1, label: 'ファイル検索', detail: 'query="議事録 10月"' },
      { type: 'tool_result', tool: 'search_files', call_id: 'c1', step: 1, label: 'ファイル検索', detail: 'query="議事録 10月"', summary: '4 件見つかりました', duration_ms: 412, source_count: 4 },
      { type: 'tool_start', tool: 'list_files', call_id: 'c1b', step: 1, label: 'list_files', detail: '/docs/議事録' },
      { type: 'tool_result', tool: 'list_files', call_id: 'c1b', step: 1, label: 'list_files', summary: '2026-10-06.md\n2026-10-13.md\n2026-10-20.md\nold/', duration_ms: 25 },
      { type: 'tool_start', tool: 'read_file', call_id: 'c1c', step: 1, label: 'read_file', detail: '/docs/議事録/2026-10-06.md' },
      { type: 'tool_result', tool: 'read_file', call_id: 'c1c', step: 1, label: 'read_file', detail: '/docs/議事録/2026-10-06.md', summary: '出席: 4 人', duration_ms: 18 },
      { type: 'assistant_text', tool: 'assistant', label: 'アシスタント', step: 2, content: 'まず 3 件の議事録を読みます。' },
      { type: 'tool_start', tool: 'read_file', call_id: 'c2', step: 2, label: 'read_file', detail: '/docs/old/2025-10.md' },
      { type: 'tool_error', tool: 'read_file', call_id: 'c2', step: 2, label: 'read_file', detail: '/docs/old/2025-10.md', error: 'ファイルが見つかりません: /docs/old/2025-10.md', duration_ms: 35 },
      { type: 'assistant_text', tool: 'assistant', label: 'アシスタント', step: 3, content: '出席者は平均 4 人ほどでした。', discarded: 'unfinished_work' },
      { type: 'tool_start', tool: 'run_code', call_id: 'c3', step: 4, label: 'run_code', code: 'import matplotlib.pyplot as plt\nplt.bar(["10/6", "10/13", "10/20"], [4, 5, 4])\nplt.savefig("/workspace/out/chart.png")' },
      { type: 'tool_result', tool: 'run_code', call_id: 'c3', step: 4, label: 'run_code', duration_ms: 1830,
        code: 'import matplotlib.pyplot as plt\nplt.bar(["10/6", "10/13", "10/20"], [4, 5, 4])\nplt.savefig("/workspace/out/chart.png")',
        content: 'mean = 4.33\nmax = 5\nsaved chart.png',
        figures: [{ id: 'att-chart', name: 'chart.png', mime: 'image/png', size: 1555 }] },
      { type: 'tool_start', tool: 'video_frames', call_id: 'c4', step: 5, label: 'video_frames', detail: '/videos/定例-1013.mp4' },
      { type: 'tool_result', tool: 'video_frames', call_id: 'c4', step: 5, label: 'video_frames', detail: '/videos/定例-1013.mp4', summary: '3 枚の場面を取り出しました', duration_ms: 2210,
        figures: [
          { id: 'att-frame-1', name: 'frame_0012.png', mime: 'image/png', size: 506, seconds: 12, label: '0:12' },
          { id: 'att-frame-2', name: 'frame_0045.png', mime: 'image/png', size: 506, seconds: 45, label: '0:45' },
          { id: 'att-frame-3', name: 'frame_0120.png', mime: 'image/png', size: 506, seconds: 120, label: '2:00' },
        ] },
    ],
  }),
]);

const op = (id, kind, path, preview, extra = {}) => ({ operation_id: id, kind, target: { path }, preview, ...extra });
const opsConversation = conversation('c-ops', 'ファイル操作の確認', [
  U('議事録を直して、古いフォルダを消して、GitHub に issue も立てて'),
  A('3 つの操作の確認をお願いします。ほかの操作は済ませました。', {
    tool_trace: [
      { type: 'tool_result', tool: 'edit_file', call_id: 'o1', step: 1, label: 'edit_file', detail: '/docs/notes.md',
        pending_operation: op('op-1', 'edit_file_replace', '/docs/notes.md', { summary: 'notes.md の見出しと決定事項を直します', diff: DIFF_LONG, added_lines: 3, removed_lines: 2 }),
        operation_status: 'pending' },
      { type: 'tool_result', tool: 'mcp_call', call_id: 'o2', step: 1, label: 'github.create_issue',
        pending_operation: op('op-2', 'mcp_call', 'github.create_issue', { summary: 'GitHub に issue を 1 件作ります', arguments: MCP_ARGUMENTS }, { approval_key: 'mcp:github:create_issue' }),
        operation_status: 'pending' },
      { type: 'tool_result', tool: 'delete_file', call_id: 'o3', step: 1, label: 'delete_file', detail: '/docs/old',
        pending_operation: op('op-3', 'delete_file', '/docs/old', { summary: 'old フォルダ (12 件) を削除します' }),
        operation_status: 'pending' },
      { type: 'tool_result', tool: 'move_file', call_id: 'o4', step: 1, label: 'move_file', auto_approved: 'full_access',
        operation_result: { target: { path: '/docs/archive/2026-09.md' }, preview: { summary: '2026-09.md を archive へ移動しました' } },
        operation_status: 'executed' },
      { type: 'tool_result', tool: 'write_file', call_id: 'o5', step: 2, label: 'write_file', auto_approved: 'always',
        operation_result: { target: { path: '/docs/status.yaml' }, preview: { summary: 'status を final にしました', diff: DIFF_SHORT, added_lines: 1, removed_lines: 1 } },
        operation_status: 'executed' },
      { type: 'tool_result', tool: 'write_file', call_id: 'o6', step: 2, label: 'write_file',
        pending_operation: op('op-6', 'write_file', '/docs/draft.md', { summary: 'draft.md を新しく作ります' }),
        operation_status: 'rejected' },
      { type: 'tool_result', tool: 'copy_file', call_id: 'o7', step: 2, label: 'copy_file',
        pending_operation: op('op-7', 'copy_file', '/shared/minutes.md', { summary: 'minutes.md を shared にコピーします' }),
        operation_status: 'error', operation_error: '書き込み権限がありません (403)' },
      { type: 'tool_result', tool: 'create_directory', call_id: 'o8', step: 2, label: 'create_directory',
        pending_operation: op('op-8', 'create_directory', '/docs/2026-11', { summary: '2026-11 フォルダを作ります' }),
        operation_status: 'executing' },
      { type: 'subagent', tool: 'task', agent_id: 'a1', label: '議事録を読んで要点を返す', step: 3, call_id: 'o9', duration_ms: 5120,
        subagent: { description: '議事録を読んで要点を返す', agent: 'explore', model_id: 'row-qwen8', model_label: 'Qwen3 8B', status: 'done', steps: 3, tool_calls: 2,
          report: '要点は **3 つ** です。\n\n- 予算は 10/20 に確定\n- 次回は 10/27\n- 資料は共有フォルダ' },
        children: [
          { type: 'tool_start', tool: 'read_file', call_id: 'a1-1', agent_id: 'a1', label: 'read_file', detail: '/docs/2026-10-13.md' },
          { type: 'tool_result', tool: 'read_file', call_id: 'a1-1', agent_id: 'a1', label: 'read_file', detail: '/docs/2026-10-13.md', summary: '42 行', duration_ms: 18 },
          { type: 'tool_result', tool: 'edit_file', call_id: 'a1-2', agent_id: 'a1', label: 'edit_file', detail: '/docs/2026-10-13.md',
            pending_operation: op('op-a1', 'edit_file_replace', '/docs/2026-10-13.md', { summary: '誤字を 1 か所直します', diff: DIFF_SHORT, added_lines: 1, removed_lines: 1 }),
            operation_status: 'pending' },
        ] },
      { type: 'subagent', tool: 'task', agent_id: 'a2', label: '録画を調べる', step: 3, call_id: 'o10',
        subagent: { description: '録画を調べる', agent: 'explore', model_id: 'row-qwen8', model_label: 'Qwen3 8B', status: 'running' },
        children: [{ type: 'tool_start', tool: 'video_frames', call_id: 'a2-1', agent_id: 'a2', label: 'video_frames', detail: '/videos/定例-1013.mp4' }] },
      { type: 'subagent', tool: 'task', agent_id: 'a3', label: 'Web で調べる', step: 3, call_id: 'o11', duration_ms: 940,
        subagent: { description: 'Web で調べる', agent: 'general', model_id: 'row-api', model_label: 'GPT-4.1 mini', status: 'error', steps: 1, tool_calls: 0,
          error: 'モデルの応答がタイムアウトしました' },
        children: [] },
    ],
  }),
]);

// F4: the cards of an app's own tool (kind `host_tool`), drawn generically from
// `title`, `summary` and `preview`: a diff, markdown, JSON (the values of
// secret-looking keys hidden) and a long text folded. The last one names a
// kind of its own that nobody registered, so it is generic too.
const hostCard = (id, card, extra = {}) => ({
  type: 'tool_result', tool: 'notes_save', call_id: `h-${id}`, step: 1, label: card.title, content: '確認待ちです。',
  pending_operation: {
    operation_id: id, kind: 'host_tool', approval_key: `host:notes:${card.approval_key ?? 'notes_save'}`,
    target: { path: '', name: card.title }, preview: { summary: card.summary, warning: '' },
    card: { ...card, approval_key: `host:notes:${card.approval_key ?? 'notes_save'}` },
  },
  operation_status: 'pending', ...extra,
});
const LONG_NOTE = Array.from({ length: 20 }, (_, i) => `${i + 1}. 来週の準備: 項目 ${i + 1}`).join('\n');
const genericCardsConversation = conversation('c-generic-cards', 'アプリのツールの確認', [
  U('メモを直して、送って、保存して'),
  A('4 つの操作の確認をお願いします。', {
    tool_trace: [
      hostCard('hc-1', { title: 'メモを直す', summary: '買い物メモの 1 行を直します', approval_key: 'edit',
        preview: { format: 'diff', body: '--- a/買い物.md\n+++ b/買い物.md\n@@ -1,3 +1,3 @@\n # 買い物\n-牛乳\n+豆乳\n 卵' } }),
      hostCard('hc-2', { title: 'メモを共有する', summary: '議事録を 1 人に送ります', approval_key: 'share',
        preview: { format: 'markdown', body: '## 議事録\n\n- 予算は **10/20** に確定\n- 次回は 10/27\n\n`share` で送ります。' } }),
      hostCard('hc-3', { title: 'Webhook を呼ぶ', summary: '外部の URL に送ります', approval_key: 'hook',
        preview: { format: 'json', body: JSON.stringify({ url: 'https://example.com/hook', method: 'POST', api_key: 'sk-live-0123456789', headers: { Authorization: 'Bearer abcdef' }, body: { text: '終わりました' } }, null, 2) } }),
      hostCard('hc-4', { title: '準備の一覧を保存する', summary: '20 項目のメモを新しく作ります', approval_key: 'save', kind: 'note_save', fields: { id: 4 },
        preview: { format: 'text', body: LONG_NOTE } }),
    ],
  }),
]);

// The model's questions (chat-ask-user-2026-10-29.md): one answered on its
// card, one gone past with a message, and one still open with a choice, a
// choice of several and a place.
const question = (id, questions, extra = {}) => ({
  type: 'tool_result', tool: 'ask_user', call_id: `q-${id}`, step: 1, label: 'ask_user', detail: questions[0].question,
  pending_operation: { operation_id: id, kind: 'ask_user', arguments: { questions }, preview: { summary: questions[0].question } },
  operation_status: 'pending', ...extra,
});
const questionConversation = conversation('c-question', '動画の変換の確認', [
  U('動画をいい感じの形式に変換して保存して'),
  A('', {
    tool_trace: [
      question('q-1', [{ question: 'どの形式にしますか？', header: '形式', options: [{ label: 'MP4' }, { label: 'WebM' }] }],
        { operation_status: 'answered', question_answers: [{ question: 'どの形式にしますか？', selected: ['MP4'] }] }),
      question('q-2', [{ question: '画質はどうしますか？' }], { operation_status: 'skipped' }),
      question('q-3', [
        { question: '変換する動画はどれですか？', header: '対象', options: [
          { label: '/videos/定例-1013.mp4', description: '10/13 の定例・42 分' },
          { label: '/videos/定例-1020.mov', description: '10/20 の定例・38 分' },
        ] },
        { question: '何を残しますか？', options: [{ label: '音声' }, { label: '字幕' }, { label: 'チャプター' }], multi_select: true },
        { question: 'どこに保存しますか？', header: '保存先', pick: 'folder' },
      ]),
    ],
  }),
]);

const mediaConversation = conversation('c-media', '動画の変換と画像検索', [
  U('会議の録画を mp4 にして、YouTube の解説動画も保存して。写真は高解像度化、曲は声と伴奏に分けて。会議室の画像を作って、探して、曲も作って'),
  A('変換と保存を始めました。画像の候補は下のとおりです。', {
    tool_trace: [
      // The jobs as the server lists them (`chat_job`): kind, source, the first output.
      { type: 'tool_start', tool: 'ffmpeg_convert', call_id: 'm1', step: 1, label: 'ffmpeg_convert', detail: '/videos/定例-1020.mov → mp4' },
      { type: 'tool_result', tool: 'ffmpeg_convert', call_id: 'm1', step: 1, summary: '3 件の変換ジョブを登録しました', duration_ms: 96,
        jobs: [
          { job_id: 'job-ok', kind: 'conversion', source: '/videos/会議-1013.mov', output_name: '会議-1013.mp4', save_to_app: true },
          { job_id: 'job-fail', kind: 'conversion', source: '/videos/broken.avi', output_name: 'broken.mp4', save_to_app: true },
          { job_id: 'job-gone', kind: 'conversion', source: '/videos/とても長い名前の会議の録画ファイル-2026-10-06-午後の部.mkv', output_name: 'とても長い名前の会議の録画ファイル-2026-10-06-午後の部.mp4', save_to_app: true },
        ] },
      { type: 'tool_result', tool: 'yt_dlp_download', call_id: 'm3', step: 2, label: 'yt_dlp_download', detail: 'https://www.youtube.com/watch?v=example', summary: '2 件を一時ダウンロードにしました', duration_ms: 15400,
        uploaded_count: 2, save_to_app: false, download_ready: true, download_url: '/api/fs/ai/downloads/dl-1' },
      { type: 'tool_error', tool: 'yt_dlp_download', call_id: 'm4', step: 2, label: 'yt_dlp_download', detail: 'https://example.com/private', error: 'HTTP Error 403: Forbidden', duration_ms: 820 },
      { type: 'tool_result', tool: 'image_upscale', call_id: 'm5', step: 3, label: 'image_upscale', detail: '/photos/whiteboard.png', summary: '画像の高解像度化を開始しました。', duration_ms: 64,
        auto_approved: 'full_access', operation_result: { target: { path: '/photos/whiteboard_x4.png' } },
        jobs: [{ job_id: 'job-up', kind: 'upscale', source: '/photos/whiteboard.png', output_name: 'whiteboard_x4.png', save_to_app: true }] },
      { type: 'tool_result', tool: 'separate_audio', call_id: 'm8', step: 3, label: 'separate_audio', detail: '/music/夕焼け.mp3', summary: '音を分け始めました。', duration_ms: 51,
        auto_approved: 'full_access', operation_result: { target: { path: '/music' } },
        jobs: [{ job_id: 'job-sep', kind: 'separation', source: '/music/夕焼け.mp3', output_name: '夕焼け_(Vocals).mp3', save_to_app: true }] },
      { type: 'tool_result', tool: 'generate_image', call_id: 'm9', step: 4, label: 'generate_image', detail: '会議室, 朝の光', summary: '生成が終わりました (1 枚)。', duration_ms: 41200,
        auto_approved: 'full_access', operation_result: { target: { path: '/生成' } },
        jobs: [{ job_id: 'job-gen', kind: 'image-generation', source: '/生成', output_name: '会議室のイメージ.png', save_to_app: true }] },
      { type: 'tool_result', tool: 'generate_image', call_id: 'm10', step: 4, label: 'generate_image', detail: '会議室のレイアウト, 2 案', duration_ms: 38400,
        generated: [
          { id: 'att-img-1', name: 'レイアウト案-1.png', mime: 'image/png', size: 1280 },
          { id: 'att-img-2', name: 'レイアウト案-2.png', mime: 'image/png', size: 1310 },
        ] },
      { type: 'tool_result', tool: 'generate_music', call_id: 'm11', step: 4, label: 'generate_music', detail: 'city pop, female vocal', duration_ms: 93500,
        generated: [{ id: 'att-audio', name: '夕焼けの街.mp3', mime: 'audio/mpeg', size: 96801 }] },
      { type: 'tool_start', tool: 'media_transcript', call_id: 'm6', step: 5, label: 'media_transcript', detail: '/audio/定例-1013.m4a', progress: '文字起こし中 (経過 30 秒)' },
      { type: 'tool_start', tool: 'web_search', call_id: 'm7', step: 5, label: 'web_search', detail: '"会議室 レイアウト"' },
      { type: 'tool_result', tool: 'web_search', call_id: 'm7', step: 5, label: 'web_search', summary: '4 件', duration_ms: 1210,
        // As the server sends them (chat-ui-feedback-2026-10-29.md U7): the
        // thumbnails it fetched are filed in the conversation (`thumbnail_id`);
        // the ones it could not fetch have none and are not drawn.
        images: [
          { title: '会議室のレイアウト図', image_url: 'https://example.com/layout.png', thumbnail_url: 'https://example.com/layout_t.png', thumbnail_id: 'att-thumb-1', page_url: 'https://example.com/layout', engine: 'bing', category: 'images' },
          { title: 'ホワイトボードの写真', image_url: 'https://example.com/board.jpg', thumbnail_url: 'https://example.com/board_t.jpg', thumbnail_id: 'att-thumb-2', engine: 'google' },
          { title: '取れなかった画像 (描かない)', image_url: 'https://example.com/photo.jpg', thumbnail_url: 'https://example.com/thumb.jpg', page_url: 'https://example.com/photo', engine: 'duckduckgo', category: 'images' },
          { image_url: 'https://example.org/b.png', thumbnail_url: 'https://example.org/b.png', page_url: 'https://example.org/b' },
        ] },
    ],
  }),
]);

// A file of the app's as the backend writes its row (`app_file_row` of ai_chat/fs_helpers.rs): the
// chat's fields (`id`: the inode's number, `name`, `kind`, `size`, `place`, `note`) and the app's own
// (`uuid`, `content_version`, `path`). A path that did not resolve is no row at all.
let nextIno = 7000;
// `GET /v1/capabilities` of the chat server (section 7 of ai-chat's chat protocol), without the app token's id and name.
const CAPABILITIES = {
  server: { name: 'ai-chat', version: '0.2.0' },
  token: { rate_per_minute: 600, concurrency: 8, concurrency_per_user: 3, files_bytes: 2 ** 30, files_bytes_per_user: 2 ** 28, files_ttl_seconds: 3600, max_file_bytes: 2 ** 28, skip_confirmation: true },
  router: { state: 'up', checked_at: 1 },
  connections: [{ name: 'router', kind: 'ai_router', state: 'up', checked_at: 1 }],
  rows: [{ id: 'router/qwen3:14b', name: 'qwen3:14b', connection: 'router', label: 'Qwen3 14B', kind: 'row', state: 'up', external: false, context_length: 32768, images: true, tools: true }],
  services: [{ kind: 'whisper', state: 'up' }, { kind: 'upscale', state: 'up' }, { kind: 'separation', state: 'down' }, { kind: 'image-gen', state: 'up' }, { kind: 'music', state: 'unavailable' }, { kind: 'search', state: 'up' }],
  tools: {
    providers: { 'builtin:web': true, 'builtin:media': true, 'builtin:generate': true, 'builtin:code': true, 'builtin:agent': true },
    off: [],
    names: ['web_search', 'http_request', 'yt_dlp_info', 'yt_dlp_download', 'media_transcript', 'video_frames', 'ffmpeg_convert', 'image_upscale', 'generate_image', 'run_code', 'design_create', 'task', 'todo_write', 'ask_user'],
  },
  mcp_servers: [],
};

const pf = (path, uuid, { is_dir, ...extra } = {}) => ({
  id: String(++nextIno), name: path.split('/').pop(), place: path.split('/').slice(0, -1).join('/') || '/',
  uuid, content_version: 1, path, ...(is_dir ? { kind: 'folder' } : {}), ...extra,
});
const filesConversation = conversation('c-files', '写真と資料を探す', [
  U('2026 年の写真を見せて'),
  A('2026 フォルダの写真と動画です。', {
    presented_files: [
      pf('/photos/2026/海.png', UUID(701), { size: 9313 }),
      pf('/photos/2026/山.png', UUID(702), { size: 9867 }),
      pf('/photos/2026/街.jpg', UUID(703), { size: 40525 }),
      pf('/photos/2026/イラスト.png', UUID(704), { size: 1555 }),
      pf('/photos/2026/花火.mp4', UUID(705), { size: 59128 }),
      pf('/photos/2026/撮影メモ.pdf', UUID(706), { size: 20480 }),
    ],
  }),
  U('予算の資料と、関係する画像も'),
  A('資料は次のとおりです。', {
    presented_files: [
      pf('/docs/予算/2026-予算案.pdf', UUID(711), { note: '見つかった資料', size: 120000 }),
      pf('/docs/予算/説明メモ.md', UUID(712), { note: '見つかった資料', size: 2048 }),
      pf('/docs/予算/archive', UUID(713), { note: '見つかった資料', is_dir: true }),
      pf('/shared/とても長い名前の共有フォルダ/さらに深いフォルダ/2025-予算の比較表-最終版-修正済み.xlsx', UUID(714), { note: '見つかった資料', size: 64000 }),
      pf('/photos/2026/会議室.png', UUID(721), { note: '関係する画像', size: 506 }),
    ],
  }),
]);

// What an answer rests on (chat-answer-sources-2026-11-24.md): a hit as the
// backend writes its row (`as_app_file` of ai_chat/rag_search.rs): the file's
// id, name and folder, the part of it (`label`) and a passage (`excerpt`). Two
// hits in the minutes, one in a PDF's text, one in a file with a long name.
// The hits of one file share its id (the inode's number), as the backend's rows do.
const hitIds = new Map();
const hit = (path, uuid, unit, label, excerpt, place = {}) => {
  const row = pf(path, uuid);
  if (!hitIds.has(uuid)) hitIds.set(uuid, row.id);
  return { ...row, id: hitIds.get(uuid), source_key: `${uuid}:${unit}`, unit_index: unit, label, excerpt, relevance: 0.8, ...place };
};
const MINUTES = '/docs/会議/定例-1013.md';
const sourcesConversation = conversation('c-sources', '予算の決定事項', [
  U('10 月の定例で決まった予算のことを教えて'),
  A('10/13 の定例で、予算は **10/20 に確定** すると決まりました。人件費は前年より 12% 増えています。', {
    sources: [
      hit(MINUTES, UUID(731), 3, '本文', '決定事項: 予算は 10/20 に確定する。資料は共有フォルダに置く。出席者は田中、佐藤、鈴木、高橋の 4 人。', { line_start: 12, line_end: 30, at: '12〜30 行目' }),
      hit('/docs/予算/2026-予算案.pdf', UUID(732), 0, '本文', '人件費 前年比 +12% 設備費 前年比 -3% 合計 4,820 万円…', { page_start: 3, page_end: 3, at: '3 ページ' }),
      hit(MINUTES, UUID(731), 7, '本文', '次回は 10/27。予算の確定は 10/20 のメールで知らせる。', { line_start: 41, line_end: 52, at: '41〜52 行目' }),
      hit('/videos/定例-1013.mp4', UUID(734), 2, '動画文字起こし', '田中: では予算の件から始めます。確定は 20 日です。', { start_seconds: 83.4, end_seconds: 125, at: '1:23〜2:05' }),
      hit('/shared/とても長い名前の共有フォルダ/さらに深いフォルダ/2025-予算の比較表-最終版-修正済み.xlsx', UUID(733), 2, '本文', '2025 年度との比較: 人件費 +12%、外注費 +4%'),
    ],
  }),
]);

// The files the sources open, as the preview reads them (`metadata/uuid`, then
// the bytes): the minutes as a text of 60 lines, the plan as a PDF of any bytes
// (only the frame's address is looked at).
const MINUTES_TEXT = Array.from({ length: 60 }, (_, n) => `${n + 1} 行目: ${n === 11 ? '決定事項: 予算は 10/20 に確定する。' : '議事の記録'}`).join('\n');
const [minutesInode, planInode] = makeInodes([
  { name: '定例-1013.md', body: MINUTES_TEXT, file_uuid: UUID(731), mime: 'text/markdown' },
  { name: '2026-予算案.pdf', body: '%PDF-1.4\n', file_uuid: UUID(732), mime: 'application/pdf' },
], { startId: 7731 });
const sourceFileRoutes = (routes) => async (url, request) => {
  const p = url.pathname; let m;
  for (const inode of [minutesInode, planInode]) {
    if (p === `/api/fs/metadata/uuid/${inode.file_uuid}`) {
      const { __bytes, __rich, ...row } = inode;
      return json(row);
    }
    if ((m = p.match(/^\/api\/fs\/files\/([^/]+)$/)) && m[1] === inode.file_uuid) return serveBytes(inode.__bytes, inode.mime, request);
  }
  return routes(url, request);
};

const attachmentsConversation = conversation('c-attach', '添付ファイルの比較', [
  U('この 3 つを比べて', { attachments: [
    { id: 'att-photo', kind: 'image', name: '街.jpg', mime: 'image/jpeg', size: 40525 },
    { id: 'att-notes', kind: 'text', name: '議事録.md', mime: 'text/markdown', size: 4096, truncated: true,
      preview: '# 定例 10/13\n\n- 予算は 10/20 に確定\n- 次回は 10/27\n- 資料は共有フォルダに置く。出席者は田中、佐藤、鈴木、高橋の 4 人。欠席は 1 人。議題は予算、日程、資料の置き場所の 3 つ。' },
    { id: 'att-pdf', kind: 'document', name: '2026-予算案.pdf', mime: 'application/pdf', size: 120000 },
  ] }),
  A('写真は街の様子、議事録は 10/13 の定例、PDF は予算案です。予算案の数字は議事録の決定事項と合っています。'),
  U('この録音と動画を文字起こしして', { attachments: [
    { id: 'att-audio', kind: 'document', name: '定例-1013.mp3', mime: 'audio/mpeg', size: 96801 },
    { id: 'att-video', kind: 'document', name: '花火.mp4', mime: 'video/mp4', size: 5133 },
  ] }),
  A('録音は 2 分 3 秒、動画は音声がありませんでした。録音の文字起こしは次のとおりです。\n\n> 田中: では予算の件から始めます。'),
]);

const SEARCH_HITS = [
  { session_id: 's-long', title: OTHER_SESSIONS[2].title, updated_at: T + 600, message_id: 's-long-m2', seq: 2, role: 'assistant', snippet: '…予算申請書類の差分は次のとおりです。人件費が 12% 増えています…' },
  { session_id: 's-untitled', title: '', updated_at: T + 500, message_id: 's-untitled-m1', seq: 1, role: 'user', snippet: '来年度の予算の見積もりを作って' },
  { session_id: 'c-attach', title: '添付ファイルの比較', updated_at: T + 400, message_id: 'c-attach-m2', seq: 2, role: 'assistant', snippet: 'PDF は予算案です。予算案の数字は議事録の決定事項と合っています。' },
];

// The browser tools (browser-b1a-2026-11-20.md): pages opened and read, each
// call with the screen it left (browser_screen), and one call that found no page.
const WEB_URL = 'https://news.example.com/2026/11/open-dataset';
const webScreen = (id) => ({ url: WEB_URL, title: 'Researchers publish a new open dataset - Example News', screenshot_id: id });
const browserConversation = conversation('c-browser', 'ニュースのページを読む', [
  U('example.com のニュースのページを開いて、要点を 3 行で'),
  A('記事の要点は次の 3 つです。\n\n1. 新しいデータセットが公開された\n2. 利用の条件は記事の右の欄にある\n3. 作者への取材の記事が続く', {
    tool_trace: [
      { type: 'tool_start', tool: 'browser_navigate', call_id: 'b0', step: 1, label: 'browser_navigate', detail: WEB_URL },
      { type: 'tool_error', tool: 'browser_navigate', call_id: 'b0', step: 1, label: 'browser_navigate', detail: WEB_URL, error: 'ページが落ちました。もう一度呼ぶと新しいページで開き直します (開いていたページは失われました)。', duration_ms: 1200 },
      { type: 'tool_start', tool: 'browser_navigate', call_id: 'b1', step: 2, label: 'browser_navigate', detail: WEB_URL },
      { type: 'tool_result', tool: 'browser_navigate', call_id: 'b1', step: 2, label: 'browser_navigate', detail: WEB_URL, summary: 'Researchers publish a new open dataset', duration_ms: 3400, browser_screen: webScreen('att-web-1') },
      { type: 'tool_start', tool: 'browser_snapshot', call_id: 'b2', step: 3, label: 'browser_snapshot' },
      { type: 'tool_result', tool: 'browser_snapshot', call_id: 'b2', step: 3, label: 'browser_snapshot', summary: '要素 24 件・本文 1,830 字', duration_ms: 310 },
      { type: 'tool_start', tool: 'browser_scroll', call_id: 'b3', step: 4, label: 'browser_scroll', detail: 'down' },
      { type: 'tool_result', tool: 'browser_scroll', call_id: 'b3', step: 4, label: 'browser_scroll', detail: 'down', duration_ms: 420, browser_screen: webScreen('att-web-2') },
    ],
  }),
]);
// A design on A4 paper (design-canvas-paper-and-preview-2026-11-23.md P1): its sheets carry
// data-design-page, and its own background is the cream of the paper.
const DESIGN_PAGE = { id: 'att-design-a4', title: '見学会のご案内', size: 1200, source: null };
const designConversation = conversation('c-design', '見学会の案内', [
  U('見学会の案内を A4 で 2 枚'),
  A('A4 の 2 枚で作りました。表紙と会場までの道です。', {
    tool_trace: [
      { type: 'tool_start', tool: 'design_create', call_id: 'd1', step: 1, label: 'design_create' },
      { type: 'tool_result', tool: 'design_create', call_id: 'd1', step: 1, label: 'design_create', summary: '見学会のご案内', duration_ms: 900, simulation: DESIGN_PAGE },
    ],
  }),
  U('見出しをもう少し小さく'),
  A('見出しを 28pt にしました。', {
    tool_trace: [
      { type: 'tool_start', tool: 'design_update', call_id: 'd2', step: 1, label: 'design_update' },
      { type: 'tool_result', tool: 'design_update', call_id: 'd2', step: 1, label: 'design_update', summary: '見学会のご案内', duration_ms: 700, simulation: { ...DESIGN_PAGE, id: 'att-design-a4-v2', source: DESIGN_PAGE.id } },
    ],
  }),
]);
const designRoutes = (base, file = 'design-a4.html') => async (url, request) => {
  if (/\/attachments\/att-design-a4(-v2)?$/.test(url.pathname)) return { body: sample(file), contentType: 'text/html; charset=utf-8' };
  return base(url, request);
};

// The live view's socket (browser-server-chromium-2026-11-29.md), in place of the server's browser
// (which the harness does not run: it mocks HTTP, not sockets): the page's state, then one frame,
// the sample screen behind the four bytes of its CSS size.
const FAKE_LIVE_SOCKET = `(() => {
  const Real = window.WebSocket;
  class Live extends EventTarget {
    constructor(url) {
      super();
      if (!String(url).includes('/browser/live')) return new Real(url);
      this.url = String(url);
      this.readyState = 0;
      this.binaryType = 'blob';
      setTimeout(async () => {
        this.readyState = 1;
        if (this.onopen) this.onopen({});
        if (this.onmessage) this.onmessage({ data: JSON.stringify({ t: 'state', url: '${WEB_URL}', title: 'Researchers publish a new open dataset', loading: false }) });
        const shot = await (await fetch('/e2e-browser-screen.png')).arrayBuffer();
        const frame = new Uint8Array(4 + shot.byteLength);
        new DataView(frame.buffer).setUint16(0, 1024, true);
        new DataView(frame.buffer).setUint16(2, 768, true);
        frame.set(new Uint8Array(shot), 4);
        if (this.onmessage) this.onmessage({ data: frame.buffer });
      }, 50);
    }
    send() {}
    close() { this.readyState = 3; }
  }
  Live.CONNECTING = 0; Live.OPEN = 1; Live.CLOSING = 2; Live.CLOSED = 3;
  window.WebSocket = Live;
})();`;
const browserAppRoutes = (url) => {
  if (url.pathname === '/e2e-browser-screen.png') return { body: sample('web-page.png'), contentType: 'image/png' };
  return undefined;
};
const BROWSER_STATUS = { ...AI_STATUS, browser: true };
const liveShown = `(() => { const p = document.querySelector('aside[aria-label="ブラウザ画面"]'); const c = p && p.querySelector('canvas'); return !!c && c.width > 0 && !p.querySelector('[role="status"]'); })()`;

// --- routes ---------------------------------------------------------------

/**
 * `active` is the conversation that opens (first in the list). `hits` answers
 * the session search. Upload POSTs answer by file name (multipart body).
 */
// GET /api/fs/ai/chat/preferences (api/ai_chat_preferences.rs): the user's own
// instructions, and the text the model is given for them.
const CHAT_PREFERENCES = {
  custom_instructions: 'です・ます調で、結論を先に書いてください。',
  enabled: true,
  max_chars: 2000,
  prompt_section: '<user_instructions>\nです・ます調で、結論を先に書いてください。\n</user_instructions>',
};

const chatRoutes = ({ active, hits = [], status = AI_STATUS }) => async (url, request) => {
  const p = url.pathname; let m;
  // The chat opens on the first empty conversation of the list (a new one
  // otherwise, 05e41768), so the one these scenes show is listed as the empty
  // one it would reuse; its messages come with the detail below.
  if (p === '/api/fs/ai/chat/sessions' && request.method === 'GET') return json({ sessions: [{ ...active.summary, message_count: 0 }, ...OTHER_SESSIONS] });
  if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/([^/]+)$/)) && request.method === 'GET') {
    return decodeURIComponent(m[1]) === active.summary.id ? json(active.detail) : json({ error: 'not_found' }, 404);
  }
  if (/^\/api\/fs\/ai\/chat\/sessions\/[^/]+\/stream$/.test(p)) return { status: 204, body: '' };
  if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/[^/]+\/messages\/([^/]+)\/details$/))) {
    const text = THINKING_BY_MESSAGE.get(decodeURIComponent(m[1]));
    if (url.searchParams.get('part') === 'thinking') return json({ thinking: text ?? '', thinking_chars: text ? [...text].length : 0 });
    return json({ error: 'not_found' }, 404);
  }
  if (p === '/api/fs/ai/status') return json(status);
  // What a turn can do: the chat server's capabilities, as the backend passes them on (ai_chat/status_payload.rs).
  if (p === '/api/fs/ai/chat/capabilities') return json(CAPABILITIES);
  if (p === '/api/fs/ai/chat/preferences' && request.method === 'GET') return json(CHAT_PREFERENCES);
  if (p === '/api/fs/ai/chat/search') return json({ hits: (url.searchParams.get('q') || '').trim() ? hits : [] });
  if ((m = p.match(/^\/api\/fs\/ai\/chat\/sessions\/[^/]+\/attachments\/([^/]+)$/))) {
    const hit = ATTACHMENTS[decodeURIComponent(m[1])];
    return hit ? serveBytes(sample(hit[0]), hit[1], request) : json({ error: 'not_found' }, 404);
  }
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)\/thumbnail$/))) {
    const f = THUMBS[m[1]];
    return f ? { body: sample(f), contentType: f.endsWith('.jpg') ? 'image/jpeg' : 'image/png' } : json({ error: 'not_found' }, 404);
  }
  if ((m = p.match(/^\/api\/fs\/files\/([^/]+)$/)) && FILES[m[1]]) {
    const [file, type] = FILES[m[1]];
    return serveBytes(sample(file), type, request);
  }
  if ((m = p.match(/^\/api\/fs\/jobs\/([^/]+)$/))) {
    const job = USER_JOBS[decodeURIComponent(m[1])];
    return job ? json(job) : json({ error: 'not_found' }, 404);
  }
  if (p === '/api/fs/ai/chat/uploads' && request.method === 'POST') {
    // The video is left uploading (its chip shows the bar); the audio is accepted.
    if (/filename="[^"]*\.mp4"/.test(request.postData || '')) return 'hold';
    return json({ upload_id: 'up-audio', name: '定例-1020.mp3', mime: 'audio/mpeg', size: 4096, kind: 'audio', duration: 83, has_video: false });
  }
  if ((m = p.match(/^\/api\/fs\/ai\/chat\/uploads\/([^/]+)$/))) return json({ transcript: 'ready', chunks: 3, chars: 812 });
  return undefined;
};

// --- page actions ---------------------------------------------------------

/** Click through the DOM (no pointer left hovering anything). */
const jsClick = (cdp, expr) => evaluate(cdp, `(() => { const el = (${expr}); if (!el) throw new Error('no element: ' + ${JSON.stringify(expr.slice(0, 80))}); el.click(); return true; })()`);
const byButtonText = (text, scope = 'document') => `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
/** A line of the tool trace that opens, by the name it starts with (the time follows the name). */
const traceLineOf = (name) => `[...document.querySelectorAll('[data-row-key] button[aria-expanded]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(name)}))`;
/** A thinking line, the message's or the trace's. */
const THINKING_LINE = '[role=button][aria-label="Thinking"]';
const must = async (cdp, expr, what, timeout = 15000, detail) => {
  if (await waitFor(cdp, expr, timeout)) return;
  const state = detail ? await evaluate(cdp, detail).catch((e) => String(e)) : '';
  throw new Error(`not reached: ${what}${state ? ` (${JSON.stringify(state).slice(0, 600)})` : ''}`);
};
/**
 * Walk the thread from the top to the bottom so every lazy picture and
 * thumbnail has been near the viewport (which ones loaded would otherwise
 * depend on how early the first scroll-to-bottom ran), wait for them, and
 * leave the thread at the bottom, where it opens.
 */
const imagesSettled = async (cdp) => {
  const [height, view] = await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); return t ? [t.scrollHeight, t.clientHeight] : [0, 0]; })()`);
  for (let y = 0; y < height; y += Math.max(150, Math.floor(view / 2))) {
    await evaluate(cdp, `document.querySelector('[class*="_messageList_"]').scrollTop = ${y}`);
    await sleep(200);
  }
  // A thumbnail whose observer missed the walk (seen in about one run in four)
  // is brought into view on its own until it has asked for its picture.
  for (let round = 0; round < 5; round++) {
    const left = await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); const miss = t ? [...t.querySelectorAll('img.thumbnail-image:not([src])')] : []; if (miss[0]) miss[0].scrollIntoView({ block: 'nearest' }); for (let e = t && t.parentElement; e; e = e.parentElement) { e.scrollTop = 0; e.scrollLeft = 0; } return miss.length; })()`);
    if (!left) break;
    await sleep(400);
  }
  await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); if (t) t.scrollTop = t.scrollHeight; return true; })()`);
  await waitFor(cdp, `[...document.images].filter((i) => i.getAttribute('src')).every((i) => i.complete)`, 15000);
  await sleep(400);
  await evaluate(cdp, `(() => { const t = document.querySelector('[class*="_messageList_"]'); if (t) t.scrollTop = t.scrollHeight; return true; })()`);
};
const typeInto = async (cdp, selector, text) => {
  await evaluate(cdp, `document.querySelector(${JSON.stringify(selector)}).focus()`);
  await cdp.send('Input.insertText', { text });
};
const threadReady = (n) => `document.querySelectorAll('[data-row-key]').length >= ${n} && !!document.querySelector('li[class*="_rowActive_"]')`;

/**
 * Answer `POST /api/fs/ai/chat` in the page with `events` and keep the
 * stream open, so the turn stays "streaming" when the capture runs.
 */
const holdStreamWith = (events) => `(() => {
  const real = window.fetch.bind(window);
  const body = ${JSON.stringify(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''))};
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    if (method === 'POST' && /\\/api\\/fs\\/ai\\/chat$/.test(url.split('?')[0])) {
      const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); } });
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }));
    }
    return real(input, init);
  };
  return true;
})()`;
const sendWithStream = (text, events) => async (cdp) => {
  await evaluate(cdp, holdStreamWith(events));
  await typeInto(cdp, '[class*=composerInput]', text);
  await must(cdp, `!document.querySelector('.chat-ctl-send-button').disabled`, 'send enabled');
  await jsClick(cdp, `document.querySelector('.chat-ctl-send-button')`);
  await must(cdp, `!!document.querySelector('.chat-ctl-send-button-stop')`, 'turn streaming');
};

// Dropped on the chat (handleDrop): an image, a text file, a PDF, a
// recording that uploads, a video left uploading, and a binary it turns away.
const PHOTO_B64 = sample('photo.png').toString('base64');
const DROP_FILES = `(() => {
  const root = document.querySelector('[class*=chatHeader]').parentElement;
  const dt = new DataTransfer();
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const at = 1760000000000;
  dt.items.add(new File([bytes('${PHOTO_B64}')], 'スクリーンショット.png', { type: 'image/png', lastModified: at }));
  dt.items.add(new File(['# 議事録\\n\\n- 予算は 10/20 に確定\\n- 次回は 10/27\\n'], '議事録-1020.md', { type: 'text/markdown', lastModified: at }));
  dt.items.add(new File([new Uint8Array(20480)], '2026-予算案.pdf', { type: 'application/pdf', lastModified: at }));
  dt.items.add(new File([new Uint8Array(4096)], '定例-1020.mp3', { type: 'audio/mpeg', lastModified: at }));
  dt.items.add(new File([new Uint8Array(8192)], '会議の録画.mp4', { type: 'video/mp4', lastModified: at }));
  dt.items.add(new File([new Uint8Array([0, 1, 2, 3, 0, 0, 255, 254, 0, 7])], 'firmware.bin', { type: 'application/octet-stream', lastModified: at }));
  root.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return true;
})()`;
// The attachment notice hides itself after 4.2 s and the composer notice after
// 7 s, which would race the capture: those two timers are dropped.
const KEEP_NOTICES = `(() => {
  const st = window.setTimeout;
  window.setTimeout = function (fn, ms, ...rest) { return ms === 4200 || ms === 7000 ? 0 : st.call(window, fn, ms, ...rest); };
  return true;
})()`;
const DRAG_OVER = `(() => {
  const root = document.querySelector('[class*=chatHeader]').parentElement;
  const dt = new DataTransfer();
  dt.items.add(new File(['x'], 'メモ.txt', { type: 'text/plain', lastModified: 1760000000000 }));
  root.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return true;
})()`;

// --- scenarios ------------------------------------------------------------

const SHELL = { ai_processing_enabled: true };
const guideConversation = basicConversation('c-guide', '議事録の要約', { last_prompt_tokens: 6300, last_context_length: 8192 });

const STREAM_BASE = basicConversation('c-stream', '議事録の要約 (続き)', { last_prompt_tokens: 2100, last_context_length: 8192 });

// The file preview with the chat opened beside it (Ctrl+L).
const embeddedRoutes = () => {
  const inner = chatRoutes({ active: guideConversation });
  return async (url, request) => (/\/photos\/assets\/by-file\//.test(url.pathname) ? json({ error: 'not_found' }, 404) : inner(url, request));
};
const embeddedChat = async (cdp) => {
  await dblclick(cdp, byText('photo.png'));
  await must(cdp, `!!document.querySelector('.full-preview-card')`, 'preview open');
  await sleep(1000);
  await key(cdp, 'l', { code: 'KeyL', keyCode: 76, modifiers: 2 });
  await must(cdp, `!!document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`, 'chat panel open', 15000);
  await sleep(800);
};

export const chatScenarios = {
  // The design area with an A4 design (design-canvas-paper-and-preview-2026-11-23.md P1, P4):
  // the sheets lie on the desk with a shadow, the screen widths are not offered, and
  // beside the area the composer's send button stays inside its box.
  // An older design that only names its paper (`@page { size: A4 }`, no sheets marked):
  // the whole page is laid out at A4's width, on the desk (P1).
  'ch-design-sheet': {
    path: '/chat', shell: SHELL, routes: designRoutes(chatRoutes({ active: designConversation }), 'design-a4-sheet.html'), ready: threadReady(4),
    act: async (cdp) => {
      await must(cdp, `(() => { const f = document.querySelector('iframe[title="見学会のご案内"]'); return !!f && f.style.width === '794px' && !!document.querySelector('[data-paper="sheet"]'); })()`, 'the page at A4 width, on the desk',
        15000, `document.querySelector('iframe[title="見学会のご案内"]')?.style.cssText`);
      await sleep(500);
    },
  },
  // The design's page still on its way: the note is in the middle of the place the canvas fills.
  'ch-design-loading': {
    path: '/chat', shell: SHELL, ready: `document.body.innerText.includes('読み込んでいます…')`,
    routes: (url, request) => (/\/attachments\/att-design-a4(-v2)?$/.test(url.pathname) ? 'hold' : designRoutes(chatRoutes({ active: designConversation }))(url, request)),
  },
  'ch-design-paper': {
    path: '/chat', shell: SHELL, routes: designRoutes(chatRoutes({ active: designConversation })), ready: threadReady(4),
    act: async (cdp) => {
      await must(cdp, `(() => { const f = document.querySelector('iframe[title="見学会のご案内"]'); return !!f && !!f.contentDocument && !!f.contentDocument.getElementById('design-canvas-paper'); })()`, 'the sheets on the desk');
      await must(cdp, `document.querySelector('[role=group][aria-label="版を選ぶ"]')?.textContent.includes('版 2 / 2')`, 'the versions stepped');
      await must(cdp, `!!document.querySelector('[data-paper="pages"]') && !document.querySelector('[role=group][aria-label="表示の幅"]')`, 'paper, no screen widths',
        15000, `[document.querySelector('[data-paper]')?.dataset.paper, [...document.querySelectorAll('[role=group]')].map((g) => g.getAttribute('aria-label'))]`);
      // The stage scrolls through both sheets; the frame is as tall as they are and does not scroll itself (R2).
      await must(cdp, `(() => { const stage = document.querySelector('[data-paper="pages"]'); const f = document.querySelector('iframe[title="見学会のご案内"]'); const d = f.contentDocument.documentElement; return stage.scrollHeight > stage.clientHeight + 400 && parseFloat(f.style.height) > 2 * 1123 && d.scrollHeight <= d.clientHeight + 1; })()`, 'the stage scrolls, the frame does not',
        8000, `(() => { const stage = document.querySelector('[data-paper]'); const f = document.querySelector('iframe[title="見学会のご案内"]'); const d = f.contentDocument.documentElement; return [stage.scrollHeight, stage.clientHeight, f.style.height, d.scrollHeight, d.clientHeight]; })()`);
      const inside = `(() => { const shell = document.querySelector('[class*=composerShell]'); const bar = document.querySelector('[class*=composerBar]'); const last = bar && bar.lastElementChild; if (!shell || !last) return false; const s = shell.getBoundingClientRect(), b = last.getBoundingClientRect(); return b.right <= s.right + 0.5 && b.bottom <= s.bottom + 0.5; })()`;
      await must(cdp, inside, 'the send button inside the box', 5000, `(() => { const s = document.querySelector('[class*=composerShell]').getBoundingClientRect(); const b = document.querySelector('[class*=composerBar]').lastElementChild.getBoundingClientRect(); return { shell: [s.right, s.bottom, s.width], button: [b.right, b.bottom] }; })()`);
      await sleep(500);
    },
  },
  // Session column (active, pinned, untitled, long title; one row being renamed),
  // the capabilities guide with every section, a markdown answer, gauge at 76%.
  'ch-guide': {
    path: '/chat', shell: { ...SHELL, media_conversion_enabled: true, image_upscale_enabled: true },
    routes: chatRoutes({ active: guideConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, byButtonText('できること'));
      await must(cdp, `!!document.querySelector('[class*=capabilityGuide]')`, 'guide open');
      await jsClick(cdp, `[...document.querySelectorAll('li[class*="_row_"]')][1].querySelector('button[aria-label="名前を変える"]')`);
      await must(cdp, `!!document.querySelector('[class*=sessionRename] input')`, 'rename form');
      await imagesSettled(cdp);
    },
  },
  // The user's instructions, opened from the gear at the foot of the session column.
  'ch-instructions': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: guideConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, byButtonText('AI への指示'));
      await must(cdp, `document.querySelector('[role=dialog] textarea')?.value.includes('結論を先に')`, 'instructions dialog');
      await evaluate(cdp, `document.activeElement && document.activeElement.blur()`);
    },
  },
  // On a phone the column is a drawer; the gear is at its foot.
  'ch-instructions-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: guideConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, `document.querySelector('button[aria-label="会話の一覧"]')`);
      await must(cdp, `!!document.querySelector('[class*=sessionsOpen]')`, 'drawer open');
      await sleep(600);
    },
  },
  // Thinking on the message (one collapsed, one opened), KaTeX, a stopped
  // turn with nothing streamed, gauge at 96%, and the file drop overlay over
  // the thread.
  'ch-thread': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: threadConversation }), ready: threadReady(6),
    act: async (cdp) => {
      await must(cdp, `!!document.querySelector('.katex')`, 'katex');
      await jsClick(cdp, `[...document.querySelectorAll(${JSON.stringify(THINKING_LINE)})][1]`);
      // The text comes from the message's details when the card opens.
      await must(cdp, `document.querySelectorAll('${THINKING_LINE}[aria-expanded=true]').length === 1 && !document.querySelector('${THINKING_LINE}[aria-expanded=true] [class*="_spin_"]')`, 'thinking opened');
      await evaluate(cdp, DRAG_OVER);
      await must(cdp, `document.body.innerText.includes('ドロップ')`, 'drop overlay');
      await imagesSettled(cdp);
    },
  },
  // The stored thinking opened, a folded run of plain lines (opened, a
  // call's output opened), assistant text (plain + sent back), a failed
  // call, run_code with its source and output opened and a figure,
  // video_frames stills (buttons and a zoomable one), the todo list.
  'ch-trace': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: traceConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `!!document.querySelector('[class*=todoList]')`, 'todo list');
      await jsClick(cdp, `document.querySelector(${JSON.stringify(THINKING_LINE)})`);
      await must(cdp, `!!document.querySelector('${THINKING_LINE}[aria-expanded=true]') && !document.querySelector('${THINKING_LINE}[aria-expanded=true] [class*="_spin_"]')`, 'thinking opened');
      await jsClick(cdp, traceLineOf('ツールを 3 回使いました'));
      await jsClick(cdp, traceLineOf('フォルダの中を見る'));
      await jsClick(cdp, traceLineOf('コードを実行'));
      await must(cdp, `!!document.querySelector('[class*=codeSource]')`, 'code source');
      await imagesSettled(cdp);
    },
  },
  // Approval cards: pending edit (diff opened), pending MCP call (arguments
  // collapsed, always-allow), pending delete (warning), executing. Settled
  // operations are their lines: run by full access / always (one opened on
  // its diff), refused, failed. Sub-agents done (opened, with a nested
  // pending card and a report), running, failed (opened).
  // The model's questions: the open card with its choices, a choice of
  // several made, the folder button; the answered and the skipped one as lines.
  'ch-question': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: questionConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('fieldset').length === 3`, 'question card');
      await jsClick(cdp, byButtonText('字幕'));
      await must(cdp, `[...document.querySelectorAll('button[aria-pressed=true]')].some((b) => b.textContent.includes('字幕'))`, 'choice made');
    },
  },
  'ch-question-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: questionConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('fieldset').length === 3`, 'question card');
    },
  },
  // F4: an app's cards drawn generically (diff, markdown, JSON with secrets
  // hidden, a long text folded and then opened).
  'ch-generic-cards': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: genericCardsConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('[class*=operationCard]').length === 4`, 'four cards');
      await must(cdp, `!document.body.innerText.includes('sk-live-0123456789') && !document.body.innerText.includes('Bearer abcdef')`, 'secrets hidden');
      await jsClick(cdp, byButtonText('全部表示 (20 行)'));
      await must(cdp, `document.body.innerText.includes('項目 20')`, 'long text opened');
      await imagesSettled(cdp);
    },
  },
  'ch-generic-cards-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: genericCardsConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('[class*=operationCard]').length === 4`, 'four cards');
      await imagesSettled(cdp);
    },
  },
  'ch-ops': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: opsConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, byButtonText('全 12 行を表示'));
      await jsClick(cdp, traceLineOf('ファイルを書く'));
      await must(cdp, `[...document.querySelectorAll('[class*=codeDiff]')].some((d) => d.textContent.includes('status: final'))`, 'settled diff opened');
      await jsClick(cdp, `[...document.querySelectorAll('[class*="_subagentToggle_"]')][0]`);
      await jsClick(cdp, `[...document.querySelectorAll('[class*="_subagentToggle_"]')][2]`);
      await must(cdp, `document.querySelectorAll('[class*=subagentBody]').length === 2`, 'sub-agents opened');
      await imagesSettled(cdp);
    },
  },
  // Job rows by kind as the server lists them: conversions (completed,
  // failed, gone), an upscale, a separation and a generation saved to a
  // folder, each finished one with its pictures and sounds under it; two
  // images and a song kept in the chat; yt-dlp saved files and a failed
  // one; a running call with its progress line; image search results.
  'ch-media': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: mediaConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await must(cdp, `document.body.innerText.includes('完了') && document.body.innerText.includes('サーバーに記録がありません')`, 'job rows');
      // The finished jobs' pictures and sounds, and the generations kept in the chat.
      await must(cdp, `document.querySelectorAll('[data-row-key] audio').length === 3 && document.querySelectorAll('[data-row-key] img[alt="whiteboard_x4.png"], [data-row-key] img[alt="会議室のイメージ.png"]').length === 2`, 'job outputs');
      await imagesSettled(cdp);
    },
  },
  // What the answer rests on, folded (the files' names) and open (each file's
  // hits: its part and a passage) (chat-answer-sources-2026-11-24.md).
  'ch-sources': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: sourcesConversation }), ready: threadReady(2),
  },
  // A hit opens its file where it is: the PDF at its page (the browser's viewer
  // reads `#page=`), the minutes with the hit's first line selected.
  'ch-sources-opens-there': {
    path: '/chat', shell: SHELL, routes: sourceFileRoutes(chatRoutes({ active: sourcesConversation })), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, `document.querySelector('button[aria-expanded="false"][aria-label*="出典"]')`);
      await jsClick(cdp, `document.querySelector('button[title="3 ページ"]')`);
      await must(cdp, `!!document.querySelector('iframe[src$="#page=3"]')`, 'the PDF opened at its page', 15000, `[...document.querySelectorAll('iframe')].map((f) => f.getAttribute('src'))`);
      await key(cdp, 'Escape');
      await must(cdp, `!document.querySelector('iframe[src$="#page=3"]')`, 'the PDF closed', 5000);
      await jsClick(cdp, `document.querySelector('button[title="12〜30 行目"]')`);
      await must(cdp, `document.querySelector('.monaco-editor .active-line-number')?.textContent.trim() === '12' && !!document.querySelector('.monaco-editor .selected-text')`, 'the minutes opened with line 12 selected', 20000, `[document.querySelector('.monaco-editor .active-line-number')?.textContent, !!document.querySelector('.monaco-editor')]`);
    },
  },
  'ch-sources-open': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: sourcesConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, `document.querySelector('button[aria-expanded="false"][aria-label*="出典"]')`);
      await must(cdp, `document.querySelectorAll('ol > li').length === 4 && document.querySelectorAll('ol li ul li').length === 5`, 'the hits drawn under their files', 5000);
    },
  },
  // Presented files: a shared folder with picture/video tiles and a row, then
  // groups by note with rows in different folders (a folder, a file with no uuid).
  'ch-files': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: filesConversation }), ready: threadReady(4),
    act: async (cdp) => {
      await imagesSettled(cdp);
      await must(cdp, `document.querySelectorAll('.thumbnail-image.is-loaded').length === 6`, 'tile thumbnails', 15000, `[...document.querySelectorAll('.thumbnail-image')].map((i) => [i.className, i.getAttribute('src'), i.complete, i.naturalWidth, i.getBoundingClientRect().top|0])`);
    },
  },
  // Message attachments (image, truncated text, PDF, audio, video), the
  // session column searching ("予算": three hits with snippets), and the
  // composer notice for full access switched off by the admin (the default shell).
  'ch-attachments': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: attachmentsConversation, hits: SEARCH_HITS }), ready: threadReady(4),
    act: async (cdp) => {
      await evaluate(cdp, KEEP_NOTICES);
      await jsClick(cdp, `document.querySelector('.chat-ctl-mode-chip')`);
      await must(cdp, `!!document.querySelector('[class*=composerNotice]')`, 'composer notice');
      await typeInto(cdp, '[class*=sessionsSearch] input', '予算');
      await must(cdp, `document.querySelectorAll('[class*=sessionSnippet]').length === 3`, 'search hits');
      await must(cdp, `[...document.querySelectorAll('audio, video')].every((m) => m.readyState >= 1)`, 'media metadata');
      await evaluate(cdp, `document.activeElement && document.activeElement.blur()`);
      await imagesSettled(cdp);
    },
  },
  // F5: a conversation on a bundle. Each answer names the row that took it;
  // the model menu lists the rows, then the bundles apart under their heading
  // with the rows serving each and what it can do.
  'ch-model-menu-bundles': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: bundleConversation, status: BUNDLE_STATUS }), ready: threadReady(4),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('[class*=answerFooter]').length === 2`, 'answered-by lines');
      await jsClick(cdp, `document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`);
      // The bundle can switch thinking, so the chip opens on the thinking card; the model's name leads to the list.
      await must(cdp, `!!document.querySelector('[class*=modelMenu] button[aria-haspopup=menu]')`, 'thinking card');
      await jsClick(cdp, `document.querySelector('[class*=modelMenu] button[aria-haspopup=menu]')`);
      await must(cdp, `!!document.querySelector('[class*=modelMenu] [role=group]')`, 'bundle group');
      await imagesSettled(cdp);
    },
  },
  'ch-model-menu-bundles-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: bundleConversation, status: BUNDLE_STATUS }), ready: threadReady(4),
    act: async (cdp) => {
      await must(cdp, `document.querySelectorAll('[class*=answerFooter]').length === 2`, 'answered-by lines');
      await jsClick(cdp, `document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`);
      // The bundle can switch thinking, so the chip opens on the thinking card; the model's name leads to the list.
      await must(cdp, `!!document.querySelector('[class*=modelMenu] button[aria-haspopup=menu]')`, 'thinking card');
      await jsClick(cdp, `document.querySelector('[class*=modelMenu] button[aria-haspopup=menu]')`);
      await must(cdp, `!!document.querySelector('[class*=modelMenu] [role=group]')`, 'bundle group');
      await imagesSettled(cdp);
    },
  },
  // Composer tray: image, text, document, an uploaded + transcribed recording,
  // a video still uploading, the notice for a refused binary; full-access mode
  // and the model menu open.
  'ch-composer': {
    path: '/chat', shell: { ...SHELL, ai_chat_full_access_enabled: true }, routes: chatRoutes({ active: guideConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await evaluate(cdp, KEEP_NOTICES);
      await evaluate(cdp, DROP_FILES);
      await must(cdp, `document.body.innerText.includes('文字起こし済み') && document.body.innerText.includes('firmware.bin')`, 'chips + notice', 20000);
      await jsClick(cdp, `document.querySelector('.chat-ctl-mode-chip')`);
      await must(cdp, `!!document.querySelector('[class*=composerShellFull]')`, 'full access');
      await jsClick(cdp, `document.querySelector('button[class*="_chip_"][aria-haspopup="menu"]')`);
      await must(cdp, `!!document.querySelector('[class*=modelMenu]')`, 'model menu');
      await imagesSettled(cdp);
    },
  },
  // A turn waiting on the model download: italic stage line with percent,
  // spinner avatar, stop button (the model chip stays usable; the pick goes
  // with the next message).
  'ch-stream-status': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: STREAM_BASE }), ready: threadReady(2),
    act: async (cdp) => {
      await sendWithStream('続きを表にして', [
        { type: 'status', stage: 'model_downloading', completed: 1181116006, total: 2791728742 },
      ])(cdp);
      await must(cdp, `document.body.innerText.includes('モデルをダウンロード中... 42%')`, 'download stage');
      await imagesSettled(cdp);
    },
  },
  // A turn mid-way: todo with a spinning item, trace thinking, a finished call,
  // a running sub-agent with a child call, a call still running with its
  // progress line, and the answer's first tokens.
  'ch-stream-running': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: STREAM_BASE }), ready: threadReady(2),
    act: async (cdp) => {
      await sendWithStream('録音も文字起こしして、まとめ直して', [
        { type: 'session', session_id: 'c-stream', title: '議事録の要約 (続き)', user_seq: 3, assistant_seq: 4 },
        { type: 'context', prompt_tokens: 3400, context_length: 8192 },
        { type: 'todo', items: [
          { id: 't1', content: '議事録を探す', status: 'completed' },
          { id: 't2', content: '録音を文字起こしする', status: 'in_progress' },
          { id: 't3', content: '表にまとめ直す', status: 'pending' },
        ] },
        { type: 'thinking', step: 1, content: '録音を文字起こししてから、' },
        { type: 'thinking', step: 1, content: '議事録と突き合わせる。' },
        { type: 'tool_start', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="定例 録音"' },
        { type: 'tool_result', tool: 'search_files', call_id: 's1', step: 1, label: 'ファイル検索', detail: 'query="定例 録音"', summary: '1 件見つかりました', duration_ms: 230 },
        { type: 'subagent_start', agent_id: 'a1', description: '議事録を読む', agent: 'explore', model_id: 'row-qwen8', model_label: 'Qwen3 8B', step: 2 },
        { type: 'tool_start', tool: 'read_file', call_id: 'a1-1', agent_id: 'a1', agent_label: '議事録を読む', label: 'read_file', detail: '/docs/2026-10-20.md' },
        { type: 'tool_start', tool: 'transcribe_media', call_id: 't1', step: 2, label: 'transcribe_media', detail: '/audio/定例-1020.mp3' },
        { type: 'tool_progress', call_id: 't1', message: '文字起こし中 (経過 30 秒)' },
        { type: 'draft_token', step: 3, content: 'ここまでの' },
        { type: 'draft_token', step: 3, content: '結果をまとめます…' },
      ])(cdp);
      await must(cdp, `!!document.querySelector('[class*=toolProgressLine]') && !!document.querySelector('[class*=subagent][data-status=running]')`, 'running cards');
      await imagesSettled(cdp);
    },
  },
  // Phone width: the media trace (image results without titles, small badges)
  // with the session drawer open over it.
  // An empty conversation on a phone: the greeting is centred in the space
  // above the composer; laid over the whole panel it sat under the box
  // (chat-ui-feedback-2026-10-29.md U5).
  'ch-empty-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: conversation('c-empty', '', []) }),
    ready: `document.body.innerText.includes('お手伝い') && !!document.querySelector('[class*=composerFrame]')`,
    act: async (cdp) => {
      await must(cdp, `(() => { const text = [...document.querySelectorAll('[class*="_messageList_"] p')].find((p) => p.textContent.includes('お手伝い')); return text && text.getBoundingClientRect().bottom <= document.querySelector('[class*=composerFrame]').getBoundingClientRect().top; })()`, 'greeting above the composer');
    },
  },
  // The capabilities guide on a phone: at most part of the screen and
  // scrolling inside, with the conversation still under it (U5).
  'ch-guide-mobile': {
    path: '/chat', mobile: true, shell: { ...SHELL, media_conversion_enabled: true, image_upscale_enabled: true },
    routes: chatRoutes({ active: guideConversation }), ready: `document.querySelectorAll('[data-row-key]').length >= 2`,
    act: async (cdp) => {
      await jsClick(cdp, `document.querySelector('button[aria-label="できること"]')`);
      await must(cdp, `(() => { const g = document.querySelector('[class*=capabilityGuide]'); const c = document.querySelector('[class*=composerFrame]'); return g && g.scrollHeight > g.clientHeight && c.getBoundingClientRect().bottom <= window.innerHeight + 1 && document.querySelector('[class*="_messageList_"]').clientHeight > 100; })()`, 'guide scrolls, conversation stays');
    },
  },
  'ch-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: mediaConversation }), ready: `document.querySelectorAll('[data-row-key]').length >= 2`,
    act: async (cdp) => {
      await must(cdp, `document.body.innerText.includes('完了')`, 'job rows');
      await jsClick(cdp, `document.querySelector('[class*=headerSession]')`);
      await must(cdp, `!!document.querySelector('[class*=sessionsOpen]')`, 'drawer open');
      await imagesSettled(cdp);
    },
  },
  // Phone width, the browser tools: the calls with the screens they left. The
  // panel stays shut until a screen's card opens it (browser-mobile-ui-2026-11-21.md;
  // the header has no browser button, chat-header-no-panels-2026-11-30.md).
  'ch-browser-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: browserConversation }), ready: threadReady(2),
    act: imagesSettled,
  },
  // ...opened from a screen's card: the screens stepped through above the thread.
  'ch-browser-panel-mobile': {
    path: '/chat', mobile: true, shell: SHELL, routes: chatRoutes({ active: browserConversation }), ready: threadReady(2),
    act: async (cdp) => {
      await imagesSettled(cdp);
      await jsClick(cdp, `[...document.querySelectorAll('button[aria-label="ブラウザ欄で開く"]')].pop()`);
      await must(cdp, `(() => { const p = document.querySelector('aside[aria-label="ブラウザ画面"]'); const t = document.querySelector('[class*="_messageList_"]'); return p && p.querySelector('img') && p.getBoundingClientRect().bottom <= t.getBoundingClientRect().top + 1; })()`, 'panel open, above the thread and not over it');
      await sleep(600);
    },
  },
  // ...and the page live, where the server has the browser: opened from a screen's card, the
  // address bar above the page's frames (browser-server-chromium-2026-11-29.md).
  'ch-browser-live-mobile': {
    path: '/chat', mobile: true, shell: SHELL, init: FAKE_LIVE_SOCKET, routes: chatRoutes({ active: browserConversation, status: BROWSER_STATUS }), appRoutes: browserAppRoutes, ready: threadReady(2),
    act: async (cdp) => {
      await imagesSettled(cdp);
      await jsClick(cdp, `[...document.querySelectorAll('button[aria-label="ブラウザ欄で開く"]')].pop()`);
      await must(cdp, liveShown, 'the live page drawn');
      await sleep(600);
    },
  },
  // The same on a desktop: the panel beside the thread shows the conversation's screens, and its
  // "watch live" button the page itself.
  'ch-browser-live': {
    path: '/chat', shell: SHELL, init: FAKE_LIVE_SOCKET, routes: chatRoutes({ active: browserConversation, status: BROWSER_STATUS }), appRoutes: browserAppRoutes, ready: threadReady(2),
    act: async (cdp) => {
      await imagesSettled(cdp);
      await jsClick(cdp, `document.querySelector('button[aria-label="ライブで見る (操作もできます)"]')`);
      await must(cdp, liveShown, 'the live page drawn');
      await sleep(600);
    },
  },
  // Deleting a conversation: what goes with it, and what stays (feature-gaps-2026-12-28.md 50).
  'ch-session-delete': {
    path: '/chat', shell: SHELL, routes: chatRoutes({ active: basicConversation('c-basic', '議事録の要約') }), ready: threadReady(2),
    act: async (cdp) => {
      await jsClick(cdp, `document.querySelector('button[aria-label="この会話を削除"]')`);
      await must(cdp, `document.body.innerText.includes('フォルダに保存したものは残ります')`, 'the question');
      await sleep(500);
    },
  },
  // The files of the conversations, and what happens to them (feature-gaps-2026-12-28.md 50).
  'ch-files-page': {
    path: '/chat?view=files', shell: SHELL,
    routes: async (url, request) => (url.pathname === '/api/fs/ai/chat/files' ? json({ next: null, files: [
      { id: 'f-1', session_id: 'c-basic', session_title: '議事録の要約', name: '予算の推移.png', mime: 'image/png', kind: 'image', size: 48210, created_at: 1791900000, origin: 'made' },
      { id: 'f-2', session_id: 'c-basic', session_title: '議事録の要約', name: '定例-1013.md', mime: 'text/markdown', kind: 'document', size: 2120, created_at: 1791890000, origin: 'uploaded' },
    ] }) : chatRoutes({ active: basicConversation('c-basic', '議事録の要約') })(url, request)),
    ready: `document.body.innerText.includes('定例-1013.md')`,
    act: async () => sleep(500),
  },
  // Another version asked for while the words typed on this one are not kept (feature-gaps-2026-12-28.md 48).
  'ch-design-leave': {
    path: '/chat', shell: SHELL, routes: designRoutes(chatRoutes({ active: designConversation })), ready: threadReady(4),
    act: async (cdp) => {
      const doc = `document.querySelector('iframe[title="見学会のご案内"]')?.contentDocument`;
      // It opens running; typing on it is the canvas's.
      await must(cdp, `!!document.querySelector('button[aria-label="文字を直接直す"]')`, 'the design area');
      await jsClick(cdp, `document.querySelector('button[aria-label="文字を直接直す"]')`);
      await must(cdp, `!!${doc}?.querySelector('h1')`, 'the page drawn');
      await sleep(600);
      const at = await evaluate(cdp, `(() => { const e = document.querySelector('iframe[title="見学会のご案内"]'); const f = e.getBoundingClientRect(); const h = ${doc}.querySelector('h1').getBoundingClientRect(); const s = f.width / e.offsetWidth; return { x: f.left + (h.left + 20) * s, y: f.top + (h.top + h.height / 2) * s }; })()`);
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
      await must(cdp, `${doc}.querySelector('h1').isContentEditable`, 'the words being typed over');
      await cdp.send('Input.insertText', { text: '新しい' });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await must(cdp, `document.body.innerText.includes('文字 1 件')`, 'one change');
      await jsClick(cdp, `document.querySelector('[role=group][aria-label="版を選ぶ"] button')`);
      await must(cdp, `!!document.querySelector('[role=dialog], [role=alertdialog]')`, 'the question');
      await sleep(500);
    },
  },
  // The editor's Ctrl+L chat: the file preview with the chat beside it. The
  // conversation list is a drawer at every width, closed until the header's
  // title button opens it (the second scene).
  'ch-embedded': {
    path: '/', inodesByParent: { 1: makeInodes([{ name: 'photo.png', path: join(SNAP, 'samples', 'photo-a.png') }]) },
    shell: SHELL, routes: embeddedRoutes(),
    ready: `!!(${byText('photo.png')})`,
    act: embeddedChat,
  },
  'ch-embedded-drawer': {
    path: '/', inodesByParent: { 1: makeInodes([{ name: 'photo.png', path: join(SNAP, 'samples', 'photo-a.png') }]) },
    shell: SHELL, routes: embeddedRoutes(),
    ready: `!!(${byText('photo.png')})`,
    act: async (cdp) => {
      await embeddedChat(cdp);
      await jsClick(cdp, `document.querySelector('button[aria-label="会話の一覧"]')`);
      await sleep(800);
    },
  },
};

export { CAPABILITIES, filesConversation, opsConversation, chatRoutes, conversation, traceConversation, threadConversation, basicConversation, U, A, AI_STATUS, OTHER_SESSIONS, holdStreamWith, MARKDOWN_ANSWER };
