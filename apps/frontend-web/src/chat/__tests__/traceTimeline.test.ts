import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import ja from '../locales/ja.json';
import { CHAT_TOOLS } from '../types/chatTools.generated';
import type { ToolTraceItem } from '../chatTypes';
import { awaitsUser, callEntries, durationText, foldRuns, isPlainLine, operationStatus, runSummary, toolLabel, type TimelineEntry } from '../traceTimeline';

const start = (tool: string, callId: string, extra: Partial<ToolTraceItem> = {}): ToolTraceItem => ({ type: 'tool_start', tool, call_id: callId, label: tool, ...extra });
const result = (tool: string, callId: string, extra: Partial<ToolTraceItem> = {}): ToolTraceItem => ({ type: 'tool_result', tool, call_id: callId, ...extra });
const failure = (tool: string, callId: string, error: string): ToolTraceItem => ({ type: 'tool_error', tool, call_id: callId, error });
const thinking = (content: string): ToolTraceItem => ({ type: 'thinking', tool: 'thinking', content });

const kinds = (entries: TimelineEntry[]) => entries.map((entry) => (entry.kind === 'run' ? `run(${entry.entries.length})` : `${entry.kind}:${entry.index}`));

describe('one line per call', () => {
    it('draws a settled call once, with the arguments line of its start', () => {
        const entries = callEntries([
            start('read_file', 'c1', { detail: '/docs/a.md' }),
            result('read_file', 'c1', { summary: '42 行', duration_ms: 18 }),
        ]);
        expect(kinds(entries)).toEqual(['call:1']);
        const [line] = entries;
        expect(line.kind === 'call' && line.trace).toMatchObject({ type: 'tool_result', label: 'read_file', detail: '/docs/a.md', summary: '42 行' });
    });

    it('does not draw the harness loading a tool (`tool_search`) that succeeded, and draws one that failed', () => {
        expect(kinds(callEntries([start('tool_search', 'c1'), result('tool_search', 'c1', { duration_ms: 0 }), start('list_files', 'c2'), result('list_files', 'c2')]))).toEqual(['call:3']);
        expect(kinds(callEntries([start('tool_search', 'c1'), failure('tool_search', 'c1', 'no such tool')]))).toEqual(['call:1']);
    });

    it('keeps a call that is still running as its start', () => {
        expect(kinds(callEntries([start('web_search', 'c1'), thinking('待つ')]))).toEqual(['call:0', 'item:1']);
    });

    it('keeps the code a result did not repeat', () => {
        const [line] = callEntries([start('run_code', 'c1', { code: 'print(1)' }), result('run_code', 'c1', { content: '1' })]);
        expect(line.kind === 'call' && line.trace.code).toBe('print(1)');
    });

    it('leaves a task call to the cards of its sub-agents', () => {
        const entries = callEntries([
            start('task', 't1'),
            { type: 'subagent', tool: 'task', agent_id: 'a1', call_id: 't1' },
            result('task', 't1', { summary: '報告' }),
        ]);
        expect(kinds(entries)).toEqual(['item:1']);
        // A stored trace keeps no sub-agent cards: the call is its own line.
        expect(kinds(callEntries([start('task', 't1'), result('task', 't1')]))).toEqual(['call:1']);
    });
});

