import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The chat is the app's own source (src/chat/) now, so Vite scans what it imports
// like the rest of the app; the packages of its Markdown pipeline are the app's
// dependencies, which Vite prebundles only when `optimizeDeps.include` names them
// (a CommonJS one, style-to-js under react-markdown, is otherwise served as it is
// and fails in the browser with `does not provide an export named 'default'`).

const viteConfig = readFileSync(fileURLToPath(new URL('../../vite.config.ts', import.meta.url)), 'utf8');
const app = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies?: Record<string, string>;
};
const section = (name: string) => {
    const start = viteConfig.indexOf(`${name}: [`);
    return viteConfig.slice(start, viteConfig.indexOf('],', start));
};
const included = section('include');

describe("the dev server's view of the app's packages", () => {
    // The Markdown renderer is the app's own source (components/Markdown/): the
    // packages of its pipeline are dependencies of the app, which Vite prebundles only
    // when `include` names them, and a CommonJS one (style-to-js, under react-markdown)
    // is otherwise served as it is.
    it('prebundles the packages of the Markdown pipeline', () => {
        const pipeline = ['highlight.js', 'plantuml-encoder', 'react-markdown', 'rehype-katex', 'rehype-raw', 'rehype-sanitize', 'remark-cjk-friendly', 'remark-cjk-friendly-gfm-strikethrough', 'remark-directive', 'remark-emoji', 'remark-gfm', 'remark-math'];
        expect(pipeline.filter((name) => !(name in app.dependencies))).toEqual([]);
        expect(pipeline.filter((name) => !new RegExp(`^\\s*'${name}(/[^']*)?',`, 'm').test(included))).toEqual([]);
    });

    // The chat's sources (v0.2.0) are written for React's automatic JSX runtime and some do not import React
    // (ai-chat-v0-2-0-adoption-2026-11-15.md). The app's build gives it to them (`@vitejs/plugin-react` sets
    // esbuild's `jsx: 'automatic'` for the files in node_modules too; tsconfig says `react-jsx`), and the
    // unit-test config says it itself: a classic runtime anywhere would be "React is not defined" on the first mount.
    it('reads the chat\'s sources with the automatic JSX runtime', () => {
        expect(viteConfig).toMatch(/plugins:\s*\[react\(\)/);
        expect(viteConfig).not.toMatch(/jsxRuntime:\s*['"]classic['"]/);
        expect(readFileSync(fileURLToPath(new URL('../../tsconfig.app.json', import.meta.url)), 'utf8')).toMatch(/"jsx":\s*"react-jsx"/);
        expect(readFileSync(fileURLToPath(new URL('../../vitest.config.ts', import.meta.url)), 'utf8')).toMatch(/esbuild:\s*\{\s*jsx:\s*'automatic'/);
    });
});
