import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';

// The chat's package is TypeScript sources that the install
// puts in node_modules, which Vite's dev server takes for dependencies: it
// prebundles what the app imports of them, and serves what they import as it
// finds it. Two things follow, and both opened no chat tab in dev
// (ai-chat-s4-fixes-2026-11-14.md); the production build (rollup) has neither.
//
// - A package left to the prebundler gets one copy of a file per subpath the app
//   imports, while its own files import each other by relative paths and load the
//   raw one: two `ChatHostContext`s, and `useChatHost must be used within a
//   ChatHostContext.Provider`. So both are excluded: served as sources, one copy.
// - What they import and the app does not is served unconverted, and a CommonJS
//   one (style-to-js, under react-markdown) fails in the browser with `does not
//   provide an export named 'default'`. So each such dependency is named in
//   `optimizeDeps.include` as `<package> > <dependency>`, which is the dependency
//   as that package's own install resolves it.
//
// A package that gains a dependency is held here, and not found out on the dev
// machine by someone opening the tab. The Markdown's own dependencies (what the
// app's source imports since ui-kit was taken apart) are the app's own
// dependencies, and the last test below holds them in `optimizeDeps.include`.

const viteConfig = readFileSync(fileURLToPath(new URL('../../vite.config.ts', import.meta.url)), 'utf8');
const app = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies?: Record<string, string>;
};
const owned = { '@sskrc/chat-ui': 'assets/simulation-frame.html' } as const;
const section = (name: string) => {
    const start = viteConfig.indexOf(`${name}: [`);
    return viteConfig.slice(start, viteConfig.indexOf('],', start));
};
const included = section('include');
const excluded = section('exclude');

describe("the dev server's view of the chat's packages", () => {
    it('serves the package as sources, one copy of it', () => {
        for (const name of Object.keys(owned)) expect(excluded, name).toContain(`'${name}'`);
    });

    for (const [name, probe] of Object.entries(owned)) {
        it(`names the dependencies of ${name} that the app does not have, which are not prebundled by themselves`, () => {
            const manifest = JSON.parse(readFileSync(join(packageRoot(name, probe), 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
            const appHas = (dependency: string) => dependency in app.dependencies || dependency in (app.devDependencies ?? {});
            const missing = Object.keys(manifest.dependencies ?? {}).filter(
                (dependency) => !dependency.startsWith('@sskrc/') && !appHas(dependency) && !new RegExp(`'${name} > ${dependency.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/[^']*)?'`).test(included),
            );
            expect(missing).toEqual([]);
        });
    }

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