describe('folding runs of plain lines', () => {
    const plainRun = [
        thinking('探す'),
        start('search_files', 'c1'), result('search_files', 'c1', { duration_ms: 400 }),
        thinking('読む'),
        start('read_file', 'c2'), failure('read_file', 'c2', 'ありません'),
    ];

    it('folds three or more plain lines with two calls among them into one', () => {
        const entries = foldRuns(callEntries([...plainRun, { type: 'assistant_text', tool: 'assistant', content: '答え' }]), false);
        expect(kinds(entries)).toEqual(['run(4)', 'item:6']);
        const [run] = entries;
        expect(run.kind === 'run' && run.index).toBe(0);
    });

    it('stops a run at a line that shows something', () => {
        const entries = foldRuns(callEntries([
            ...plainRun,
            start('run_code', 'c3'), result('run_code', 'c3', { figures: [{ id: 'f1', name: 'chart.png', mime: 'image/png', size: 1 }] }),
            thinking('まとめる'),
        ]), false);
        expect(kinds(entries)).toEqual(['run(4)', 'call:7', 'item:8']);
    });

    // chat-large-tool-files-2026-11-25.md: the line that says a made file did not
    // come into the conversation stays in sight, after the call that made it.
    it('never folds the line of the files the turn took in, or could not', () => {
        const entries = foldRuns(callEntries([
            ...plainRun,
            start('list_files', 'c3'), result('list_files', 'c3'),
            failure('files', 'files-lost-t1', 'download.webm を置けませんでした'),
        ]), false);
        expect(kinds(entries)).toEqual(['run(5)', 'call:8']);
    });

    // chat-context-compaction-2026-12-13.md: the summary of the conversation's older
    // part stands on its own line, under the label the server gave it.
    it('never folds the line of the summary the turn made, and names it as the server did', () => {
        const summary: ToolTraceItem = { type: 'tool_result', tool: 'compact_history', label: '会話の要約', call_id: 'compact-t1', step: 0, content: '- 表を作った' };
        const entries = foldRuns(callEntries([summary, ...plainRun]), false);
        expect(kinds(entries)[0]).toBe('call:0');
        expect(toolLabel('compact_history', {}, 'ja', (key) => key)).toBeNull();
    });

    it('does not fold fewer than two calls, or fewer than three lines', () => {
        expect(kinds(foldRuns(callEntries([thinking('一'), thinking('二'), thinking('三')]), false))).toEqual(['item:0', 'item:1', 'item:2']);
        expect(kinds(foldRuns(callEntries([thinking('一'), result('list_files', 'c1'), thinking('二')]), false))).toEqual(['item:0', 'call:1', 'item:2']);
        expect(kinds(foldRuns(callEntries([result('list_files', 'c1'), result('read_file', 'c2')]), false))).toEqual(['call:0', 'call:1']);
    });

    it('leaves the run at the end open while the turn streams', () => {
        const traces = [...plainRun, { type: 'assistant_text', tool: 'assistant', content: '途中' } as ToolTraceItem, ...plainRun];
        expect(kinds(foldRuns(callEntries(traces), true))).toEqual(['run(4)', 'item:6', 'item:7', 'call:9', 'item:10', 'call:12']);
        expect(kinds(foldRuns(callEntries(traces), false))).toEqual(['run(4)', 'item:6', 'run(4)']);
    });

    it('does not fold a call with a job, a card or a picture', () => {
        const entries = callEntries([
            result('ffmpeg_convert', 'c1'),
            result('write_file', 'c2', { pending_operation: { operation_id: 'op', kind: 'write_file' } }),
            result('video_frames', 'c3', { figures: [{ id: 'f', name: 'f.png', mime: 'image/png', size: 1 }] }),
        ]);
        expect(kinds(foldRuns(entries, false))).toEqual(['call:0', 'call:1', 'call:2']);
    });

    it('says how many calls, how many failed, which tools and how long', () => {
        const [run] = foldRuns(callEntries(plainRun), false);
        if (run.kind !== 'run') throw new Error('not folded');
        const summary = runSummary(run.entries);
        expect({ ...summary, tools: summary.tools.map((trace) => trace.tool) }).toEqual({ calls: 2, failed: 1, tools: ['search_files', 'read_file'], durationMs: 400 });
    });
});

