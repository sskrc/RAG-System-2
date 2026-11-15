import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { packageRoot } from './sourceRoots';

// The chat's and the kit's packages are TypeScript sources that the install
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
// machine by someone opening the tab.

const viteConfig = readFileSync(fileURLToPath(new URL('../../vite.config.ts', import.meta.url)), 'utf8');
const app = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
    dependencies: Record<string, string>;
    devDependencies?: Record<string, string>;
};
const owned = { '@sskrc/chat-ui': 'assets/simulation-frame.html', '@sskrc/ui-kit': 'assets/theme-init.js' } as const;
const section = (name: string) => {
    const start = viteConfig.indexOf(`${name}: [`);
    return viteConfig.slice(start, viteConfig.indexOf('],', start));
};
const included = section('include');
const excluded = section('exclude');

describe("the dev server's view of the chat's packages", () => {
    it('serves both as sources, one copy of each', () => {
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
