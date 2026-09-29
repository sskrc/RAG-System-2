/**
 * Serve Monaco from this build instead of a CDN.
 *
 * `@monaco-editor/react` loads the editor through `@monaco-editor/loader`,
 * whose default is `https://cdn.jsdelivr.net/npm/monaco-editor@<ver>/min/vs`.
 * Nothing configured it, so every editor opened a dozen requests to jsdelivr:
 * the editor failed on a network without internet, told a third party about
 * every file opened, and ran a script from that third party with this
 * origin's rights. y-monaco meanwhile imported the local copy, so two Monacos
 * were loaded (remaining.md 17).
 *
 * Import this module for its side effect before the first `<Editor>` renders.
 * The workers are Vite `?worker` chunks from the same package, so the language
 * services also stay on this origin.
 */
import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';

/** Which worker serves which language label (monaco-editor's own mapping). */
export const monacoWorkerKind = (label: string): 'json' | 'css' | 'html' | 'ts' | 'editor' => {
    if (label === 'json') return 'json';
    if (label === 'css' || label === 'scss' || label === 'less') return 'css';
    if (label === 'html' || label === 'handlebars' || label === 'razor') return 'html';
    if (label === 'typescript' || label === 'javascript') return 'ts';
    return 'editor';
};

const WORKERS = { json: JsonWorker, css: CssWorker, html: HtmlWorker, ts: TsWorker, editor: EditorWorker };

self.MonacoEnvironment = {
    getWorker: (_workerId: string, label: string) => new WORKERS[monacoWorkerKind(label)](),
};

loader.config({ monaco });