describe('operations', () => {
    const op = { operation_id: 'op', kind: 'write_file' };
    const line = (trace: ToolTraceItem): TimelineEntry => ({ kind: 'call', trace, index: 0 });

    it('reads where an operation stands, a card only while it waits for the user', () => {
        expect(operationStatus(result('read_file', 'c'))).toBeUndefined();
        expect(operationStatus(result('write_file', 'c', { pending_operation: op }))).toBe('pending');
        expect(operationStatus(result('write_file', 'c', { operation_result: {} }))).toBe('executed');
        expect(operationStatus(result('write_file', 'c', { operation_error: '403' }))).toBe('error');
        expect(operationStatus(result('write_file', 'c', { pending_operation: op, operation_status: 'rejected' }))).toBe('rejected');
        expect(['pending', 'executing', 'executed', 'rejected', 'error', undefined].map((status) => awaitsUser(status as never)))
            .toEqual([true, true, false, false, false, false]);
    });

    it('folds an operation that ran, and keeps one waiting, refused or failed in sight', () => {
        expect(isPlainLine(line(result('write_file', 'c', { auto_approved: 'full_access', operation_result: {} })))).toBe(true);
        expect(isPlainLine(line(result('write_file', 'c', { pending_operation: op })))).toBe(false);
        expect(isPlainLine(line(result('write_file', 'c', { pending_operation: op, operation_status: 'rejected' })))).toBe(false);
        expect(isPlainLine(line(result('write_file', 'c', { pending_operation: op, operation_status: 'error', operation_error: '403' })))).toBe(false);
    });

    // chat-product-split-2026-11-07.md G9: an app that follows no jobs is shown none, so a call's jobs keep its line in sight only where they are drawn.
    it('keeps a call that started jobs in sight only where its jobs are drawn', () => {
        const started = line(result('app_convert', 'c', { jobs: [{ job_id: 'j1', kind: 'conversion' }] }));
        expect(isPlainLine(started)).toBe(false);
        expect(isPlainLine(started, {}, { jobs: true })).toBe(false);
        expect(isPlainLine(started, {}, { jobs: false })).toBe(true);
    });

    it('counts a failed operation among a run\'s failures', () => {
        const entries = callEntries([
            result('read_file', 'c1'),
            result('write_file', 'c2', { operation_result: {}, operation_status: 'error', operation_error: '403' }),
        ]);
        expect(runSummary(entries).failed).toBe(1);
    });
});

describe('names and times', () => {
    it('names a tool of AI-Router by the chat\'s translation, a tool of the app by the app\'s words, and leaves the others to the server', () => {
        const t = (key: string) => `t:${key}`;
        expect(toolLabel('run_code', {}, 'ja', t)).toBe('t:chat.tools.run_code');
        // A tool of the app the chat sits in is named by the app's words in the language of the screen (`ChatHost.tools`).
        const tools = { read_file: { class: 'read', labels: { ja: 'ファイルを読む', en: 'Read a file' } } } as const;
        expect(toolLabel('read_file', {}, 'ja', t)).toBeNull();
        expect(toolLabel('read_file', tools, 'ja', t)).toBe('ファイルを読む');
        expect(toolLabel('read_file', tools, 'ja-JP', t)).toBe('ファイルを読む');
        expect(toolLabel('read_file', tools, 'en', t)).toBe('Read a file');
        expect(toolLabel('read_file', { read_file: { class: 'read' } }, 'en', t)).toBeNull();
        expect(toolLabel('mcp__mail__send', {}, 'en', t)).toBeNull();
    });

    // The key is made from the tool's name, so the catalogs' own check of
    // `t()` calls cannot see a tool added to AI-Router's table. The app's own
    // tools are named by the app's own test (RAG-System's files' tools).
    it('has a name for every tool of AI-Router in both languages', () => {
        const missing = Object.keys(CHAT_TOOLS).flatMap((tool) => [
            ...((ja.chat.tools as Record<string, string>)[tool] ? [] : [`ja:${tool}`]),
            ...((en.chat.tools as Record<string, string>)[tool] ? [] : [`en:${tool}`]),
        ]);
        expect(missing).toEqual([]);
    });

    it('writes milliseconds under a second and seconds from there', () => {
        expect(durationText(412)).toEqual({ key: 'chat.toolTrace.durationMs', value: '412' });
        expect(durationText(1830)).toEqual({ key: 'chat.toolTrace.durationSeconds', value: '1.8' });
        expect(durationText(15400)).toEqual({ key: 'chat.toolTrace.durationSeconds', value: '15.4' });
    });
});
